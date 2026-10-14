import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { getPublicKey, nip19 } from "nostr-tools";
import {
  NavigationController,
  navigationInboxCount,
  navigationUpdateUnread,
} from "./workspace-navigation";
import {
  storeCredential,
  forgetCredential,
  makeEncryptedAppDataEvent,
  decryptOwnAppDataEvent,
} from "./identity";
import type {
  NavigationWorkspaceView,
  ReadableUpdateView,
} from "@/server/types";

const until = async (check: () => boolean) => {
  const deadline = Date.now() + 4_000;
  while (!check() && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(check(), "condition completed");
};

test("one controller migrates old flags, merges tabs and relay markers, and persists reads through the signed outbox", async (t) => {
  const dom = new JSDOM("", {
    url: "http://buzz.test",
    pretendToBeVisual: true,
  });
  const secret = new Uint8Array(32).fill(31);
  const pubkey = getPublicKey(secret);
  const credential = { nsec: nip19.nsecEncode(secret), authTag: null };
  const storageKey = `buzz.web-navigation.v1:${pubkey}`;
  const id = "a".repeat(64),
    otherId = "b".repeat(64),
    rootId = "c".repeat(64);
  const update: ReadableUpdateView = {
    id,
    channelId: "channel",
    threadId: rootId,
    createdAt: 10,
    isOwn: false,
  };
  const author = {
    pubkey: "d".repeat(64),
    name: "Other",
    initials: "O",
    picture: null,
    color: "#000",
  };
  const view: NavigationWorkspaceView = {
    candidates: [],
    appDataEvents: [],
    generatedAt: 1,
    inbox: {
      generatedAt: 1,
      items: [
        {
          id,
          channel: null,
          threadId: rootId,
          conversationId: rootId,
          author,
          content: "Unread",
          createdAt: 10,
          categories: ["mention"],
          itemCount: 1,
          updates: [update],
        },
      ],
    },
  };
  class Source extends EventTarget {
    static CLOSED = 2;
    static latest: Source;
    readyState = 1;
    constructor() {
      super();
      Source.latest = this;
    }
    close() {
      this.readyState = 2;
    }
  }
  const replacements = {
    window: dom.window,
    document: dom.window.document,
    localStorage: dom.window.localStorage,
    sessionStorage: dom.window.sessionStorage,
    EventSource: Source,
  };
  const previous = new Map(
    Object.keys(replacements).map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  for (const [key, value] of Object.entries(replacements))
    Object.defineProperty(globalThis, key, { configurable: true, value });
  const published: Record<string, number>[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: unknown, init?: RequestInit) => {
      if (init?.method === "POST") {
        const event = JSON.parse(String(init.body));
        published.push(
          (
            decryptOwnAppDataEvent(credential, event) as {
              contexts: Record<string, number>;
            }
          ).contexts,
        );
        return Response.json({ id: event.id });
      }
      return Response.json(view);
    },
  );
  localStorage.setItem(
    storageKey,
    JSON.stringify({
      version: 1,
      clientId: "test",
      readContexts: { channel: 1 },
      forcedUnread: { channel: id },
    }),
  );
  localStorage.setItem(
    `buzz.message-unread.v1:${pubkey}`,
    JSON.stringify([{ id: otherId, changedAt: 1 }]),
  );
  await storeCredential(credential);
  const controller = new NavigationController(pubkey);
  try {
    controller.start();
    await until(() => controller.snapshot.ready);
    assert.equal(navigationInboxCount(controller.snapshot), 1);
    assert.equal(controller.snapshot.readOverrides?.[id]?.unread, true);
    assert.equal(
      controller.snapshot.readOverrides?.[otherId],
      undefined,
      "obsolete row flags cannot resurrect reads",
    );
    assert.equal(
      localStorage.getItem(`buzz.message-unread.v1:${pubkey}`),
      null,
    );
    controller.markUpdatesRead([update]);
    assert.equal(navigationInboxCount(controller.snapshot), 0);
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    assert.equal(saved.forcedUnread, undefined);
    // Simulate a stale second tab persisting a different read concurrently.
    const incoming = JSON.stringify({
      ...saved,
      readContexts: { [`msg:${otherId}`]: 12 },
    });
    localStorage.setItem(storageKey, incoming);
    window.dispatchEvent(
      new dom.window.StorageEvent("storage", {
        key: storageKey,
        newValue: incoming,
      }),
    );
    assert.equal(controller.snapshot.readContexts[`msg:${id}`], 10);
    assert.equal(controller.snapshot.readContexts[`msg:${otherId}`], 12);
    localStorage.setItem(storageKey, incoming);
    window.dispatchEvent(
      new dom.window.StorageEvent("storage", {
        key: storageKey,
        newValue: incoming,
      }),
    );
    assert.equal(
      JSON.parse(localStorage.getItem(storageKey) ?? "{}").readContexts[
        `msg:${id}`
      ],
      10,
      "stale storage is repaired even without a new read",
    );
    controller.markMessageUnread("channel", id);
    const unreadAt = controller.snapshot.readOverrides?.[id]?.changedAt ?? 0;
    controller.markObservedRead(update, unreadAt - 1);
    assert.equal(
      navigationInboxCount(controller.snapshot),
      1,
      "an in-flight observer cannot undo manual unread",
    );
    controller.markObservedRead(update, unreadAt + 1);
    assert.equal(navigationInboxCount(controller.snapshot), 0);
    // A storage event may still be queued when a user acts in another tab.
    const freshUnreadAt = Date.now() + 1;
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        ...JSON.parse(localStorage.getItem(storageKey) ?? "{}"),
        readOverrides: {
          [id]: {
            unread: true,
            changedAt: freshUnreadAt,
            channelId: "channel",
          },
        },
      }),
    );
    controller.markObservedRead(update, freshUnreadAt - 1);
    assert.equal(
      JSON.parse(localStorage.getItem(storageKey) ?? "{}").readOverrides[id]
        .unread,
      true,
    );
    controller.markUpdatesRead([update]);
    assert.equal(controller.snapshot.readOverrides?.[id]?.unread, false);
    // An old unread storage notification must not resurrect the cleared override.
    const stale = JSON.stringify({
      ...saved,
      readOverrides: {
        [id]: { unread: true, changedAt: unreadAt, channelId: "channel" },
      },
    });
    localStorage.setItem(storageKey, stale);
    window.dispatchEvent(
      new dom.window.StorageEvent("storage", {
        key: storageKey,
        newValue: stale,
      }),
    );
    assert.equal(navigationInboxCount(controller.snapshot), 0);
    // Another device reads the channel: all replies inherit that frontier.
    const remote = makeEncryptedAppDataEvent(credential, {
      coordinate: "read-state:other-device",
      topic: "read-state",
      value: { v: 1, client_id: "other-device", contexts: { channel: 30 } },
    });
    Source.latest.dispatchEvent(
      new MessageEvent("snapshot", {
        data: JSON.stringify({
          ...view,
          appDataEvents: [remote],
          generatedAt: 2,
        }),
      }),
    );
    await until(() => controller.snapshot.readContexts.channel === 30);
    assert.equal(
      navigationUpdateUnread(controller.snapshot, {
        ...update,
        id: otherId,
        createdAt: 20,
      }),
      false,
    );
    assert.equal(
      navigationUpdateUnread(controller.snapshot, {
        ...update,
        id: otherId,
        createdAt: 31,
      }),
      true,
    );
    await until(() => controller.snapshot.pendingPublishes.length === 0);
    assert.ok(
      published.some(
        (contexts) =>
          contexts[`msg:${id}`] === 10 && contexts[`msg:${otherId}`] === 12,
      ),
    );
  } finally {
    controller.dispose();
    await forgetCredential();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  }
});
