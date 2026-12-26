/** Where the harness is served: playwright.config.ts starts the server, and the eye-model probe opens the page. */
export const HARNESS_PORT = 4174;
export const HARNESS_URL = `http://localhost:${HARNESS_PORT}/orbit/tests/browser/harness.html`;
