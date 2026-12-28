import { afterAll, afterEach } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

type Globals = Map<PropertyKey, PropertyDescriptor>;

const snapshot = (): Globals =>
  new Map(Reflect.ownKeys(globalThis).map((key) => [key, descriptor(key)]));

const descriptor = (key: PropertyKey) =>
  Object.getOwnPropertyDescriptor(globalThis, key) as PropertyDescriptor;

/** What the browser DOM adds to or changes in the global object, and what was there before. */
let dom: { added: Globals; previous: Globals } | undefined;

function createDom() {
  const before = snapshot();
  const { fetch, Request, Response, Headers } = globalThis;
  GlobalRegistrator.register({ url: "http://localhost:3000/" });
  // Keep the platform's HTTP classes: the tests answer requests with real `Response` objects.
  Object.assign(globalThis, { fetch, Request, Response, Headers, IS_REACT_ACT_ENVIRONMENT: true });

  const added: Globals = new Map();
  const previous: Globals = new Map();
  for (const [key, now] of snapshot()) {
    const old = before.get(key);
    if (old && old.value === now.value && old.get === now.get) continue;
    if (!now.configurable) continue;
    added.set(key, now);
    if (old) previous.set(key, old);
  }
  return { added, previous };
}

/**
 * Gives the calling test file a browser DOM and takes it away after the file. `bun test` runs every file in
 * one process with one module cache, so:
 * - the DOM must not stay, or the API and worker tests would run against browser globals;
 * - it is the same window every time, because React and Testing Library hold on to the first one they see;
 * - call this before loading anything that touches React DOM, which means `await import()` for those.
 */
export function installDom(): void {
  if (dom) for (const [key, value] of dom.added) Object.defineProperty(globalThis, key, value);
  else dom = createDom();
  const { added, previous } = dom;
  const { fetch } = globalThis;

  afterEach(async () => {
    const { cleanup } = await import("@testing-library/react");
    cleanup();
    localStorage.clear();
    globalThis.fetch = fetch;
  });

  afterAll(() => {
    for (const key of added.keys()) {
      const old = previous.get(key);
      if (old) Object.defineProperty(globalThis, key, old);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
}
