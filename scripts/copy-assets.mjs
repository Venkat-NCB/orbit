// Copies the eye model's library files into public/ and checks every eye-model file's fingerprint.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const LIBRARY = 'node_modules/@mediapipe/tasks-vision/wasm';

/** Paths are inside public/. A file without `from` is committed there. */
export const EYE_FILES = {
  loader: {
    path: 'mediapipe/vision_wasm_module_internal.js',
    from: `${LIBRARY}/vision_wasm_module_internal.js`,
    bytes: 322082,
    sha256: '1f1d6215324a1fe62f6742d49a3db911170987ca18ad8c1b75f1a1c82acf2b44',
  },
  wasm: {
    path: 'mediapipe/vision_wasm_module_internal.wasm',
    from: `${LIBRARY}/vision_wasm_module_internal.wasm`,
    bytes: 11153641,
    sha256: '617b8e0248dbd27e9d7ece4218004eae4cefb499196d1bb4fa0e3fef21708756',
  },
  model: {
    path: 'models/face_landmarker.task',
    from: null,
    bytes: 3758596,
    sha256: '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff',
  },
};

/** @param {string} root the project folder */
export function copyAssets(root) {
  const checked = Object.values(EYE_FILES).map((file) => {
    const source = join(root, file.from ?? join('public', file.path));
    const content = readFileSync(source);
    const sha256 = createHash('sha256').update(content).digest('hex');
    if (content.length !== file.bytes || sha256 !== file.sha256) {
      throw new Error(`${source} does not match its recorded fingerprint (${content.length} bytes, SHA-256 ${sha256})`);
    }
    return { file, content };
  });
  for (const { file, content } of checked) {
    if (!file.from) continue;
    const target = join(root, 'public', file.path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  copyAssets(fileURLToPath(new URL('..', import.meta.url)));
}
