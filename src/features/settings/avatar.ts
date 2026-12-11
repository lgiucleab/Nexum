/**
 * Turns a picked image file into the 256 x 256 PNG Nexum stores as the user's
 * photo: cover-cropped (centered, no stretching) and re-encoded, so any
 * format the webview can decode ends up small and uniform.
 */

/** Side of the square avatar, in pixels. */
const SIZE = 256;

/**
 * Draws `file` cover-cropped on a 256 x 256 canvas and returns it as PNG bytes.
 * Rejects when the file is not an image the webview can decode, or no canvas can draw it.
 */
export async function toAvatarPng(file: File): Promise<Uint8Array> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  const side = Math.min(bitmap.width, bitmap.height);
  const sx = (bitmap.width - side) / 2;
  const sy = (bitmap.height - side) / 2;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bitmap.close();
    throw new Error("could not draw the picture");
  }
  ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, SIZE, SIZE);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("could not encode the picture");
  return new Uint8Array(await blob.arrayBuffer());
}
