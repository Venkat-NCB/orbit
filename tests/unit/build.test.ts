import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, test } from 'vitest';

const POLICY =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'";

const root = fileURLToPath(new URL('../..', import.meta.url));
const outDir = mkdtempSync(join(tmpdir(), 'orbit-build-'));
let html = '';

beforeAll(() => {
  // A separate process, so that Vitest's NODE_ENV does not turn this into a development build.
  execFileSync(
    process.execPath,
    [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', outDir, '--emptyOutDir'],
    { cwd: root, env: { ...process.env, NODE_ENV: 'production' }, stdio: 'pipe' },
  );
  html = readFileSync(join(outDir, 'index.html'), 'utf8');
}, 60_000);

afterAll(() => {
  rmSync(outDir, { recursive: true, force: true });
});

test('the built page is ready for its policy', () => {
  const head = html.slice(html.indexOf('<head>') + '<head>'.length, html.indexOf('</head>'));
  const [first, second] = head.match(/<[^>]+>/g) ?? [];
  expect(first).toMatch(/^<meta charset=/);
  expect(second).toBe(`<meta http-equiv="Content-Security-Policy" content="${POLICY}" />`);

  expect(html).not.toMatch(/<style\b/i);

  const scripts = html.match(/<script\b[^>]*>/gi) ?? [];
  expect(scripts.length).toBeGreaterThan(0);
  for (const script of scripts) expect(script).toMatch(/\ssrc="\/orbit\//);

  expect(html).not.toMatch(/rel="(preconnect|dns-prefetch|prefetch)"/i);
});

test('the built page links its icon under /orbit/', () => {
  expect(html).toContain('href="/orbit/favicon.svg"');
});
