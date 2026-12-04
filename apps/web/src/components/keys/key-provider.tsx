"use client";

import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { useSession } from "@/hooks/use-session.ts";
import { createKeyStore, type KeyStore } from "@/lib/key-store.ts";

const KeyStoreContext = createContext<KeyStore | null>(null);

/**
 * Keeps the stego key the user entered (at sign-in, on the key page or in a form) in memory for this
 * tab only. It forgets the key when the session ends, so the next user of the tab never sees it.
 */
export function KeyProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createKeyStore);
  const signedOut = useSession().data === null;

  useEffect(() => {
    if (signedOut) store.set(null);
  }, [signedOut, store]);

  return <KeyStoreContext value={store}>{children}</KeyStoreContext>;
}

/** The remembered key (or null) and how to change it. Components re-render only when the key changes. */
export function useStegoKey() {
  const store = useContext(KeyStoreContext);
  if (!store) throw new Error("useStegoKey needs a KeyProvider");
  const key = useSyncExternalStore(store.subscribe, store.get, () => null);
  return { key, setKey: store.set, clearKey: () => store.set(null) };
}
