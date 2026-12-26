/** Whether the page or worker that asks can draw with WebGL 2 off screen, as the eye model does. */
export function hasWebgl2(): boolean {
  if (typeof OffscreenCanvas === 'undefined') return false;
  const context = new OffscreenCanvas(1, 1).getContext('webgl2');
  // Given back at once, because a context that is still held can keep the model from getting its own.
  context?.getExtension('WEBGL_lose_context')?.loseContext();
  return !!context;
}
