// Fails on any address text in the build that is not on the list, and on code that could reach outside.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REASONS = ['namespace', 'error message', 'comment', 'licence', 'credit link', 'own address'];
const GUARD = 'src/sources/guard.ts';
const ICON = 'favicon.svg';

// An address runs to white space, a quote, an angle bracket or a control byte, so that nothing after a listed
// one, such as a backslash or a non-ASCII byte, can be left off to make it match.
const REST = String.raw`[^\x00-\x20"'\x60<>]*`;
const HOST = String.raw`(?:(?:[a-z0-9-]+\.)+[a-z0-9-]+|localhost\b|[a-z0-9-]+:\d+|\[[0-9a-f:.]+\])`;
// A text scan cannot see an address that is held as base64 or put together while running. The policy tag, the
// worker's guard and the proxy test cover those.
const ADDRESSES = [
  new RegExp(String.raw`(?:https?|wss?):\/\/${REST}`, 'gi'),
  // Without a scheme, only where a quote, bracket, equals sign, comma or the end of \${…} could make it one.
  new RegExp(String.raw`(?<=["'\x60(=}]|,\s)\/\/${HOST}${REST}`, 'gi'),
  // A bare // that the host is added to.
  new RegExp(String.raw`(?<=["'\x60}])\/\/(?=["'\x60]|\$\{)(?:\$\{${REST})?`, 'g'),
];

const OUTSIDE = String.raw`(?:(?:https?|wss?):)?\/\/`;
/** A quoted outside address, also inside new URL(…) or new Request(…). */
const LITERAL = String.raw`(?:new\s+(?:URL|Request)\s*\(\s*)?["'\x60]${OUTSIDE}`;
const ATTRIBUTE = String.raw`(?:src|srcset|href|data|poster|xlink:href)`;
const LOADING = [
  String.raw`<(?:script|link|img|image|source|iframe|video|audio|embed|object|use|base)\b[^<>]*?\s${ATTRIBUTE}\s*=\s*["']?\s*${OUTSIDE}`,
  String.raw`(?:url\(|@import\s)\s*["']?\s*${OUTSIDE}`,
  String.raw`(?:\b(?:fetch|import|importScripts|Request|Audio|open|location\.assign|location\.replace|Worker|SharedWorker|WebSocket|EventSource|sendBeacon)\s*\(|\bfrom|\bimport|\.(?:src|srcset|poster)\s*=)\s*${LITERAL}`,
  String.raw`\.open\s*\(\s*["'\x60][a-z]+["'\x60]\s*,\s*${LITERAL}`,
  String.raw`(?<![\w$.])["']?(?:src|srcset)["']?\s*:\s*${LITERAL}`,
  String.raw`\bsetAttribute(?:NS)?\s*\((?:\s*null\s*,)?\s*["'\x60]${ATTRIBUTE}["'\x60]\s*,\s*${LITERAL}`,
].map((source) => new RegExp(source, 'i'));

const HINT = /\brel\s*=\s*["']?[^"'>]*\b(?:preconnect|dns-prefetch|prefetch|prerender)\b/i;
const FORBIDDEN = [
  /\bWebSocket(?:Stream)?\b/,
  /\bXMLHttpRequest\b/,
  /\bEventSource\b/,
  /\bsendBeacon\b/,
  /\b(?:webkit)?RTCPeerConnection\b/,
  /\bWebTransport\b/,
  /\bimportScripts\b/,
  /\b(?:preconnect|dns-prefetch|prefetch|prefetchDNS)\b/,
  new RegExp(String.raw`\b(?:fetch|Request)\s*\(\s*${LITERAL}`),
];
/** Ways out that pass no proxy, or that the library has no use for. The build holds none of them. */
const UNSEEN = /RTCPeerConnection|WebTransport|sendBeacon/;

const STARTED = /new Worker\(\s*new URL\(\s*["'\x60][^"'\x60]*?([^"'\x60/]+\.js)["'\x60]/g;
const IMPORTED = /(?:\bfrom|\bimport)\s*(?:\(\s*)?["'\x60][^"'\x60]*?([^"'\x60/]+\.js)["'\x60]/g;

const PICTURE = /\.(?:png|jpe?g|gif|webp|avif|bmp|ico|heic|tiff?|svg)$/i;
const PICTURE_STARTS = ['\x89PNG\r\n\x1a\n', '\xff\xd8\xff', 'GIF87a', 'GIF89a'];

const NAMED = { amp: '&', apos: "'", colon: ':', gt: '>', lt: '<', period: '.', quot: '"', sol: '/' };
const ESCAPE = /\\x([\da-f]{2})|\\u([\da-f]{4})|\\u\{0*([\da-f]{1,6})\}|&#x0*([\da-f]{1,6});?|&#0*(\d{1,7});?|&([a-z]+);|\\\//gi;

/** The text as a browser would read its strings: escapes and HTML entities turned into their characters. */
const decode = (text) =>
  text.replace(ESCAPE, (written, x, u, brace, hex, decimal, name) => {
    if (written === '\\/') return '/';
    if (name) return NAMED[name.toLowerCase()] ?? written;
    const code = decimal ? Number(decimal) : parseInt(x ?? u ?? brace ?? hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : written;
  });

const sha256 = (content) => createHash('sha256').update(content).digest('hex');

/** Every file under a folder, as a path with forward slashes. */
function filesIn(folder) {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { recursive: true })
    .map((name) => String(name).replaceAll('\\', '/'))
    .filter((name) => statSync(join(folder, name)).isFile())
    .sort();
}

/** The build names its scripts, styles and fonts after their content, which the list leaves out. */
const listed = (file) => file.replace(/^(assets\/.+)-[\w-]{8}(\.\w+)$/, '$1$2');

const wholeFile = (file) => /^licences\/[^/]+\.txt$/.test(file);

function isPicture(file, content, fixtures) {
  if (fixtures.has(sha256(content))) return true;
  const start = content.toString('latin1', 0, 12);
  if (PICTURE_STARTS.some((s) => start.startsWith(s)) || /^RIFF....WEBP/s.test(start)) return true;
  if (file === ICON) return /<image\b|data:/i.test(content.toString('latin1'));
  return PICTURE.test(file);
}

/** Problems in the finished files. */
function scanBuild(dist, list, fixtures) {
  const problems = [];
  for (const entry of list) {
    const { file, address, reason } = entry;
    if (!REASONS.includes(reason)) {
      problems.push({ file, address, reason: 'the list gives a reason that is not one of the set' });
    }
    if ('sha256' in entry && !wholeFile(file)) {
      problems.push({ file, reason: 'only a .txt file in licences/ may be allowed whole' });
    }
  }
  const files = filesIn(dist);
  if (files.length === 0) return [{ file: 'dist', reason: 'there is no build to scan' }];

  for (const file of files) {
    const content = readFileSync(join(dist, file));
    if (isPicture(file, content, fixtures)) problems.push({ file, reason: 'a picture must not be published' });

    const name = listed(file);
    const entries = list.filter((e) => e.file === name && REASONS.includes(e.reason));
    // A licence text that a visitor opens, unchanged since it was read. The browser loads nothing from it.
    if (wholeFile(name) && entries.some((e) => e.sha256 === sha256(content))) continue;

    // One character for each byte, so that binary files are read too.
    const written = content.toString('latin1');
    const texts = [written, decode(written)];
    const allowed = new Set(entries.map((e) => e.address));
    const addresses = new Set(texts.flatMap((text) => ADDRESSES.flatMap((pattern) => text.match(pattern) ?? [])));
    for (const address of addresses) {
      if (!allowed.has(address)) problems.push({ file, address, reason: 'not on the list for this file' });
    }
    const loads = texts.flatMap((text) => LOADING.map((pattern) => text.match(pattern))).find(Boolean);
    if (loads) problems.push({ file, address: loads[0], reason: 'in a place that loads something' });
    const unseen = texts.map((text) => text.match(UNSEEN)).find(Boolean);
    if (unseen) problems.push({ file, address: unseen[0], reason: 'a way out that the proxy may not see' });
    if (file.endsWith('.html') && texts.some((text) => HINT.test(text))) problems.push({ file, reason: 'a connection hint' });
  }
  return problems;
}

/** WebKit runs a module worker's entry file a second time when another file imports it (WebKit bug 324459). */
function scanWorkers(dist) {
  const scripts = filesIn(dist)
    .filter((file) => file.endsWith('.js'))
    .map((file) => ({ file, code: readFileSync(join(dist, file), 'utf8') }));
  const entries = new Set(scripts.flatMap(({ code }) => [...code.matchAll(STARTED)].map((m) => m[1])));
  if (scripts.length > 0 && entries.size === 0) {
    return [{ file: 'assets', reason: 'no worker’s entry file was found, so its imports could not be checked' }];
  }
  return scripts.flatMap(({ file, code }) =>
    [...code.matchAll(IMPORTED)]
      .filter((m) => entries.has(m[1]))
      .map((m) => ({ file, address: m[1], reason: 'imports the worker’s entry file, which WebKit then runs twice' })),
  );
}

/** What a module imports: a path, or null where it is worked out while running. */
function imports(code) {
  const written = code.matchAll(/(?:\bfrom|\bimport)\s*(["'])([^"'\n]+)\1|\bimport\s*\(\s*(?:(["'])([^"'\n]+)\3)?/g);
  return [...written].map((m) => m[2] ?? m[4] ?? null);
}

const reaches = (file, path) => (path.startsWith('.') ? posix.join(dirname(file), path) : path);

/** Problems in Orbit's own code. */
function scanSource(root) {
  const problems = [];
  for (const name of filesIn(join(root, 'src'))) {
    const file = `src/${name}`;
    const code = readFileSync(join(root, file), 'utf8');
    if (file !== GUARD) {
      for (const pattern of FORBIDDEN) {
        const match = code.match(pattern);
        if (match) problems.push({ file, address: match[0], reason: 'not allowed outside the guard' });
      }
    }
    if (file.startsWith('src/engine/')) {
      for (const path of imports(code)) {
        if (path?.startsWith('.') && reaches(file, path).startsWith('src/engine/')) continue;
        problems.push({ file, address: path ?? 'import()', reason: 'the engine may import only from itself' });
      }
    }
    if (file === 'src/page/Dot.tsx') {
      for (const path of imports(code)) {
        if (path === null || reaches(file, path).startsWith('src/sources/')) {
          problems.push({ file, address: path ?? 'import()', reason: 'the dot may not import from the sources' });
        }
      }
    }
  }
  return problems;
}

/**
 * @param {string} root the project folder
 * @param {string} [dist] the finished build
 * @returns {{ file: string, address?: string, reason: string }[]}
 */
export function scan(root, dist = join(root, 'dist')) {
  const list = JSON.parse(readFileSync(join(root, 'scripts/allowed-addresses.json'), 'utf8'));
  const photos = join(root, 'tests/browser/fixtures');
  const fixtures = new Set(filesIn(photos).map((name) => sha256(readFileSync(join(photos, name)))));
  return [...scanBuild(dist, list, fixtures), ...scanWorkers(dist), ...scanSource(root)];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(process.argv[2] ?? fileURLToPath(new URL('..', import.meta.url)));
  const problems = scan(root);
  for (const { file, address, reason } of problems) console.error([file, address, reason].filter(Boolean).join(': '));
  if (problems.length > 0) process.exitCode = 1;
  else console.log('Scan passed: no unlisted address, forbidden feature, boundary break or import of the worker’s entry file.');
}
