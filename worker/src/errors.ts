/**
 * Errors the sync server reports to clients, and the input checks that
 * raise them. Statuses match what the app maps: 400 Invalid, 401
 * Unauthorized, 409 Conflict, 410 Wiped.
 */

/** A refusal with an HTTP status and a message for the client. */
export class HttpError extends Error {
  /** @param status HTTP status sent to the client. */
  constructor(
    readonly status: 400 | 401 | 402 | 403 | 404 | 409 | 410 | 502 | 503,
    message: string,
  ) {
    super(message);
  }
}

/** `HttpError(400, message)`. */
export const invalid = (message: string) => new HttpError(400, message);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `v` as a lower-case UUID, or a 400 naming `what`. */
export function uuid(v: unknown, what: string): string {
  if (typeof v !== "string" || !UUID.test(v)) throw invalid(`${what} must be a uuid`);
  return v.toLowerCase();
}

/** `v` as a safe integer, or a 400 naming `what`. */
export function int(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v))
    throw invalid(`${what} must be an integer`);
  return v;
}

/** `v` as a string, or a 400 naming `what`. */
export function str(v: unknown, what: string): string {
  if (typeof v !== "string") throw invalid(`${what} must be a string`);
  return v;
}

/** `v` as a plain object, or a 400 naming `what`. */
export function obj(v: unknown, what: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v))
    throw invalid(`${what} must be an object`);
  return v as Record<string, unknown>;
}

/** Standard base64 to bytes, or a 400 naming `what`. */
export function fromB64(v: unknown, what: string): Uint8Array {
  try {
    const bin = atob(str(v, what));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw invalid(`${what} must be base64`);
  }
}

/** Bytes to standard base64 on one line. */
export function toB64(bytes: ArrayBuffer | Uint8Array): string {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = "";
  // Chunks keep String.fromCharCode under the engine's argument limit.
  for (let i = 0; i < u8.length; i += 0x8000)
    bin += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(bin);
}
