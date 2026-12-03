/**
 * A presigned storage URL rewritten to go through the same-origin `/storage` proxy (next.config.ts), so
 * the page can read its bytes and pixels. Any other URL is returned unchanged.
 */
export function sameOriginImageUrl(
  url: string,
  storageOrigin: string | undefined = process.env.NEXT_PUBLIC_STORAGE_ORIGIN,
): string {
  if (!storageOrigin) return url;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (parsed.origin !== storageOrigin) return url;
  return `/storage${parsed.pathname}${parsed.search}`;
}
