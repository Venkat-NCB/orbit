/** The part of the photo that fills a 640 by 480 picture. */
export const FACE_CROP = { x: 85, y: 0, width: 280, height: 210 };
export const FRAME = { width: 640, height: 480 };

type Point = { x: number; y: number };

function blank(): [OffscreenCanvas, OffscreenCanvasRenderingContext2D] {
  const canvas = new OffscreenCanvas(FRAME.width, FRAME.height);
  return [canvas, canvas.getContext('2d', { willReadFrequently: true })!];
}

/** The face photo as an unmirrored camera would show it. */
export async function facePicture(photo: string): Promise<OffscreenCanvas> {
  const bytes = Uint8Array.from(atob(photo), (c) => c.charCodeAt(0));
  const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  const [canvas, context] = blank();
  const { x, y, width, height } = FACE_CROP;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, x, y, width, height, 0, 0, FRAME.width, FRAME.height);
  return canvas;
}

export function mirrored(picture: OffscreenCanvas): OffscreenCanvas {
  const [canvas, context] = blank();
  context.setTransform(-1, 0, 0, 1, FRAME.width, 0);
  context.drawImage(picture, 0, 0);
  return canvas;
}

export function shifted(picture: OffscreenCanvas, dx: number, dy: number): OffscreenCanvas {
  const [canvas, context] = blank();
  context.drawImage(picture, 0, 0);
  context.drawImage(picture, dx, dy);
  return canvas;
}

/** Slides what is around `centre` by (dx, dy) pixels, fading to nothing at `radius`. */
export function pushed(picture: OffscreenCanvas, centre: Point, radius: number, dx: number, dy: number): OffscreenCanvas {
  const [canvas, context] = blank();
  context.drawImage(picture, 0, 0);
  const from = context.getImageData(0, 0, FRAME.width, FRAME.height);
  const to = new ImageData(new Uint8ClampedArray(from.data), FRAME.width, FRAME.height);
  for (let y = Math.ceil(centre.y - radius); y < centre.y + radius; y++) {
    for (let x = Math.ceil(centre.x - radius); x < centre.x + radius; x++) {
      const away = Math.hypot(x - centre.x, y - centre.y) / radius;
      if (away >= 1) continue;
      const share = away < 0.3 ? 1 : (1 + Math.cos((Math.PI * (away - 0.3)) / 0.7)) / 2;
      const source = (Math.round(y - dy * share) * FRAME.width + Math.round(x - dx * share)) * 4;
      to.data.set(from.data.subarray(source, source + 4), (y * FRAME.width + x) * 4);
    }
  }
  context.putImageData(to, 0, 0);
  return canvas;
}
