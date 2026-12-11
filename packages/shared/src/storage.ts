/**
 * Minimal object storage contract for artifacts and large execution outputs.
 * Implementations can target the local filesystem in dev or S3-compatible
 * object storage in production without changing callers.
 */
export interface Storage {
  put(key: string, data: Uint8Array | string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
}
