/** How every file's name begins. It says when the numbers are made up. */
export const fileStart = (synthetic: boolean) => `orbit-${synthetic ? 'synthetic-' : ''}build-${__BUILD__}`;

/** Hands the visitor a file made on this page. */
export function saveFile(name: string, type: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  // Some browsers read the address only after the click has been handled.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
