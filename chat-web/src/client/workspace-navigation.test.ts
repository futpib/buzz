import assert from "node:assert/strict";
import test from "node:test";

import {
  navigationMetaForChannel,
  navigationUnreadUpdates,
  navigationInboxCount,
  navigationReadContextsForUpdates,
  navigationPublishRetryDelay,
  navigationReadContextsForChannel,
  type NavigationSnapshot,
  navigationUnreadForThread,
} from "./workspace-navigation";

const base: NavigationSnapshot = {
  version: 1,
  clientId: "web-test",
  readContexts: { channel: 10 },
  readOverrides: {},
  stars: {},
  mutes: {},
  sections: [],
  assignments: {},
  sort: {},
  notifications: false,
  archivedOpen: false,
  pendingPublishes: [],
  ready: true,
  candidates: [
    {
      id: "a".repeat(64),
      channelId: "channel",
      channelName: "general",
      channelType: "stream",
      author: {
        pubkey: "b".repeat(64),
        name: "Other",
        picture: null,
        initials: "O",
        color: "#000",
      },
      content: "root",
      createdAt: 11,
      rootId: null,
      parentId: null,
      highPriority: false,
      isOwn: false,
    },
    {
      id: "c".repeat(64),
      channelId: "channel",
      channelName: "general",
      channelType: "stream",
      author: {
        pubkey: "b".repeat(64),
        name: "Other",
        picture: null,
        initials: "O",
        color: "#000",
      },
      content: "mention",
      createdAt: 12,
      rootId: "a".repeat(64),
      parentId: "a".repeat(64),
      highPriority: true,
      isOwn: false,
    },
  ],
  error: null,
};

test("derives channel and thread unread badges from monotonic markers", () => {
  assert.deepEqual(navigationMetaForChannel(base, "channel"), {
    unreadCount: 2,
    highPriorityCount: 1,
    firstUnreadId: "a".repeat(64),
    lastActivityAt: 12,
    muted: false,
    starred: false,
  });
  assert.deepEqual(navigationUnreadForThread(base, "a".repeat(64)), {
    unreadCount: 2,
    highPriorityCount: 1,
    firstUnreadId: "a".repeat(64),
  });
});

test("mute suppresses general badges but preserves priority alerts", () => {
  const snapshot: NavigationSnapshot = {
    ...base,
    mutes: { channel: { value: true, updatedAt: 1 } },
    stars: { channel: { value: true, updatedAt: 1 } },
  };
  const meta = navigationMetaForChannel(snapshot, "channel");
  assert.equal(meta.unreadCount, 1);
  assert.equal(meta.highPriorityCount, 1);
  assert.equal(meta.muted, true);
  assert.equal(meta.starred, true);
});

test("channel markers from other clients cover their older thread replies", () => {
  const snapshot: NavigationSnapshot = {
    ...base,
    readContexts: { channel: 20 },
  };
  const channel = navigationMetaForChannel(snapshot, "channel");
  const thread = navigationUnreadForThread(snapshot, "a".repeat(64));
  assert.equal(channel.unreadCount, 0);
  assert.equal(channel.firstUnreadId, null);
  assert.equal(thread.unreadCount, 0);
});

test("marking a channel read advances its roots and every thread", () => {
  const readContexts = navigationReadContextsForChannel(base, "channel");
  assert.equal(readContexts.channel, 12);
  assert.equal(readContexts[`thread:${"a".repeat(64)}`], undefined);
  assert.equal(
    navigationMetaForChannel({ ...base, readContexts }, "channel").unreadCount,
    0,
  );
});

test("navigation publish retries back off to a bounded recovery cadence", () => {
  assert.equal(navigationPublishRetryDelay(1), 2_000);
  assert.equal(navigationPublishRetryDelay(2), 4_000);
  assert.equal(navigationPublishRetryDelay(5), 32_000);
  assert.equal(navigationPublishRetryDelay(6), 60_000);
  assert.equal(navigationPublishRetryDelay(100), 60_000);
});

const updates = base.candidates.map((candidate) => ({
  ...candidate,
  threadId: candidate.parentId ?? candidate.rootId,
}));

test("opening a timeline reads only displayed roots and preserves replies", () => {
  const readContexts = navigationReadContextsForUpdates(base, [updates[0]]);
  const next = { ...base, readContexts };
  assert.deepEqual(
    navigationUnreadUpdates(next, updates).map((item) => item.id),
    [updates[1].id],
  );
  assert.equal(navigationUnreadForThread(next, updates[0].id).unreadCount, 1);
});

test("grouped Inbox counts include older unread updates even when latest is read", () => {
  const item = {
    id: "group",
    conversationId: "group",
    channel: null,
    threadId: null,
    author: base.candidates[0].author,
    content: "latest",
    createdAt: 12,
    categories: ["mention" as const],
    itemCount: 2,
    updates,
  };
  const snapshot = {
    ...base,
    readContexts: { channel: 10, [`msg:${updates[1].id}`]: 12 },
    inbox: { items: [item], generatedAt: 1 },
  };
  assert.equal(navigationInboxCount(snapshot), 1);
  assert.deepEqual(
    navigationUnreadUpdates(snapshot, updates).map((item) => item.id),
    [updates[0].id],
  );
  const read = {
    ...snapshot,
    readContexts: navigationReadContextsForUpdates(snapshot, updates),
  };
  assert.equal(navigationInboxCount(read), 0);
  assert.equal(navigationMetaForChannel(read, "channel").unreadCount, 0);
});

test("Inbox ignores unrelated priority candidates and own updates, includes global action items", () => {
  assert.equal(
    navigationInboxCount({ ...base, inbox: { items: [], generatedAt: 1 } }),
    0,
  );
  const own = { ...updates[0], isOwn: true };
  const global = {
    ...updates[1],
    id: "action",
    channelId: null,
    threadId: null,
  };
  assert.deepEqual(navigationUnreadUpdates(base, [own, global]), [global]);
  const next = {
    ...base,
    readContexts: navigationReadContextsForUpdates(base, [global]),
  };
  assert.deepEqual(navigationUnreadUpdates(next, [global]), []);
});

test("reading a parent thread does not consume a nested branch", () => {
  const nested = {
    ...updates[1],
    id: "nested",
    threadId: updates[1].id,
    createdAt: 13,
  };
  const snapshot = {
    ...base,
    readContexts: navigationReadContextsForUpdates(base, [updates[1]]),
  };
  assert.deepEqual(navigationUnreadUpdates(snapshot, [updates[1], nested]), [
    nested,
  ]);
  const read = navigationReadContextsForUpdates(snapshot, [nested]);
  assert.equal(read[`thread:${updates[0].id}`], undefined);
  assert.equal(read["msg:nested"], 13);
});

test("explicit channel Mark read includes Inbox updates outside the recent candidate window", () => {
  const older = {
    ...updates[1],
    id: "older",
    threadId: "old-branch",
    createdAt: 15,
  };
  const item = {
    id: older.id,
    conversationId: "old-root",
    channel: null,
    threadId: older.threadId,
    author: base.candidates[0].author,
    content: "old mention",
    createdAt: 15,
    categories: ["mention" as const],
    itemCount: 1,
    updates: [older],
  };
  const snapshot = { ...base, inbox: { items: [item], generatedAt: 1 } };
  assert.equal(navigationInboxCount(snapshot), 1);
  const readContexts = navigationReadContextsForChannel(snapshot, "channel");
  assert.equal(navigationInboxCount({ ...snapshot, readContexts }), 0);
});

test("a manual unread message cannot override reading a different conversation", () => {
  const snapshot = {
    ...base,
    readOverrides: {
      [updates[0].id]: { unread: true, changedAt: 1, channelId: "channel" },
    },
    readContexts: navigationReadContextsForUpdates(base, updates),
  };
  assert.deepEqual(
    navigationUnreadUpdates(snapshot, updates).map((item) => item.id),
    [updates[0].id],
  );
});

test("a shared whole-thread frontier covers nested replies while newer replies remain unread", () => {
  const nested = {
    ...updates[1],
    id: "nested",
    threadId: "branch",
    rootId: updates[0].id,
    createdAt: 13,
  };
  const snapshot = {
    ...base,
    readContexts: { [`thread:${updates[0].id}`]: 13 },
  };
  assert.deepEqual(navigationUnreadUpdates(snapshot, [nested]), []);
  assert.equal(
    navigationUnreadUpdates(snapshot, [{ ...nested, createdAt: 14 }]).length,
    1,
  );
});
