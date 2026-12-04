import { describe, expect, test } from "bun:test";
import { createKeyStore } from "./key-store.ts";

describe("key store", () => {
  test("starts empty and holds the key it was given", () => {
    const store = createKeyStore();
    expect(store.get()).toBeNull();
    store.set("sk_x");
    expect(store.get()).toBe("sk_x");
    store.set(null);
    expect(store.get()).toBeNull();
  });

  test("tells subscribers about a change, once, and not about a repeat", () => {
    const store = createKeyStore();
    let calls = 0;
    store.subscribe(() => calls++);
    store.set("sk_x");
    store.set("sk_x");
    store.set(null);
    expect(calls).toBe(2);
  });

  test("stops telling a subscriber that unsubscribed", () => {
    const store = createKeyStore();
    let calls = 0;
    const unsubscribe = store.subscribe(() => calls++);
    unsubscribe();
    store.set("sk_x");
    expect(calls).toBe(0);
  });

  test("stores are independent", () => {
    const a = createKeyStore();
    const b = createKeyStore();
    a.set("sk_a");
    expect(b.get()).toBeNull();
  });
});
