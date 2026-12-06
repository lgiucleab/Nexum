/**
 * Base64 helpers. PTY output arrives base64-encoded because a chunk of
 * terminal bytes can end in the middle of a UTF-8 character; xterm.js accepts
 * raw bytes and reassembles them.
 */

/** Decodes a base64 string into raw bytes. */
export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
