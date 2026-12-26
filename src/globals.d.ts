/** The workflow run number, or `local`. */
declare const __BUILD__: string;
/** The day of the build, as YYYY-MM-DD. */
declare const __BUILD_DATE__: string;
/** The eye model's files: where each is under the site path, and its unpacked size. */
declare const __EYE_FILES__: Record<'loader' | 'wasm' | 'model', { path: string; bytes: number }>;
