/**
 * The Content-Security-Policy of the pages Next serves (ADR 11, #98). `src/proxy.ts` builds a fresh nonce per
 * request and Next stamps it on its own inline scripts and styles; nothing else may run inline. Images come from
 * this origin (/storage is proxied), blob: (object URLs of decoded images) and data:; connections only go to
 * this origin.
 */
export function buildCsp(nonce: string, { dev }: { dev: boolean }): string {
  return [
    "default-src 'self'",
    // React rebuilds server stack traces with eval() in development only.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    // The dev overlay injects <style> elements without a nonce, and a nonce would void 'unsafe-inline'.
    dev ? "style-src 'self' 'unsafe-inline'" : `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self' blob: data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export function createNonce(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
}
