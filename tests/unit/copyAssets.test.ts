import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { copyAssets, EYE_FILES } from '../../scripts/copy-assets.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const wasmDir = 'node_modules/@mediapipe/tasks-vision/wasm';
let project = '';

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'orbit-assets-'));
  for (const folder of [wasmDir, 'public/models']) {
    mkdirSync(join(project, folder), { recursive: true });
  }
  for (const name of ['vision_wasm_module_internal.js', 'vision_wasm_module_internal.wasm']) {
    cpSync(join(root, wasmDir, name), join(project, wasmDir, name));
  }
  cpSync(join(root, 'public', EYE_FILES.model.path), join(project, 'public', EYE_FILES.model.path));
});

afterEach(() => rmSync(project, { recursive: true, force: true }));

it('copies the library files unchanged', () => {
  copyAssets(project);
  for (const name of ['vision_wasm_module_internal.js', 'vision_wasm_module_internal.wasm']) {
    const copy = readFileSync(join(project, 'public/mediapipe', name));
    expect(copy.equals(readFileSync(join(root, wasmDir, name)))).toBe(true);
  }
});

it.each([
  ['a library file', join(wasmDir, 'vision_wasm_module_internal.wasm')],
  ['the model', join('public', EYE_FILES.model.path)],
])('stops, copying nothing, when %s has changed', (_, file) => {
  const bytes = readFileSync(join(project, file));
  bytes[bytes.length - 1] ^= 1;
  writeFileSync(join(project, file), bytes);
  expect(() => copyAssets(project)).toThrow(/does not match its recorded fingerprint/);
  expect(existsSync(join(project, 'public/mediapipe'))).toBe(false);
});
