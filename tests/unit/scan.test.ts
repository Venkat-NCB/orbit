import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, test } from 'vitest';
import { scan } from '../../scripts/scan-build.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const made: string[] = [];
afterAll(() => {
  for (const folder of made) rmSync(folder, { recursive: true, force: true });
});

const temporary = () => {
  const folder = mkdtempSync(join(tmpdir(), 'orbit-scan-'));
  made.push(folder);
  return folder;
};

const PHOTO = Buffer.from('\x89PNG\r\n\x1a\n a face', 'latin1');
const sha256 = (content: string | Buffer) => createHash('sha256').update(content).digest('hex');

/** A small clean project, with the given files added or replaced. */
function project(files: Record<string, string | Buffer> = {}, list: object[] = []): string {
  const folder = temporary();
  const all = {
    'dist/index.html': '<!doctype html><script src="/orbit/assets/index.js"></script>',
    'dist/assets/start.js': 'new Worker(new URL(`/orbit/assets/worker.js`,``+import.meta.url),{type:`module`})',
    'dist/assets/worker.js': 'onmessage=()=>{}',
    'src/engine/engine.ts': "import { a } from './types.ts';",
    'src/page/Dot.tsx': "import type { Target } from '../engine/types.ts';",
    'src/sources/guard.ts': 'export {};',
    'tests/browser/fixtures/face.png': PHOTO,
    'scripts/allowed-addresses.json': JSON.stringify(list),
    ...files,
  };
  for (const [name, content] of Object.entries(all)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), content);
  }
  return folder;
}

const found = (files: Record<string, string | Buffer>, list: object[] = []) => scan(project(files, list));
const entry = (file: string, address: string, reason = 'comment') => ({ file, address, reason });
const PLANTED = 'https://example.com/a.js';

describe('addresses in the build', () => {
  test('a clean project passes', () => {
    expect(found({})).toEqual([]);
  });

  test('a planted address fails, with its file', () => {
    expect(found({ 'dist/assets/x.js': `// ${PLANTED}` })).toEqual([
      { file: 'assets/x.js', address: PLANTED, reason: 'not on the list for this file' },
    ]);
  });

  test.each([
    ['ws://example.com/s', 'ws://example.com/s'],
    ['wss://example.com/s', 'wss://example.com/s'],
    ['HTTP://EXAMPLE.COM', 'HTTP://EXAMPLE.COM'],
    ['{"a":"https:\\/\\/example.com\\/j"}', 'https://example.com/j'],
    ['const a = "https://" + host', 'https://'],
    ['\x00\x01abhttp://example.com/bin\x00', 'http://example.com/bin'],
    ['a = "//cdn.example.com/x"', '//cdn.example.com/x'],
  ])('finds %j', (content, address) => {
    expect(found({ 'dist/assets/x.bin': content }).map((p) => p.address)).toContain(address);
  });

  test.each([
    ['u=`${location.protocol}//cdn.example.com/x`', '//cdn.example.com/x'],
    ['u=location.protocol+"//"+h', '//'],
    ['u=`${p}//${h}/x`', '//${h}/x'],
    ['u=`//${h}/x`', '//${h}/x'],
    ["u='//'+h", '//'],
    ['a="//localhost:80/x"', '//localhost:80/x'],
    ['a="//[::1]/x"', '//[::1]/x'],
    ['a="//intranet:8080/x"', '//intranet:8080/x'],
  ])('finds an address without a scheme in %j', (content, address) => {
    expect(found({ 'dist/a.js': content }).map((p) => p.address)).toContain(address);
  });

  test.each([
    String.raw`a="https:\x2f\x2fexample.com/x"`,
    String.raw`a="https:\u002F\u002Fexample.com/x"`,
    String.raw`a="https:\u{2f}\u{2F}example.com/x"`,
    String.raw`a="\x68ttps://example.com/x"`,
    '<a href="https:&#47;&#x2F;example.com/x">',
    '<a href="https&colon;&sol;&sol;example&period;com/x">',
    '<a href="https:&#47&#x2F&#101xample.com/x">',
    '<a href="https:&#0000000047;&#x0000000002F;example.com/x">',
    String.raw`a="https:\u{0000002f}\u{000000002F}example.com/x"`,
  ])('reads through escapes in %s', (content) => {
    expect(found({ 'dist/a.html': content }).map((p) => p.address)).toContain('https://example.com/x');
  });

  test('finds an address as it is written, also where reading its escapes would hide it', () => {
    const problems = found({ 'dist/a.js': 'a="//&quot;.example.com/x"; b="https://example.com&#32;/x"' }, [entry('a.js', 'https://example.com')]);
    expect(problems.map((p) => p.address)).toContain('https://example.com&#32;/x');
  });

  test.each(['\xc3\xa9vil', '\\@evil.example', '\x7fevil', '\xa0evil'])(
    'an address is not cut short to match a listed one: %j',
    (rest) => {
      const content = Buffer.from(`"${PLANTED}${rest}"`, 'latin1');
      expect(found({ 'dist/a.js': content }, [entry('a.js', PLANTED)])).toHaveLength(1);
    },
  );

  test('a comment that starts with two slashes is not an address', () => {
    expect(found({ 'dist/assets/x.js': 'a(); //see.this\n// and.that' })).toEqual([]);
  });

  test('an address allowed in one file fails in another', () => {
    const problems = found(
      { 'dist/a.js': `// ${PLANTED}`, 'dist/b.js': `// ${PLANTED}` },
      [entry('a.js', PLANTED)],
    );
    expect(problems.map((p) => p.file)).toEqual(['b.js']);
  });

  test('an entry covers only its exact address', () => {
    expect(found({ 'dist/a.js': `// ${PLANTED}?x=1` }, [entry('a.js', PLANTED)])).toHaveLength(1);
  });

  test('an entry names a built script without the hash in its name', () => {
    const list = [entry('assets/index.js', PLANTED)];
    expect(found({ 'dist/assets/index-BPner-zO.js': `// ${PLANTED}` }, list)).toEqual([]);
  });

  test('an entry needs a reason from the fixed set', () => {
    const problems = found({ 'dist/a.js': `// ${PLANTED}` }, [entry('a.js', PLANTED, 'harmless')]);
    expect(problems.map((p) => p.reason)).toContain('the list gives a reason that is not one of the set');
  });

  test.each([
    `<script src="${PLANTED}"></script>`,
    `<img alt="" src=${PLANTED}>`,
    '<link rel="stylesheet" href="//example.com/a.css">',
    'a{background:url(//example.com/a.png)}',
    `@import "${PLANTED}";`,
    `fetch("${PLANTED}")`,
    `await import(\`${PLANTED}\`)`,
    `import x from"${PLANTED}"`,
    `new Worker('${PLANTED}')`,
    `image.src="${PLANTED}"`,
    `x.open("GET","${PLANTED}")`,
    `new Request("${PLANTED}")`,
    `fetch(new URL("${PLANTED}"))`,
    `jsx("img",{src:"${PLANTED}"})`,
    `({"src": '${PLANTED}'})`,
    `e.setAttribute("src","${PLANTED}")`,
    `e.setAttributeNS(null, 'href', '${PLANTED}')`,
    `window.open("${PLANTED}")`,
    `open('${PLANTED}', '_blank')`,
    `location.assign("${PLANTED}")`,
    `location.replace(\`${PLANTED}\`)`,
    `image.srcset="${PLANTED}"`,
    `video.poster = '${PLANTED}'`,
    `new Audio("${PLANTED}")`,
    String.raw`window.open("https:\x2f\x2fexample.com/a.js")`,
  ])('an address that loads something fails even when it is listed: %s', (content) => {
    const list = [PLANTED, '//example.com/a.css', '//example.com/a.png)}'].map((a) => entry('a.js', a));
    expect(found({ 'dist/a.js': content }, list).map((p) => p.reason)).toEqual(['in a place that loads something']);
  });

  test('the same calls with an address of Orbit’s own pass', () => {
    const code = 'window.open("/orbit/a"); location.assign("#credits"); i.srcset="/orbit/a 1x"; v.poster="b"; new Audio(url); x.open("GET", u)';
    expect(found({ 'dist/a.js': code })).toEqual([]);
  });

  test.each(['preconnect', 'dns-prefetch', 'prefetch'])('a %s hint fails', (hint) => {
    expect(found({ 'dist/index.html': `<link rel="${hint}" href="/orbit/">` })).toHaveLength(1);
    expect(found({ 'src/page/a.ts': `link.rel = '${hint}';` })).toHaveLength(1);
  });

  test.each(['new RTCPeerConnection()', 'new webkitRTCPeerConnection()', 'new WebTransport(u)', 'navigator.sendBeacon(u)'])(
    'the build may not hold %s',
    (code) => {
      expect(found({ 'dist/a.js': code }).map((p) => p.reason)).toEqual(['a way out that the proxy may not see']);
    },
  );

  test('a missing or empty build fails', () => {
    const folder = project();
    rmSync(join(folder, 'dist'), { recursive: true });
    expect(scan(folder)).toEqual([{ file: 'dist', reason: 'there is no build to scan' }]);
  });
});

describe('the worker’s entry file', () => {
  const worker = 'dist/assets/eyeWorker-ab_-12cd.js';
  const page = { 'dist/assets/index.js': 'new Worker(new URL(`/orbit/assets/eyeWorker-ab_-12cd.js`,``+import.meta.url),{type:`module`})', [worker]: 'onmessage=()=>import(`./faceModel.js`)' };

  test('may be started and may import, but no built file may import it', () => {
    expect(found({ ...page, 'dist/assets/faceModel.js': 'export{}' })).toEqual([]);
  });

  test('has to be found, so that the check cannot go quiet', () => {
    expect(found({ 'dist/assets/start.js': 'startSomeOtherWay()' })).toEqual([
      { file: 'assets', reason: 'no worker’s entry file was found, so its imports could not be checked' },
    ]);
  });

  test.each([
    'import{t as e}from"./eyeWorker-ab_-12cd.js";',
    'import"./eyeWorker-ab_-12cd.js";',
    'export*from`./eyeWorker-ab_-12cd.js`;',
    'await import(`./eyeWorker-ab_-12cd.js`)',
    "import ( './eyeWorker-ab_-12cd.js' )",
  ])('imported by %s fails', (code) => {
    expect(found({ ...page, 'dist/assets/faceModel.js': code })).toEqual([
      { file: 'assets/faceModel.js', address: 'eyeWorker-ab_-12cd.js', reason: 'imports the worker’s entry file, which WebKit then runs twice' },
    ]);
  });
});

describe('licence texts', () => {
  const name = 'licences/a.txt';
  const text = `See ${PLANTED} and //example.com/b`;
  const hashed = { file: name, sha256: sha256(text), reason: 'licence' };

  test('one entry allows one unchanged file', () => {
    expect(found({ [`dist/${name}`]: text }, [hashed])).toEqual([]);
  });

  test('a changed file fails on its addresses', () => {
    const problems = found({ [`dist/${name}`]: `${text} https://example.com/new` }, [hashed]);
    expect(problems.map((p) => p.address)).toContain('https://example.com/new');
    expect(problems.map((p) => p.address)).toContain(PLANTED);
  });

  test('a new file with an address fails', () => {
    expect(found({ 'dist/licences/b.txt': text }, [hashed]).length).toBeGreaterThan(0);
  });

  test.each(['licences/a.js', 'a.txt', 'assets/licences/a.txt'])('a file entry does not work for %s', (file) => {
    const problems = found({ [`dist/${file}`]: text }, [{ ...hashed, file }]);
    expect(problems.map((p) => p.address)).toContain(PLANTED);
    expect(problems.map((p) => p.reason)).toContain('only a .txt file in licences/ may be allowed whole');
  });
});

describe('pictures', () => {
  test('a planted fixture photo fails, under any name', () => {
    for (const name of ['dist/assets/face-abcd1234.png', 'dist/assets/data.bin']) {
      expect(found({ [name]: PHOTO }).length, name).toBeGreaterThan(0);
    }
  });

  test.each(['dist/a.jpg', 'dist/a.webp', 'dist/assets/a.svg'])('an image fails: %s', (name) => {
    expect(found({ [name]: 'x' })).toHaveLength(1);
  });

  test('the icon is allowed, unless it holds a picture', () => {
    expect(found({ 'dist/favicon.svg': '<svg></svg>' })).toEqual([]);
    expect(found({ 'dist/favicon.svg': '<svg><image href="a"/></svg>' })).toHaveLength(1);
  });
});

describe('boundaries in the source', () => {
  test.each([
    'new WebSocket(url)',
    'new EventSource(url)',
    'navigator.sendBeacon(url)',
    'new RTCPeerConnection()',
    'new WebTransport(url)',
    'importScripts(url)',
    'new XMLHttpRequest()',
    'new webkitRTCPeerConnection()',
    'new WebSocketStream(url)',
    `new Request('${PLANTED}')`,
    'new Request(new URL("//example.com/a"))',
    `fetch('${PLANTED}')`,
    'fetch(new URL("//example.com/a"))',
  ])('%s fails, except in the guard', (code) => {
    expect(found({ 'src/page/a.ts': code }).map((p) => p.file)).toEqual(['src/page/a.ts']);
    expect(found({ 'src/sources/guard.ts': code })).toEqual([]);
  });

  test.each([
    "import { a } from '../lab/trials.ts';",
    "import type { A } from 'react';",
    "export * from '../page/words.ts';",
    "const a = await import('node:fs');",
    'const a = await import(name);',
    "import '../page/styles.css';",
  ])('the engine may not reach outside itself: %s', (code) => {
    expect(found({ 'src/engine/a.ts': code })).toHaveLength(1);
  });

  test('the dot may not import from the sources', () => {
    expect(found({ 'src/page/Dot.tsx': "import { a } from '../sources/camera.ts';" })).toHaveLength(1);
  });
});

test('the command exits 1 and names the file, the address and the reason', () => {
  const folder = project({ 'dist/x.js': `// ${PLANTED}` });
  const run = spawnSync(process.execPath, [join(root, 'scripts/scan-build.mjs'), folder], { encoding: 'utf8' });
  expect(run.status).toBe(1);
  expect(run.stderr).toContain(`x.js: ${PLANTED}: not on the list for this file`);
});

test('the real build passes', { timeout: 60_000 }, () => {
  const dist = temporary();
  execFileSync(process.execPath, [join(root, 'scripts/copy-assets.mjs')], { stdio: 'pipe' });
  execFileSync(
    process.execPath,
    [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--emptyOutDir'],
    { cwd: root, env: { ...process.env, NODE_ENV: 'production' }, stdio: 'pipe' },
  );
  expect(scan(root, dist)).toEqual([]);

  // The same build with a fixture photo and a new address planted in it.
  cpSync(join(root, 'tests/browser/fixtures/astronaut.png'), join(dist, 'assets/photo.bin'));
  const licence = join(dist, 'licences/react-mit.txt');
  writeFileSync(licence, `${readFileSync(licence, 'utf8')}\n${PLANTED}\n`);
  // And an import of the worker's entry file, under the name this build gave it.
  const built = readdirSync(join(dist, 'assets'));
  const [entry] = built.filter((file) => file.startsWith('eyeWorker-'));
  const model = built.find((file) => file.startsWith('faceModel-'))!;
  appendFileSync(join(dist, 'assets', model), `\nimport"./${entry}";`);
  const problems = scan(root, dist);
  expect(new Set(problems.map((p) => p.file))).toEqual(new Set(['assets/photo.bin', 'licences/react-mit.txt', `assets/${model}`]));
  expect(problems).toContainEqual({ file: 'assets/photo.bin', reason: 'a picture must not be published' });
});

test('every listed address in the eye model’s files says what it is', () => {
  const list: { file: string; note?: string }[] = JSON.parse(
    readFileSync(join(root, 'scripts/allowed-addresses.json'), 'utf8'),
  );
  const inModel = list.filter((e) => e.file.startsWith('mediapipe/'));
  expect(inModel).toHaveLength(25);
  for (const e of inModel) expect(e.note, JSON.stringify(e)).toMatch(/never requested/);
});
