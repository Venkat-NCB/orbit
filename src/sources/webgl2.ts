/** Whether the page or worker that asks can draw with WebGL 2 off screen, as the eye model does. */
export const hasWebgl2 = () => typeof OffscreenCanvas !== 'undefined' && !!new OffscreenCanvas(1, 1).getContext('webgl2');
