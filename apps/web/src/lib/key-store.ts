/**
 * Holds the user's stego key for the life of the tab and nowhere else (ADR 10, "Web client"). It is a
 * plain in-memory value: not sessionStorage, not localStorage, not a cookie, not the query cache. A
 * reload or a closed tab forgets it, which is the point.
 */
export interface KeyStore {
  get(): string | null;
  set(key: string | null): void;
  subscribe(listener: () => void): () => void;
}

export function createKeyStore(): KeyStore {
  let current: string | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set(key) {
      if (key === current) return;
      current = key;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
