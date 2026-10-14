import assert from "node:assert/strict";
import test from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type {
  ActivityItemView,
  ChannelView,
  InboxItemView,
  MessageView,
  SearchResultView,
  SentItemView,
  ThreadSummaryView,
} from "@/server/types";
import { ActivityRow } from "@/ui/ActivityShell";
import { InboxRow } from "@/ui/InboxShell";
import { SearchResult } from "@/ui/SearchDialog";
import { SentRow } from "@/ui/SentShell";
import { ThreadSurfaceRow } from "@/ui/ThreadsShell";
import { MessageBody } from "@/ui/MessageBody";

const channel: ChannelView = {
  id: "channel",
  name: "general",
  description: "",
  type: "stream",
  visibility: "private",
  archived: false,
};
const author = {
  pubkey: "a".repeat(64),
  name: "Alice",
  picture: null,
  initials: "A",
  color: "#123456",
};
const content = "**Rich** `message` with [a link](https://example.com).";
const message: MessageView = {
  id: "b".repeat(64),
  threadRootId: null,
  parentId: null,
  author,
  content,
  createdAt: 100,
  editedAt: null,
  isOwn: false,
  replyCount: 2,
  lastReplyAt: 110,
  replyParticipants: [],
  reactions: [{ emoji: "👍", count: 2, reactedByMe: false }],
};

function assertRichMessage(markup: string) {
  assert.match(markup, /class="message-body"/);
  assert.match(markup, /<strong>Rich<\/strong>/);
  assert.match(markup, /<code>message<\/code>/);
  assert.match(markup, /href="https:\/\/example\.com"/);
}

test("every message index surface uses the canonical rich body", () => {
  const inbox: InboxItemView = {
    id: message.id,
    conversationId: message.id,
    channel,
    threadId: message.id,
    author,
    content,
    createdAt: 100,
    updates: [],
    categories: ["mention"],
    itemCount: 1,
  };
  const activity: ActivityItemView = {
    id: message.id,
    conversationId: message.id,
    channel,
    threadId: message.id,
    author,
    content,
    createdAt: 100,
    updates: [],
    kind: "message",
    itemCount: 1,
    isOwn: false,
  };
  const sent: SentItemView = {
    id: message.id,
    channel,
    threadId: message.id,
    message,
  };
  const thread: ThreadSummaryView = {
    channel,
    root: message,
    activityAt: 110,
  };
  const search: SearchResultView = {
    id: message.id,
    channelId: channel.id,
    channelName: channel.name,
    threadId: message.id,
    author,
    content,
    createdAt: 100,
    isOwn: false,
  };

  const surfaces = [
    createElement(InboxRow, {
      channels: [channel],
      generatedAt: 120_000,
      item: inbox,
    }),
    createElement(ActivityRow, {
      channels: [channel],
      generatedAt: 120_000,
      item: activity,
    }),
    createElement(SentRow, {
      expectedPubkey: author.pubkey,
      channels: [channel],
      generatedAt: 120_000,
      item: sent,
    }),
    createElement(ThreadSurfaceRow, {
      expectedPubkey: author.pubkey,
      channels: [channel],
      generatedAt: 120_000,
      summary: thread,
      unread: { unreadCount: 1, highPriorityCount: 0 },
    }),
    createElement(SearchResult, {
      channels: [channel],
      onOpen: () => undefined,
      result: search,
    }),
  ];

  for (const surface of surfaces) {
    assertRichMessage(renderToStaticMarkup(surface));
  }
});

test("message index previews retain the complete body for expansion", () => {
  const tail = "TAIL_CAN_BE_EXPANDED";
  const markup = renderToStaticMarkup(
    createElement(InboxRow, {
      channels: [channel],
      generatedAt: 120_000,
      item: {
        id: message.id,
        conversationId: message.id,
        channel,
        threadId: message.id,
        author,
        content: `**Rich** preview.\n\nSecond block.\n\nThird block.\n\n${tail}`,
        createdAt: 100,
        updates: [],
        categories: ["mention"],
        itemCount: 1,
      } satisfies InboxItemView,
    }),
  );

  assert.match(markup, /<strong>Rich<\/strong>/);
  assert.match(markup, new RegExp(tail));
  assert.match(markup, /message-surface-body/);
});

test("full timeline messages remain unbounded", () => {
  const tail = "TAIL_REMAINS_IN_FULL_MESSAGE";
  const markup = renderToStaticMarkup(
    createElement(MessageBody, {
      channels: [channel],
      content: `First block.\n\nSecond block.\n\nThird block.\n\n${tail}`,
    }),
  );

  assert.match(markup, /class="message-body"/);
  assert.doesNotMatch(markup, /message-body-preview/);
  assert.match(markup, new RegExp(tail));
});

test("Inbox exposes unread updates and opens their branch even when latest is read", () => {
  const update = {
    id: "older-update",
    channelId: channel.id,
    threadId: "nested-branch",
    createdAt: 90,
    isOwn: false,
  };
  const markup = renderToStaticMarkup(
    createElement(InboxRow, {
      channels: [channel],
      generatedAt: 120_000,
      unread: [update],
      onMarkRead: () => {},
      item: {
        id: message.id,
        conversationId: message.id,
        channel,
        threadId: message.id,
        author,
        content,
        createdAt: 100,
        categories: ["mention"],
        itemCount: 2,
        updates: [update],
      },
    }),
  );
  assert.match(markup, /message-row-unread/);
  assert.match(markup, /1 unread/);
  assert.match(markup, /Mark read/);
  assert.match(markup, /thread=nested-branch&amp;message=older-update/);
});
