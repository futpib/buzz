import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { getPublicKey, nip19, verifyEvent } from "nostr-tools";
import { storeCredential, forgetCredential } from "@/client/identity";
import type { MessageView, NostrEvent } from "@/server/types";
import { MessageRow } from "./MessageRow";

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

test("reaction badges sign adds/removals, lock pending clicks and preserve others on failure or live updates", async () => {
  const dom = new JSDOM("<div id='app'></div>", {
    url: "https://buzz.test",
    pretendToBeVisual: true,
  });
  const secret = new Uint8Array(32).fill(7);
  const pubkey = getPublicKey(secret);
  const requests: NostrEvent[] = [];
  let respond!: (response: Response) => void;
  const replacements = {
    window: dom.window,
    document: dom.window.document,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    sessionStorage: dom.window.sessionStorage,
    localStorage: dom.window.localStorage,
    fetch: async (_url: unknown, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)).event);
      return new Promise<Response>((resolve) => {
        respond = resolve;
      });
    },
  };
  const previous = new Map(
    Object.keys(replacements).map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  for (const [key, value] of Object.entries(replacements))
    Object.defineProperty(globalThis, key, { configurable: true, value });
  const root = createRoot(document.getElementById("app") as HTMLElement);
  let message: MessageView = {
    id: "a".repeat(64),
    threadRootId: null,
    parentId: null,
    author: {
      pubkey: "b".repeat(64),
      name: "Alice",
      picture: null,
      initials: "A",
      color: "#123456",
    },
    content: "Original",
    createdAt: 100,
    editedAt: null,
    isOwn: false,
    replyCount: 0,
    lastReplyAt: null,
    replyParticipants: [],
    reactions: [{ emoji: "👍", count: 2, reactedByMe: false }],
  };
  const render = () =>
    flushSync(() =>
      root.render(
        createElement(MessageRow, {
          message,
          channelId: "channel",
          expectedPubkey: pubkey,
          channels: [],
          onMessageChange: (next) => {
            assert.ok(next);
            message = next;
            render();
          },
        }),
      ),
    );
  const button = () =>
    document.querySelector<HTMLButtonElement>("button.reaction")!;
  try {
    await storeCredential({ nsec: nip19.nsecEncode(secret), authTag: null });
    render();
    assert.equal(button().getAttribute("aria-pressed"), "false");
    flushSync(() => {
      button().click();
      button().click();
    });
    await tick();
    assert.equal(requests.length, 1);
    assert.equal(button().disabled, true);
    assert.equal(requests[0].kind, 7);
    assert.equal(requests[0].content, "👍");
    assert.ok(
      requests[0].tags.some((t) => t[0] === "e" && t[1] === message.id),
    );
    assert.ok(verifyEvent(requests[0]));
    // Another member reacts and edits while our request is pending.
    message = {
      ...message,
      content: "Updated while pending",
      reactions: [{ emoji: "👍", count: 3, reactedByMe: false }],
    };
    render();
    respond(Response.json({ id: requests[0].id }));
    await tick();
    assert.equal(button().textContent, "👍 4");
    assert.equal(button().getAttribute("aria-pressed"), "true");
    assert.equal(message.content, "Updated while pending");
    flushSync(() => button().click());
    await tick();
    assert.equal(requests[1].kind, 5);
    assert.deepEqual(requests[1].tags, [["e", requests[0].id]]);
    respond(Response.json({ error: "Try again" }, { status: 503 }));
    await tick();
    assert.equal(button().textContent, "👍 4");
    assert.equal(button().getAttribute("aria-pressed"), "true");
    assert.equal(
      document.querySelector('[role="alert"]')?.textContent,
      "Try again",
    );
    flushSync(() => button().click());
    await tick();
    respond(Response.json({ id: requests[2].id }));
    await tick();
    assert.equal(button().textContent, "👍 3");
    assert.equal(button().getAttribute("aria-pressed"), "false");
    assert.equal(document.querySelector('[role="alert"]'), null);
    assert.ok(
      requests.every((event) => event.pubkey === pubkey && verifyEvent(event)),
    );
    message = {
      ...message,
      reactions: [
        {
          emoji: "🔥",
          count: 1,
          reactedByMe: true,
          ownEventId: "c".repeat(64),
        },
      ],
    };
    render();
    flushSync(() => button().click());
    await tick();
    respond(Response.json({}));
    await tick();
    assert.equal(
      button(),
      null,
      "removing the last reaction removes the badge",
    );
  } finally {
    flushSync(() => root.unmount());
    await forgetCredential();
    await tick();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  }
});
