import assert from "node:assert/strict";
import test from "node:test";
import { finalizeEvent } from "nostr-tools";
import { RelayConnection } from "./relay";
import type { NostrEvent } from "./types";

class FakeSocket extends EventTarget {
  static OPEN = 1;
  readyState = 0;
  static latest: FakeSocket;
  mode: "complete" | "drop" | "hold" = "complete";
  requests: string[] = [];
  constructor() {
    super();
    FakeSocket.latest = this;
    queueMicrotask(() => {
      this.readyState = FakeSocket.OPEN;
      this.dispatchEvent(new Event("open"));
      this.frame(["AUTH", "challenge"]);
    });
  }
  frame(frame: unknown[]) {
    this.dispatchEvent(
      new MessageEvent("message", { data: JSON.stringify(frame) }),
    );
  }
  send(data: string) {
    const frame = JSON.parse(data);
    if (frame[0] === "AUTH")
      queueMicrotask(() => this.frame(["OK", frame[1].id, true, ""]));
    if (frame[0] === "EVENT")
      queueMicrotask(() =>
        this.frame([
          "OK",
          frame[1].id,
          true,
          'response:{"channel_id":"test-channel"}',
        ]),
      );
    if (frame[0] === "REQ") {
      this.requests.push(frame[1]);
      queueMicrotask(() => {
        if (this.mode === "drop") this.close();
        else if (this.mode === "complete") this.frame(["EOSE", frame[1]]);
      });
    }
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
}

test("the production relay query finishes immediately when its socket closes", async () => {
  const original = globalThis.WebSocket;
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    writable: true,
    value: FakeSocket,
  });
  process.env.BUZZ_RELAY_URL = "wss://relay.test";
  try {
    const relay = await RelayConnection.open();
    await relay.authenticate({ id: "proof" } as NostrEvent);
    assert.deepEqual(await relay.query([{ kinds: [9] }]), []);
    assert.equal(
      await relay.publishCommand({ id: "dm-command" } as NostrEvent),
      'response:{"channel_id":"test-channel"}',
    );
    assert.equal(
      await relay.publish({ id: "message" } as NostrEvent),
      undefined,
    );
    FakeSocket.latest.requests = [];
    FakeSocket.latest.mode = "hold";
    const concurrent = Array.from({ length: 3 }, () =>
      relay.query([{ kinds: [9] }]),
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(
      FakeSocket.latest.requests.length,
      2,
      "only two REQs may be active on a connection",
    );
    FakeSocket.latest.frame(["EOSE", FakeSocket.latest.requests[0]]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(FakeSocket.latest.requests.length, 3);
    FakeSocket.latest.frame(["EOSE", FakeSocket.latest.requests[1]]);
    FakeSocket.latest.frame(["EOSE", FakeSocket.latest.requests[2]]);
    await Promise.all(concurrent);
    FakeSocket.latest.mode = "drop";
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await assert.rejects(
        Promise.race([
          relay.query([{ kinds: [9] }]),
          new Promise((_, reject) => {
            timer = setTimeout(
              () =>
                reject(new Error("query remained pending after socket close")),
              100,
            );
          }),
        ]),
        /Relay WebSocket closed during query/,
      );
    } finally {
      clearTimeout(timer);
    }
  } finally {
    Object.defineProperty(globalThis, "WebSocket", {
      configurable: true,
      writable: true,
      value: original,
    });
  }
});

test("history queries allow verified progress but bound silence, duplicates, and total time", async (t) => {
  const original = globalThis.WebSocket;
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    writable: true,
    value: FakeSocket,
  });
  process.env.BUZZ_RELAY_URL = "wss://relay.test";
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let relay: RelayConnection | undefined;
  const secret = new Uint8Array(32).fill(1);
  const events = Array.from({ length: 4 }, (_, index) =>
    finalizeEvent(
      { kind: 9, created_at: index + 1, content: "history", tags: [] },
      secret,
    ),
  );
  try {
    relay = await RelayConnection.open();
    await relay.authenticate({ id: "proof" } as NostrEvent);
    const socket = FakeSocket.latest;
    socket.mode = "hold";
    const progressing = relay.query([{ kinds: [9] }]);
    const behindHistory = relay.query([{ kinds: [40004] }]);
    const queuedThread = relay.query([{ ids: [events[2].id] }]);
    await new Promise((resolve) => setImmediate(resolve));
    const [subscription, delayedSubscription] = socket.requests.slice(-2);
    t.mock.timers.tick(14_000);
    socket.frame(["EVENT", subscription, events[0]]);
    t.mock.timers.tick(14_000);
    socket.frame(["EVENT", subscription, events[1]]);
    t.mock.timers.tick(14_000);
    socket.frame(["EOSE", subscription]);
    socket.frame(["EOSE", delayedSubscription]);
    assert.deepEqual(await progressing, events.slice(0, 2));
    assert.deepEqual(await behindHistory, []);
    await new Promise((resolve) => setImmediate(resolve));
    const threadSubscription = socket.requests.at(-1);
    assert.notEqual(threadSubscription, delayedSubscription);
    socket.frame(["EVENT", threadSubscription, events[2]]);
    socket.frame(["EOSE", threadSubscription]);
    assert.deepEqual(await queuedThread, [events[2]]);

    const quiet = relay.query([{ kinds: [9] }]);
    const quietRejected = assert.rejects(quiet, /Relay query timed out/);
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(15_000);
    await quietRejected;

    const duplicates = relay.query([{ kinds: [9] }]);
    const duplicatesRejected = assert.rejects(
      duplicates,
      /Relay query timed out/,
    );
    await new Promise((resolve) => setImmediate(resolve));
    const duplicateSubscription = socket.requests.at(-1);
    socket.frame(["EVENT", duplicateSubscription, events[0]]);
    t.mock.timers.tick(14_000);
    socket.frame(["EVENT", duplicateSubscription, events[0]]);
    socket.frame([
      "EVENT",
      duplicateSubscription,
      { ...events[1], content: "tampered" },
    ]);
    t.mock.timers.tick(1_000);
    await duplicatesRejected;

    const endless = relay.query([{ kinds: [9] }]);
    const deadlineRejected = assert.rejects(endless, /exceeded its time limit/);
    await new Promise((resolve) => setImmediate(resolve));
    const endlessSubscription = socket.requests.at(-1);
    for (const event of events) {
      t.mock.timers.tick(14_000);
      socket.frame(["EVENT", endlessSubscription, event]);
    }
    t.mock.timers.tick(4_000);
    await deadlineRejected;
  } finally {
    relay?.close();
    t.mock.timers.reset();
    Object.defineProperty(globalThis, "WebSocket", {
      configurable: true,
      writable: true,
      value: original,
    });
  }
});
