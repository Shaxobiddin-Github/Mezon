/** C29: largest photo the cloud and the hub accept (decoded bytes), with a little headroom. */
export const MAX_PHOTO_BYTES = 150_000;
/** Longest side of an uploaded photo; kassa tiles are small, so 480 px is plenty. */
export const PHOTO_MAX_SIDE = 480;

/** Target size: the longest side at most `maxSide`, aspect kept, never upscaled. */
export function fitWithin(
  width: number,
  height: number,
  maxSide: number,
): { readonly width: number; readonly height: number } {
  if (width <= 0 || height <= 0) return { width: 0, height: 0 };
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Decoded byte length of a base64 string (without decoding it). */
export function base64ByteLength(b64: string): number {
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - pad;
}

/** Turns a picked photo into a small JPEG: 480 px, quality lowered until it fits 150 KB. */
export async function preparePhoto(
  file: Blob,
): Promise<{ readonly mime: 'image/jpeg'; readonly dataBase64: string; readonly dataUrl: string }> {
  const bitmap = await createImageBitmap(file);
  const size = fitWithin(bitmap.width, bitmap.height, PHOTO_MAX_SIDE);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('Canvas is not available');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size.width, size.height);
  ctx.drawImage(bitmap, 0, 0, size.width, size.height);
  bitmap.close();
  for (const quality of [0.85, 0.75, 0.65, 0.55, 0.45]) {
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    const dataBase64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    if (base64ByteLength(dataBase64) <= MAX_PHOTO_BYTES) {
      return { mime: 'image/jpeg', dataBase64, dataUrl };
    }
  }
  throw new Error('PHOTO_TOO_LARGE');
}
