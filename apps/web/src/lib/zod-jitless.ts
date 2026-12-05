import { z } from "zod";

// Zod probes `new Function("")` while building object schemas, to compile faster parsers. The Content-Security-Policy
// has no 'unsafe-eval' (ADR 11), so each probe is reported as a violation. Browsers parse small API payloads
// without JIT. The guard keeps the server, which has no policy, on the fast path. This has to run before any
// schema is built, so it is the first import of the client entry (providers.tsx).
if ("document" in globalThis) z.config({ jitless: true });
