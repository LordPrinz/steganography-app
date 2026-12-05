import { resolve } from "node:path";
import type { NextConfig } from "next";

const apiUrl = process.env.API_URL ?? "http://localhost:4000";
// Where presigned image URLs point (S3_ENDPOINT of the API; the R2 endpoint in production).
const storageOrigin = new URL(
  process.env.STORAGE_URL ?? process.env.S3_ENDPOINT ?? "http://localhost:9000",
).origin;

// Sent on the pages and assets Next serves itself. Next does not apply them to responses proxied through
// `rewrites()` below: the API sets nosniff on its JSON, and infra/Caddyfile sets all three on every response,
// proxied storage images included. The app is never framed and serves no content whose type may be guessed.
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

const config: NextConfig = {
  reactStrictMode: true,
  // The container image (infra/Dockerfile.web) ships the traced standalone server. The workspace root is
  // the tracing root so files of the symlinked `@stego/contracts` package are included.
  ...(process.env.NEXT_STANDALONE
    ? { output: "standalone" as const, outputFileTracingRoot: resolve(process.cwd(), "../..") }
    : {}),
  transpilePackages: ["@stego/contracts"],
  // Stego images must reach the browser byte-for-byte; Next's optimizer would re-encode them.
  images: { unoptimized: true },
  // Lets the browser tell presigned storage URLs apart, to fetch them through `/storage`.
  env: { NEXT_PUBLIC_STORAGE_ORIGIN: storageOrigin },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  // Same-origin API: no CORS, and auth cookies just work.
  async rewrites() {
    return [
      { source: "/api/:path*", destination: `${apiUrl}/api/:path*` },
      // The bucket sends no CORS headers, so the pixels of a cross-origin image cannot be read (difference
      // map) nor its bytes saved under a file name. Presigned URLs pass through unchanged: the proxy sets
      // Host to the storage origin, which keeps the signature valid, and streams the PNG as is.
      { source: "/storage/:path*", destination: `${storageOrigin}/:path*` },
    ];
  },
};

export default config;
