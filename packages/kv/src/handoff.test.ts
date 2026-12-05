import { describe, expect, test } from "bun:test";
import { MAX_MESSAGE_BYTES } from "@stego/engine";
import { createHandoffCipher } from "./cipher.ts";
import { createMessageHandoff, MAX_HANDOFF_MESSAGES } from "./handoff.ts";
import { createMemoryStore } from "./memory.ts";
import { createTestMessageHandoff, testHandoffCipher } from "./testing.ts";

const cipher = testHandoffCipher();

describe("message handoff", () => {
  test("messages round-trip in order as JSON under op:{id}:message", async () => {
    const kv = createMemoryStore();
    const handoff = createTestMessageHandoff(kv);
    await handoff.putMessages("op1", ["secret zażółć", "second"]);
    expect(await handoff.getMessages("op1")).toEqual(["secret zażółć", "second"]);
    const stored = (await kv.get("op:op1:message")) as string;
    expect(stored).not.toContain("secret");
    expect(JSON.parse((await cipher.open(stored, "op:op1:message")) as string)).toEqual([
      "secret zażółć",
      "second",
    ]);
  });

  test("delete removes the messages", async () => {
    const handoff = createTestMessageHandoff(createMemoryStore());
    await handoff.putMessages("op1", ["x"]);
    await handoff.deleteMessage("op1");
    expect(await handoff.getMessages("op1")).toBeNull();
  });

  test("a key round-trips under op:{id}:key sealed, expires and is dropped with the message", async () => {
    let now = 0;
    const kv = createMemoryStore(() => now);
    const handoff = createTestMessageHandoff(kv);
    const key = Uint8Array.from({ length: 32 }, (_, i) => i);
    await handoff.putKey("op1", key, 1_000);
    expect(await handoff.getKey("op1")).toEqual(key);
    const stored = (await kv.get("op:op1:key")) as string;
    expect(stored).not.toContain(Buffer.from(key).toString("base64url"));
    expect(await cipher.open(stored, "op:op1:key")).toBe(Buffer.from(key).toString("base64url"));
    await handoff.deleteMessage("op1");
    expect(await handoff.getKey("op1")).toBeNull();
    await handoff.putKey("op1", key, 1_000);
    now = 1_001;
    expect(await handoff.getKey("op1")).toBeNull();
  });

  test("a key of the wrong length is rejected and a damaged stored key reads as absent", async () => {
    const kv = createMemoryStore();
    const handoff = createTestMessageHandoff(kv);
    await expect(handoff.putKey("op1", new Uint8Array(31))).rejects.toThrow(RangeError);
    for (const raw of ["not a key", "AAAA", `${"A".repeat(43)}=`]) {
      await kv.set("op:bad:key", await cipher.seal(raw, "op:bad:key"), 1_000);
      expect(await handoff.getKey("bad")).toBeNull();
    }
  });

  test("expired messages read as null", async () => {
    let now = 0;
    const handoff = createTestMessageHandoff(createMemoryStore(() => now));
    await handoff.putMessages("op1", ["x"], 1_000);
    now = 1_001;
    expect(await handoff.getMessages("op1")).toBeNull();
  });

  test("a damaged or foreign value reads as absent", async () => {
    const kv = createMemoryStore();
    const handoff = createTestMessageHandoff(kv);
    const tooMany = JSON.stringify(Array.from({ length: MAX_HANDOFF_MESSAGES + 1 }, () => "x"));
    const tooLong = JSON.stringify(["x".repeat(MAX_MESSAGE_BYTES + 1)]);
    // "plain text" is the format before messages became a list: in flight at a deploy, it reads as expired.
    for (const raw of ["not json", "{}", "[1]", "[]", '"text"', "plain text", tooMany, tooLong]) {
      await kv.set("op:bad:message", await cipher.seal(raw, "op:bad:message"), 1_000);
      expect(await handoff.getMessages("bad")).toBeNull();
    }
  });

  test("revealed messages live under their own key, by method, and expire", async () => {
    let now = 0;
    const handoff = createTestMessageHandoff(createMemoryStore(() => now));
    await handoff.putRevealed("op1", { lsb: "hello", "dwt-qim": "hi" }, 1_000);
    expect(await handoff.getRevealed("op1")).toEqual({ lsb: "hello", "dwt-qim": "hi" });
    expect(await handoff.getMessages("op1")).toBeNull();
    now = 1_001;
    expect(await handoff.getRevealed("op1")).toBeNull();
  });

  test("revealed messages can be dropped at once", async () => {
    const handoff = createTestMessageHandoff(createMemoryStore());
    await handoff.putRevealed("op1", { lsb: "hello" });
    await handoff.deleteRevealed("op1");
    expect(await handoff.getRevealed("op1")).toBeNull();
  });

  test("rejects a message over the engine limit, counted in bytes", async () => {
    const handoff = createTestMessageHandoff(createMemoryStore());
    await handoff.putMessages("op1", ["x".repeat(MAX_MESSAGE_BYTES)]);
    await expect(
      handoff.putMessages("op2", ["x", "x".repeat(MAX_MESSAGE_BYTES + 1)]),
    ).rejects.toThrow(RangeError);
    await expect(
      handoff.putMessages("op3", ["ż".repeat(MAX_MESSAGE_BYTES / 2 + 1)]),
    ).rejects.toThrow(RangeError);
    await expect(
      handoff.putRevealed("op4", { lsb: "x".repeat(MAX_MESSAGE_BYTES + 1) }),
    ).rejects.toThrow(RangeError);
  });

  test("rejects no messages and more than the layer limit", async () => {
    const handoff = createTestMessageHandoff(createMemoryStore());
    await expect(handoff.putMessages("op1", [])).rejects.toThrow(RangeError);
    await expect(
      handoff.putMessages(
        "op2",
        Array.from({ length: MAX_HANDOFF_MESSAGES + 1 }, () => "x"),
      ),
    ).rejects.toThrow(RangeError);
    await handoff.putMessages(
      "op3",
      Array.from({ length: MAX_HANDOFF_MESSAGES }, () => "x"),
    );
  });

  test("stored values are ciphertext: no plaintext, fresh IV per write", async () => {
    const kv = createMemoryStore();
    const handoff = createTestMessageHandoff(kv);
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    await handoff.putKey("op1", key);
    await handoff.putMessages("op1", ["needle message"]);
    await handoff.putRevealed("op1", { lsb: "needle revealed" });
    const first = (await kv.get("op:op1:key")) as string;
    await handoff.putKey("op1", key);
    expect(await kv.get("op:op1:key")).not.toBe(first);
    for (const name of ["key", "message", "revealed"]) {
      const value = (await kv.get(`op:op1:${name}`)) as string;
      expect(value).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(value).not.toContain("needle");
      expect(value).not.toContain(Buffer.from(key).toString("base64url"));
    }
  });

  test("a value moved to another operation or field does not open", async () => {
    const kv = createMemoryStore();
    const handoff = createTestMessageHandoff(kv);
    await handoff.putKey("op1", new Uint8Array(32).fill(9));
    await handoff.putMessages("op1", ["m"]);
    await kv.set("op:op2:key", (await kv.get("op:op1:key")) as string, 1_000);
    await kv.set("op:op1:revealed", (await kv.get("op:op1:message")) as string, 1_000);
    expect(await handoff.getKey("op2")).toBeNull();
    expect(await handoff.getRevealed("op1")).toBeNull();
  });

  test("a different key cannot read the values", async () => {
    const kv = createMemoryStore();
    await createTestMessageHandoff(kv).putKey("op1", new Uint8Array(32).fill(9));
    const other = createMessageHandoff(
      kv,
      createHandoffCipher(
        Buffer.from(Uint8Array.from({ length: 32 }, (_, i) => i + 7)).toString("base64"),
      ),
    );
    expect(await other.getKey("op1")).toBeNull();
  });

  describe("unreadable values", () => {
    const setup = () => {
      let now = 0;
      const lines: string[] = [];
      const kv = createMemoryStore();
      const handoff = createMessageHandoff(kv, cipher, {
        now: () => now,
        warn: (line) => lines.push(line),
      });
      return { kv, handoff, lines, advance: (ms: number) => (now += ms) };
    };

    test("a value sealed under another key warns once per kind and window, naming only the kind", async () => {
      const { kv, handoff, lines, advance } = setup();
      const other = createHandoffCipher(
        Buffer.from(Uint8Array.from({ length: 32 }, (_, i) => i + 7)).toString("base64"),
      );
      await createMessageHandoff(kv, other).putMessages("op-secret-id", ["hidden text"]);
      expect(await handoff.getMessages("op-secret-id")).toBeNull();
      expect(await handoff.getMessages("op-secret-id")).toBeNull();
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0] as string)).toMatchObject({ kind: "message", suppressed: 0 });
      expect(lines[0]).not.toContain("op-secret-id");
      expect(lines[0]).not.toContain("op:");
      expect(lines[0]).not.toContain("hidden text");
      advance(60_000);
      await handoff.getMessages("op-secret-id");
      expect(lines).toHaveLength(2);
      expect(JSON.parse(lines[1] as string)).toMatchObject({ kind: "message", suppressed: 1 });
    });

    test("a plaintext value left by an older deploy warns for each field kind", async () => {
      const { kv, handoff, lines } = setup();
      await kv.set("op:op1:message", JSON.stringify(["old"]), 1_000);
      await kv.set("op:op1:key", Buffer.alloc(32, 3).toString("base64url"), 1_000);
      await kv.set("op:op1:revealed", JSON.stringify({ lsb: "old" }), 1_000);
      expect(await handoff.getMessages("op1")).toBeNull();
      expect(await handoff.getKey("op1")).toBeNull();
      expect(await handoff.getRevealed("op1")).toBeNull();
      expect(lines.map((line) => JSON.parse(line).kind)).toEqual(["message", "key", "revealed"]);
    });

    test("an absent value does not warn", async () => {
      const { handoff, lines } = setup();
      expect(await handoff.getMessages("none")).toBeNull();
      expect(await handoff.getKey("none")).toBeNull();
      expect(await handoff.getRevealed("none")).toBeNull();
      expect(lines).toEqual([]);
    });
  });
});
