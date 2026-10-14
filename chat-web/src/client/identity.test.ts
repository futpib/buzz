import assert from "node:assert/strict";
import test from "node:test";
import { verifyEvent, nip19 } from "nostr-tools";

import {
  forgetCredential,
  encodeNostrAuthorization,
  loadPersistentCredential,
  makeAuthEvent,
  makeMediaGetAuthEvent,
  makeMediaUploadAuthEvent,
  makeDeletionEvent,
  makeMessageEditEvent,
  makeMessageEvent,
  makeReactionEvent,
  makeTypingEvent,
  storeCredential,
} from "./identity";

const secret = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
const nsec = nip19.nsecEncode(secret);
const credential = {
  nsec,
  authTag: ["auth", "a".repeat(64), "", "b".repeat(128)],
};

test("browser signing returns only public signed events", () => {
  const auth = makeAuthEvent(
    credential,
    "one-time-challenge",
    "wss://relay.example",
    1_700_000_000,
  );
  const message = makeMessageEvent(credential, {
    channelId: "90db6dbb-a9f1-4c04-a4bb-eb5d2beec82b",
    content: "hello",
  });

  assert.equal(verifyEvent(auth), true);
  assert.equal(verifyEvent(message), true);
  assert.equal(JSON.stringify(auth).includes(nsec), false);
  assert.equal(JSON.stringify(message).includes(nsec), false);
  assert.deepEqual(auth.tags.at(-1), credential.authTag);
  assert.deepEqual(message.tags.at(-1), credential.authTag);
});

test("nested browser replies carry canonical root and parent markers", () => {
  const rootId = "a".repeat(64);
  const parentId = "b".repeat(64);
  const message = makeMessageEvent(credential, {
    channelId: "90db6dbb-a9f1-4c04-a4bb-eb5d2beec82b",
    content: "nested",
    rootId,
    parentId,
  });

  assert.equal(verifyEvent(message), true);
  assert.deepEqual(message.tags.slice(0, 3), [
    ["h", "90db6dbb-a9f1-4c04-a4bb-eb5d2beec82b"],
    ["e", rootId, "", "root"],
    ["e", parentId, "", "reply"],
  ]);
});

test("reaction signing works on HTTP origins without crypto.randomUUID", () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  const getRandomValues = crypto.getRandomValues.bind(crypto);
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: { getRandomValues },
  });
  try {
    const first = makeReactionEvent(credential, "a".repeat(64), "👍", 100);
    const second = makeReactionEvent(credential, "a".repeat(64), "👍", 100);
    assert.ok(verifyEvent(first));
    assert.ok(verifyEvent(second));
    assert.notEqual(first.id, second.id);
    assert.match(first.tags[1][1], /^[0-9a-f]{32}$/);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "crypto", descriptor);
    else Reflect.deleteProperty(globalThis, "crypto");
  }
});

test("browser message actions match Android's signed relay shapes", () => {
  const createdAt = 1_700_000_000;
  const channelId = "90db6dbb-a9f1-4c04-a4bb-eb5d2beec82b";
  const targetId = "a".repeat(64);
  const reaction = makeReactionEvent(credential, targetId, "🔥", createdAt);
  const edit = makeMessageEditEvent(
    credential,
    { channelId, targetId, content: "edited" },
    createdAt,
  );
  const deletion = makeDeletionEvent(
    credential,
    { channelId, targetId },
    createdAt,
  );
  const reactionDeletion = makeDeletionEvent(
    credential,
    { targetId: reaction.id },
    createdAt,
  );

  for (const event of [reaction, edit, deletion, reactionDeletion]) {
    assert.equal(verifyEvent(event), true);
    assert.equal(JSON.stringify(event).includes(credential.nsec), false);
    assert.deepEqual(event.tags.at(-1), credential.authTag);
  }
  assert.deepEqual(reaction.tags[0], ["e", targetId]);
  assert.equal(reaction.tags[1][0], "client_nonce");
  const readded = makeReactionEvent(credential, targetId, "🔥", createdAt);
  assert.notEqual(readded.id, reaction.id);
  assert.ok(verifyEvent(readded));
  assert.deepEqual(edit.tags.slice(0, -1), [
    ["h", channelId],
    ["e", targetId],
  ]);
  assert.deepEqual(deletion.tags.slice(0, -1), [
    ["h", channelId],
    ["e", targetId],
  ]);
  assert.deepEqual(reactionDeletion.tags.slice(0, -1), [["e", reaction.id]]);
});

test("browser messages carry attachment metadata inside the signature", () => {
  const imeta = [
    "imeta",
    `url https://relay.example/media/${"a".repeat(64)}.pdf`,
    "m application/pdf",
    `x ${"a".repeat(64)}`,
    "size 1234",
    "filename report.pdf",
  ];
  const message = makeMessageEvent(credential, {
    channelId: "90db6dbb-a9f1-4c04-a4bb-eb5d2beec82b",
    content: "[report.pdf](https://relay.example/media/file.pdf)",
    imetaTags: [imeta],
  });

  assert.equal(verifyEvent(message), true);
  assert.deepEqual(message.tags.at(-2), imeta);
  assert.deepEqual(message.tags.at(-1), credential.authTag);
});

test("browser typing indicators use the channel and thread scope", () => {
  const rootId = "a".repeat(64);
  const threadHeadId = "b".repeat(64);
  const event = makeTypingEvent(credential, {
    channelId: "90db6dbb-a9f1-4c04-a4bb-eb5d2beec82b",
    rootId,
    threadHeadId,
  });

  assert.equal(verifyEvent(event), true);
  assert.equal(event.kind, 20_002);
  assert.equal(event.content, "");
  assert.deepEqual(event.tags.slice(0, 3), [
    ["h", "90db6dbb-a9f1-4c04-a4bb-eb5d2beec82b"],
    ["e", rootId, "", "root"],
    ["e", threadHeadId, "", "reply"],
  ]);
  assert.equal(JSON.stringify(event).includes(credential.nsec), false);
});

test("browser media auth is public, scoped, fresh, and key-free", () => {
  const createdAt = 1_700_000_000;
  const event = makeMediaGetAuthEvent(
    credential,
    "Relay.Example:443",
    createdAt,
  );
  assert.equal(verifyEvent(event), true);
  assert.equal(event.kind, 24_242);
  assert.deepEqual(event.tags, [
    ["t", "get"],
    ["expiration", String(createdAt + 600)],
    ["server", "relay.example:443"],
  ]);
  assert.equal(JSON.stringify(event).includes(credential.nsec), false);
  const authorization = encodeNostrAuthorization(event);
  assert.match(authorization, /^Nostr [A-Za-z0-9_-]+$/);
  const decoded = JSON.parse(
    Buffer.from(authorization.slice(6), "base64url").toString("utf8"),
  );
  assert.equal(decoded.id, event.id);
});

test("browser upload auth is public and bound to hash and relay", () => {
  const createdAt = 1_700_000_000;
  const hash = "a".repeat(64);
  const event = makeMediaUploadAuthEvent(
    credential,
    "Relay.Example:443",
    hash,
    "application/pdf",
    createdAt,
  );

  assert.equal(verifyEvent(event), true);
  assert.deepEqual(event.tags, [
    ["t", "upload"],
    ["x", hash],
    ["expiration", String(createdAt + 600)],
    ["server", "relay.example:443"],
  ]);
  assert.equal(JSON.stringify(event).includes(credential.nsec), false);
});

class MemoryStorage implements Storage {
  readonly values = new Map<string, string>();

  get length(): number {
    return this.values.size;
  }

  clear(): void {
    this.values.clear();
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

test("browser identity survives through the production local fallback", async () => {
  const session = new MemoryStorage();
  const local = new MemoryStorage();
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: session,
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: local,
  });

  await storeCredential(credential);
  assert.match(session.getItem("buzz.identity.v1") ?? "", /nsec1/);
  assert.match(local.getItem("buzz.identity.persistent.v1") ?? "", /nsec1/);

  session.clear();
  assert.deepEqual(await loadPersistentCredential(), credential);
  assert.match(session.getItem("buzz.identity.v1") ?? "", /nsec1/);

  await forgetCredential();
  assert.equal(session.length, 0);
  assert.equal(local.length, 0);
  Reflect.deleteProperty(globalThis, "sessionStorage");
  Reflect.deleteProperty(globalThis, "localStorage");
});

test("channel and forum mentions are signed, deduplicated, and exclude self", () => {
  for (const forum of [false, true])
    for (const rootId of [undefined, "d".repeat(64)]) {
      const own = makeMessageEvent(credential, {
        channelId: "test",
        content: "probe",
      }).pubkey;
      const event = makeMessageEvent(credential, {
        channelId: "test",
        content: "@Alice Smith",
        forum,
        rootId,
        mentionPubkeys: ["a".repeat(64), "a".repeat(64), own],
      });
      assert.ok(verifyEvent(event));
      assert.deepEqual(
        event.tags.filter((tag) => tag[0] === "p"),
        [["p", "a".repeat(64)]],
      );
      assert.equal(event.kind, forum ? (rootId ? 45003 : 45001) : 9);
    }
  assert.throws(
    () =>
      makeMessageEvent(credential, {
        channelId: "test",
        content: "bad",
        mentionPubkeys: ["bad"],
      }),
    /invalid/,
  );
});

test("edit snapshots preserve body identities but notify only newly added recipients", () => {
  const a = "a".repeat(64),
    b = "b".repeat(64);
  for (const current of [[a], [a, b], []]) {
    const event = makeMessageEditEvent(credential, {
      channelId: "test",
      targetId: "e".repeat(64),
      content: "updated",
      originalMentionPubkeys: [a],
      mentionPubkeys: current,
    });
    assert.ok(verifyEvent(event));
    assert.deepEqual(
      event.tags.filter((tag) => tag[0] === "p"),
      current.includes(b) ? [["p", b]] : [],
    );
    assert.deepEqual(
      event.tags.filter((tag) => tag[0] === "mention"),
      current.map((key) => ["mention", key]),
    );
    assert.ok(event.tags.some((tag) => tag[0] === "buzz:mention-snapshot"));
  }
});
