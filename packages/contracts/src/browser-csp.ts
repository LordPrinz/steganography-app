import { z } from "zod";

// Zod probes `new Function("")` while building object schemas, to compile faster parsers. The web app's
// Content-Security-Policy has no 'unsafe-eval', so each probe is reported as a violation. Browsers parse
// small API payloads without JIT; servers keep it. This must run before any schema is built, so index.ts
// imports it first.
if ("document" in globalThis) z.config({ jitless: true });
