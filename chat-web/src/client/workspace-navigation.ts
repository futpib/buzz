"use client";

import { useEffect, useSyncExternalStore } from "react";

import {
  decryptOwnAppDataEvent,
  loadSigningCredential,
  makeEncryptedAppDataEvent,
  signingIdentitySignal,
} from "@/client/identity";
import { responseError, restoreBrowserSession } from "@/client/browser-session";
import {
  mergeReadContexts,
  mergeReadOverrides,
  updateIsUnread,
  type ReadOverride,
} from "@/client/read-state";
import { PreferencePublisher } from "@/client/preference-publisher";
import { readStatePayloads } from "@/client/read-state-payload";
export { navigationPublishRetryDelay } from "@/client/preference-publisher";

import type {
  ChannelView,
  NavigationCandidateView,
  NavigationWorkspaceView,
  ReadableUpdateView,
} from "@/server/types";

type ToggleEntry = { value: boolean; updatedAt: number };
export type NavigationSection = { id: string; name: string; order: number };
export type NavigationSortMode = "alpha" | "recent";
export type NavigationSortGroup =
  | "starred"
  | "channels"
  | "forums"
  | "dms"
  | `section:${string}`;

type StoredNavigation = {
  version: 1;
  clientId: string;
  readContexts: Record<string, number>;
  readOverrides?: Record<string, ReadOverride>;
  stars: Record<string, ToggleEntry>;
  mutes: Record<string, ToggleEntry>;
  sections: NavigationSection[];
  assignments: Record<string, string>;
  sort: Record<string, NavigationSortMode>;
  notifications: boolean;
  archivedOpen: boolean;
  pendingPublishes: string[];
};

export type NavigationSnapshot = StoredNavigation & {
  ready: boolean;
  candidates: NavigationCandidateView[];
  inbox?: NavigationWorkspaceView["inbox"];
  error: string | null;
};

export type ChannelNavigationMeta = {
  unreadCount: number;
  highPriorityCount: number;
  firstUnreadId: string | null;
  lastActivityAt: number;
  muted: boolean;
  starred: boolean;
};

const STORAGE_PREFIX = "buzz.web-navigation.v1";
const MAX_CANDIDATES = 5_000;
const EMPTY: NavigationSnapshot = {
  version: 1,
  clientId: "pending",
  readContexts: {},
  readOverrides: {},
  stars: {},
  mutes: {},
  sections: [],
  assignments: {},
  sort: {},
  notifications: false,
  archivedOpen: false,
  pendingPublishes: [],
  ready: false,
  candidates: [],
  error: null,
};

function storageKey(pubkey: string): string {
  return `${STORAGE_PREFIX}:${pubkey.toLowerCase()}`;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function randomClientId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `web-${Date.now().toString(36)}`;
}

function parseToggleEntries(value: unknown): Record<string, ToggleEntry> {
  if (!record(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([id, raw]): [string, ToggleEntry][] => {
      if (!record(raw)) return [];
      const enabled = raw.value ?? raw.starred ?? raw.muted;
      return typeof enabled === "boolean" &&
        typeof raw.updatedAt === "number" &&
        Number.isFinite(raw.updatedAt)
        ? [[id, { value: enabled, updatedAt: raw.updatedAt }]]
        : [];
    }),
  );
}

function parseReadContexts(value: unknown): Record<string, number> {
  if (!record(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, number] =>
        typeof entry[1] === "number" &&
        Number.isInteger(entry[1]) &&
        entry[1] >= 0 &&
        entry[1] <= 4_294_967_295,
    ),
  );
}

function parseSections(value: unknown): NavigationSection[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((raw): NavigationSection[] => {
      if (
        !record(raw) ||
        typeof raw.id !== "string" ||
        typeof raw.name !== "string" ||
        typeof raw.order !== "number"
      ) {
        return [];
      }
      return [{ id: raw.id, name: raw.name.trim(), order: raw.order }];
    })
    .filter((section) => section.name.length > 0)
    .sort((a, b) => a.order - b.order)
    .slice(0, 100);
}

function parseAssignments(value: unknown): Record<string, string> {
  if (!record(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

function parseSort(value: unknown): Record<string, NavigationSortMode> {
  if (!record(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, NavigationSortMode] =>
        entry[1] === "alpha" || entry[1] === "recent",
    ),
  );
}

const NAVIGATION_PREFERENCE_COORDINATES = new Set([
  "channel-mutes",
  "channel-sections",
  "channel-sort",
  "channel-stars",
]);

function parsePendingPublishes(value: unknown, clientId: string): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.filter(
        (coordinate): coordinate is string =>
          typeof coordinate === "string" &&
          (NAVIGATION_PREFERENCE_COORDINATES.has(coordinate) ||
            coordinate === `read-state:${clientId}`),
      ),
    ),
  ].sort();
}

function parseReadOverrides(
  value: unknown,
  legacy?: unknown,
): Record<string, ReadOverride> {
  const result: Record<string, ReadOverride> = {};
  if (record(value))
    for (const [id, item] of Object.entries(value)) {
      if (
        record(item) &&
        typeof item.unread === "boolean" &&
        typeof item.changedAt === "number" &&
        Number.isFinite(item.changedAt) &&
        (typeof item.channelId === "string" || item.channelId === null)
      ) {
        result[id] = {
          unread: item.unread,
          changedAt: item.changedAt,
          channelId: item.channelId,
        };
      }
    }
  // The navigation override was authoritative in the previous UI. Do not
  // resurrect the obsolete per-row flags, which could survive a later read.
  if (!record(value) && record(legacy))
    for (const [channelId, id] of Object.entries(legacy)) {
      if (typeof id === "string")
        result[id] = { unread: true, changedAt: Date.now(), channelId };
    }
  return result;
}

function readLocal(pubkey: string): StoredNavigation {
  const fallback: StoredNavigation = {
    ...EMPTY,
    clientId: randomClientId(),
  };
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(storageKey(pubkey)) ?? "null",
    ) as unknown;
    if (!record(parsed) || parsed.version !== 1) return fallback;
    const clientId =
      typeof parsed.clientId === "string" && parsed.clientId.length <= 64
        ? parsed.clientId
        : fallback.clientId;
    return {
      version: 1,
      clientId,
      readContexts: parseReadContexts(parsed.readContexts),
      readOverrides: parseReadOverrides(
        parsed.readOverrides,
        parsed.forcedUnread,
      ),
      stars: parseToggleEntries(parsed.stars),
      mutes: parseToggleEntries(parsed.mutes),
      sections: parseSections(parsed.sections),
      assignments: parseAssignments(parsed.assignments),
      sort: parseSort(parsed.sort),
      notifications: parsed.notifications === true,
      archivedOpen: parsed.archivedOpen === true,
      pendingPublishes: parsePendingPublishes(
        parsed.pendingPublishes,
        clientId,
      ),
    };
  } catch {
    return fallback;
  }
}

function mergeToggles(
  local: Record<string, ToggleEntry>,
  remote: Record<string, ToggleEntry>,
): Record<string, ToggleEntry> {
  const result = { ...local };
  for (const [id, entry] of Object.entries(remote)) {
    if (!result[id] || entry.updatedAt > result[id].updatedAt) {
      result[id] = entry;
    }
  }
  return result;
}

export function navigationUpdateUnread(
  snapshot: NavigationSnapshot,
  update: ReadableUpdateView,
): boolean {
  return updateIsUnread(snapshot, update);
}

function candidateCoordinate(
  candidate: NavigationCandidateView,
): ReadableUpdateView {
  return { ...candidate, threadId: candidate.parentId ?? candidate.rootId };
}

function candidateUnread(
  snapshot: NavigationSnapshot,
  candidate: NavigationCandidateView,
): boolean {
  return navigationUpdateUnread(snapshot, candidateCoordinate(candidate));
}

export function navigationUnreadUpdates(
  snapshot: NavigationSnapshot,
  updates: ReadableUpdateView[],
) {
  return updates
    .filter((update) => navigationUpdateUnread(snapshot, update))
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

export function navigationInboxCount(snapshot: NavigationSnapshot): number {
  if (!snapshot.ready) return 0;
  return (
    snapshot.inbox?.items.filter(
      (item) => navigationUnreadUpdates(snapshot, item.updates).length > 0,
    ).length ?? 0
  );
}

/** Only advance the messages actually displayed, never unopened branches. */
export function navigationReadContextsForUpdates(
  snapshot: NavigationSnapshot,
  updates: ReadableUpdateView[],
): Record<string, number> {
  const contexts = { ...snapshot.readContexts };
  for (const update of updates) {
    contexts[`msg:${update.id}`] = Math.max(
      contexts[`msg:${update.id}`] ?? 0,
      update.createdAt,
    );
  }
  return contexts;
}

export function navigationMetaForChannel(
  snapshot: NavigationSnapshot,
  channelId: string,
): ChannelNavigationMeta {
  const candidates = snapshot.candidates.filter(
    (candidate) => candidate.channelId === channelId,
  );
  const unread = candidates.filter((candidate) =>
    candidateUnread(snapshot, candidate),
  );
  const highPriorityCount = unread.filter(
    (candidate) => candidate.highPriority,
  ).length;
  const muted = snapshot.mutes[channelId]?.value === true;
  return {
    unreadCount: muted ? highPriorityCount : unread.length,
    highPriorityCount,
    firstUnreadId:
      (muted ? unread.filter((candidate) => candidate.highPriority) : unread)[0]
        ?.id ?? null,
    lastActivityAt: candidates.at(-1)?.createdAt ?? 0,
    muted,
    starred: snapshot.stars[channelId]?.value === true,
  };
}

export function navigationUnreadForThread(
  snapshot: NavigationSnapshot,
  rootId: string,
): {
  unreadCount: number;
  highPriorityCount: number;
  firstUnreadId: string | null;
} {
  const unread = snapshot.candidates.filter(
    (candidate) =>
      (candidate.id === rootId ||
        candidate.rootId === rootId ||
        candidate.parentId === rootId) &&
      candidateUnread(snapshot, candidate),
  );
  const highPriorityCount = unread.filter(
    (candidate) => candidate.highPriority,
  ).length;
  const channelId = unread[0]?.channelId;
  const visible =
    channelId && snapshot.mutes[channelId]?.value === true
      ? unread.filter((candidate) => candidate.highPriority)
      : unread;
  return {
    unreadCount: visible.length,
    highPriorityCount,
    firstUnreadId: visible[0]?.id ?? null,
  };
}

export function navigationReadContextsForChannel(
  snapshot: NavigationSnapshot,
  channelId: string,
): Record<string, number> {
  const readContexts = { ...snapshot.readContexts };
  const updates = [
    ...snapshot.candidates.map(candidateCoordinate),
    ...(snapshot.inbox?.items.flatMap((item) => item.updates) ?? []),
  ];
  for (const update of updates) {
    if (update.channelId !== channelId) continue;
    readContexts[channelId] = Math.max(
      readContexts[channelId] ?? 0,
      update.createdAt,
    );
  }
  return readContexts;
}

export class NavigationController {
  private listeners = new Set<() => void>();
  private channels: ChannelView[] = [];
  private source: EventSource | null = null;
  private started = false;
  private bootstrapAttempt = 0;
  private bootstrapping = false;
  private refreshTimer: ReturnType<typeof setInterval> | undefined;
  private publisher: PreferencePublisher;
  private publishCreatedAt = new Map<string, number>();
  private pendingCoordinates: Set<string>;
  snapshot: NavigationSnapshot;

  constructor(readonly pubkey: string) {
    this.snapshot = {
      ...readLocal(pubkey),
      ...{ ready: false, candidates: [], error: null },
    };
    this.pendingCoordinates = new Set(this.snapshot.pendingPublishes);
    this.publisher = new PreferencePublisher({
      initial: this.snapshot.pendingPublishes,
      send: (coordinate) => this.publish(coordinate),
      changed: (pendingPublishes, error) => {
        this.pendingCoordinates = new Set(pendingPublishes);
        this.commit({ pendingPublishes, error });
      },
    });
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = () => this.snapshot;

  updateChannels(channels: ChannelView[]) {
    this.channels = channels;
  }

  updateInbox(inbox: NonNullable<NavigationWorkspaceView["inbox"]>) {
    if (
      !this.snapshot.inbox ||
      inbox.generatedAt > this.snapshot.inbox.generatedAt
    ) {
      this.commit({ inbox }, false);
    }
  }

  private commit(next: Partial<NavigationSnapshot>, persist = true) {
    const local = persist ? readLocal(this.pubkey) : this.snapshot;
    this.snapshot = {
      ...this.snapshot,
      ...next,
      readContexts: mergeReadContexts(
        this.snapshot.readContexts,
        local.readContexts,
        next.readContexts ?? {},
      ),
      readOverrides: mergeReadOverrides(
        this.snapshot.readOverrides,
        local.readOverrides,
        next.readOverrides,
      ),
    };
    if (persist) {
      try {
        const {
          ready: _ready,
          candidates: _candidates,
          inbox: _inbox,
          error: _error,
          ...stored
        } = this.snapshot;
        window.localStorage.setItem(
          storageKey(this.pubkey),
          JSON.stringify(stored),
        );
        window.localStorage.removeItem?.(
          `buzz.message-unread.v1:${this.pubkey}`,
        );
      } catch {
        // Navigation remains usable for the current tab when storage is denied.
      }
    }
    for (const listener of this.listeners) listener();
  }

  start() {
    if (this.started) return;
    this.started = true;
    window.addEventListener("online", this.onResume);
    window.addEventListener("storage", this.onStorage);
    document.addEventListener("visibilitychange", this.onResume);
    this.refreshTimer = setInterval(this.onResume, 30_000);
    void this.bootstrap();
  }

  private onResume = () => {
    if (document.visibilityState !== "visible") return;
    this.retryPending();
    void this.bootstrap();
  };

  dispose() {
    this.started = false;
    clearInterval(this.refreshTimer);
    this.source?.close();
    this.publisher.dispose();
    window.removeEventListener("online", this.onResume);
    window.removeEventListener("storage", this.onStorage);
    document.removeEventListener("visibilitychange", this.onResume);
  }

  private onStorage = (event: StorageEvent) => {
    if (event.key !== storageKey(this.pubkey) || !event.newValue) return;
    const before = JSON.stringify([
      this.snapshot.readContexts,
      this.snapshot.readOverrides,
    ]);
    const local = readLocal(this.pubkey);
    const contexts = mergeReadContexts(
      this.snapshot.readContexts,
      local.readContexts,
    );
    const overrides = mergeReadOverrides(
      this.snapshot.readOverrides,
      local.readOverrides,
    );
    const joined = JSON.stringify([contexts, overrides]);
    const stored = JSON.stringify([local.readContexts, local.readOverrides]);
    if (before === joined && stored === joined) return;
    this.commit(
      {
        ...local,
        clientId: this.snapshot.clientId,
        pendingPublishes: this.snapshot.pendingPublishes,
        readContexts: contexts,
        readOverrides: overrides,
      },
      false,
    );
    // Repair a concurrent stale write, but never echo an already joined state.
    if (joined !== stored)
      this.schedulePublish(`read-state:${this.snapshot.clientId}`);
  };

  retryPending = () => this.publisher.retry();

  private async bootstrap() {
    if (this.bootstrapping) return;
    this.bootstrapping = true;
    try {
      const get = () =>
        fetch("/api/navigation", {
          cache: "no-store",
          signal: AbortSignal.timeout(30_000),
        });
      let response = await get();
      if (response.status === 401) {
        await restoreBrowserSession(this.pubkey);
        response = await get();
      }
      if (response.status === 401) {
        window.location.assign(
          `/login?next=${encodeURIComponent(location.pathname + location.search)}`,
        );
        return;
      }
      if (!response.ok) throw new Error("Navigation state could not be loaded");
      await this.applyWorkspace(
        (await response.json()) as NavigationWorkspaceView,
      );
      this.bootstrapAttempt = 0;
      if (!this.source || this.source.readyState === EventSource.CLOSED)
        this.connectLive();
      this.retryPending();
    } catch (error) {
      this.commit({
        ready: true,
        error:
          error instanceof Error
            ? error.message
            : "Navigation state could not be loaded",
      });
      this.bootstrapAttempt += 1;
      if (this.bootstrapAttempt <= 5) {
        window.setTimeout(
          () => void this.bootstrap(),
          Math.min(8_000, 1_000 * 2 ** (this.bootstrapAttempt - 1)),
        );
      }
    } finally {
      this.bootstrapping = false;
    }
  }

  private async applyWorkspace(view: NavigationWorkspaceView) {
    if (view.inbox) this.updateInbox(view.inbox);
    const credential = await loadSigningCredential(this.pubkey);
    const readContexts = { ...this.snapshot.readContexts };
    let stars = { ...this.snapshot.stars };
    let mutes = { ...this.snapshot.mutes };
    let sections = this.snapshot.sections;
    let assignments = this.snapshot.assignments;
    let sort = this.snapshot.sort;
    let sectionsHead = -1;
    let sortHead = -1;
    if (credential) {
      for (const event of view.appDataEvents) {
        let value: unknown;
        try {
          value = decryptOwnAppDataEvent(credential, event);
        } catch {
          continue;
        }
        const coordinate = event.tags.find((tag) => tag[0] === "d")?.[1];
        if (coordinate) {
          this.publishCreatedAt.set(
            coordinate,
            Math.max(
              this.publishCreatedAt.get(coordinate) ?? 0,
              event.created_at,
            ),
          );
        }
        if (coordinate?.startsWith("read-state:")) {
          if (record(value) && value.v === 1) {
            const remote = parseReadContexts(value.contexts);
            for (const [key, timestamp] of Object.entries(remote)) {
              readContexts[key] = Math.max(readContexts[key] ?? 0, timestamp);
            }
          }
        } else if (coordinate === "channel-stars" && record(value)) {
          stars = mergeToggles(stars, parseToggleEntries(value.channels));
        } else if (coordinate === "channel-mutes" && record(value)) {
          mutes = mergeToggles(mutes, parseToggleEntries(value.channels));
        } else if (
          coordinate === "channel-sections" &&
          !this.pendingCoordinates.has(coordinate) &&
          event.created_at > sectionsHead &&
          record(value)
        ) {
          sections = parseSections(value.sections);
          assignments = parseAssignments(value.assignments);
          sectionsHead = event.created_at;
        } else if (
          coordinate === "channel-sort" &&
          !this.pendingCoordinates.has(coordinate) &&
          event.created_at > sortHead &&
          record(value)
        ) {
          sort = parseSort(value.groups);
          sortHead = event.created_at;
        }
      }
    }
    const candidates = [
      ...new Map(view.candidates.map((item) => [item.id, item])).values(),
    ]
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
      .slice(-MAX_CANDIDATES);
    this.commit({
      candidates,
      readContexts,
      stars,
      mutes,
      sections,
      assignments,
      sort,
      pendingPublishes: [...this.pendingCoordinates].sort(),
      ready: true,
      error: this.pendingCoordinates.size === 0 ? null : this.snapshot.error,
    });
  }

  private connectLive() {
    this.source?.close();
    const source = new EventSource("/api/navigation/live");
    this.source = source;
    source.onopen = this.retryPending;
    source.addEventListener("snapshot", (event) => {
      void this.applyWorkspace(
        JSON.parse(
          (event as MessageEvent<string>).data,
        ) as NavigationWorkspaceView,
      );
    });
    source.addEventListener("candidate", (event) => {
      const candidate = JSON.parse(
        (event as MessageEvent<string>).data,
      ) as NavigationCandidateView;
      this.notify(candidate);
    });
    source.addEventListener("status", (event) => {
      const status = JSON.parse((event as MessageEvent<string>).data);
      if (status.state === "degraded")
        this.commit(
          { error: status.message ?? "Read state sync is reconnecting" },
          false,
        );
    });
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED) {
        this.commit({ error: "Live navigation updates disconnected" }, false);
      }
    };
  }

  private notify(candidate: NavigationCandidateView) {
    if (
      !this.snapshot.notifications ||
      candidate.isOwn ||
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    ) {
      return;
    }
    const muted = this.snapshot.mutes[candidate.channelId]?.value === true;
    if (muted && !candidate.highPriority) return;
    const notification = new Notification(
      candidate.highPriority
        ? `${candidate.author.name} mentioned you in #${candidate.channelName}`
        : `New message in #${candidate.channelName}`,
      { body: candidate.content.slice(0, 180), tag: candidate.id },
    );
    notification.onclick = () => {
      window.focus();
      window.location.assign(
        `/channels/${candidate.channelId}?${new URLSearchParams({
          ...(candidate.rootId ? { thread: candidate.rootId } : {}),
          message: candidate.id,
        })}`,
      );
      notification.close();
    };
  }

  private schedulePublish(coordinate: string) {
    this.publisher.enqueue(coordinate);
  }

  private payload(coordinate: string): { topic: string; value: unknown } {
    if (coordinate === "channel-stars") {
      return {
        topic: coordinate,
        value: {
          version: 1,
          channels: Object.fromEntries(
            Object.entries(this.snapshot.stars).map(([id, entry]) => [
              id,
              { starred: entry.value, updatedAt: entry.updatedAt },
            ]),
          ),
        },
      };
    }
    if (coordinate === "channel-mutes") {
      return {
        topic: coordinate,
        value: {
          version: 1,
          channels: Object.fromEntries(
            Object.entries(this.snapshot.mutes).map(([id, entry]) => [
              id,
              { muted: entry.value, updatedAt: entry.updatedAt },
            ]),
          ),
        },
      };
    }
    if (coordinate === "channel-sections") {
      return {
        topic: coordinate,
        value: {
          version: 1,
          sections: this.snapshot.sections,
          assignments: this.snapshot.assignments,
        },
      };
    }
    return {
      topic: coordinate,
      value: { version: 1, groups: this.snapshot.sort },
    };
  }

  private async publish(coordinate: string) {
    const identitySignal = signingIdentitySignal();
    const credential = await loadSigningCredential(this.pubkey);
    if (!credential)
      throw new Error("Sign in again to sync your saved preferences");
    const payloads = coordinate.startsWith("read-state:")
      ? readStatePayloads(this.snapshot.clientId, this.snapshot.readContexts)
      : [{ coordinate, ...this.payload(coordinate) }];
    // One durable queue entry covers the whole snapshot. Partial failure leaves
    // it pending; a newer local edit gets its own pass after this one completes.
    for (const payload of payloads) {
      identitySignal.throwIfAborted();
      const createdAt = Math.max(
        Math.floor(Date.now() / 1_000),
        (this.publishCreatedAt.get(payload.coordinate) ?? 0) + 1,
      );
      const event = makeEncryptedAppDataEvent(credential, payload, createdAt);
      const post = () =>
        fetch("/api/navigation", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(event),
          signal: AbortSignal.any([
            identitySignal,
            AbortSignal.timeout(30_000),
          ]),
        });
      let response = await post();
      if (response.status === 401) {
        await restoreBrowserSession(this.pubkey);
        response = await post();
        if (!identitySignal.aborted) this.connectLive();
      }
      if (!response.ok)
        throw new Error(
          await responseError(response, "Preference sync failed"),
        );
      // Failed attempts must not keep moving the timestamp into the future.
      this.publishCreatedAt.set(
        payload.coordinate,
        Math.max(this.publishCreatedAt.get(payload.coordinate) ?? 0, createdAt),
      );
    }
  }

  private nextReadChange() {
    const stored = readLocal(this.pubkey);
    return Math.max(
      Date.now(),
      ...Object.values(
        mergeReadOverrides(this.snapshot.readOverrides, stored.readOverrides),
      ).map((entry) => entry.changedAt + 1),
    );
  }

  markChannelRead(channelId: string) {
    const readOverrides = mergeReadOverrides(
      this.snapshot.readOverrides,
      readLocal(this.pubkey).readOverrides,
    );
    const changedAt = this.nextReadChange();
    for (const [id, entry] of Object.entries(readOverrides))
      if (entry.channelId === channelId)
        readOverrides[id] = { ...entry, unread: false, changedAt };
    this.commit({
      readContexts: navigationReadContextsForChannel(this.snapshot, channelId),
      readOverrides,
    });
    this.schedulePublish(`read-state:${this.snapshot.clientId}`);
  }

  markChannelUnread(channelId: string) {
    const latest = this.snapshot.candidates
      .filter(
        (candidate) => candidate.channelId === channelId && !candidate.isOwn,
      )
      .at(-1);
    if (latest) this.markMessageUnread(channelId, latest.id);
  }

  markMessageUnread(channelId: string, messageId: string) {
    this.commit({
      readOverrides: {
        ...this.snapshot.readOverrides,
        [messageId]: {
          unread: true,
          changedAt: this.nextReadChange(),
          channelId,
        },
      },
    });
  }

  markObservedRead(update: ReadableUpdateView, visibleSince: number) {
    const override = mergeReadOverrides(
      this.snapshot.readOverrides,
      readLocal(this.pubkey).readOverrides,
    )[update.id];
    // A manual Mark unread during this viewing session must stay unread.
    if (override?.unread && override.changedAt >= visibleSince) return;
    this.markUpdatesRead([update]);
  }

  markUpdatesRead(updates: ReadableUpdateView[]) {
    const local = readLocal(this.pubkey);
    const state = {
      ...this.snapshot,
      readContexts: mergeReadContexts(
        this.snapshot.readContexts,
        local.readContexts,
      ),
      readOverrides: mergeReadOverrides(
        this.snapshot.readOverrides,
        local.readOverrides,
      ),
    };
    const changed = updates.filter(
      (update) => !update.isOwn && navigationUpdateUnread(state, update),
    );
    if (!changed.length) return;
    const readOverrides = state.readOverrides;
    const changedAt = this.nextReadChange();
    for (const update of changed)
      if (readOverrides[update.id])
        readOverrides[update.id] = {
          unread: false,
          changedAt,
          channelId: update.channelId,
        };
    this.commit({
      readContexts: navigationReadContextsForUpdates(this.snapshot, changed),
      readOverrides,
    });
    this.schedulePublish(`read-state:${this.snapshot.clientId}`);
  }

  markMessageRead(messageId: string, createdAt: number) {
    const candidate = this.snapshot.candidates.find(
      (item) => item.id === messageId,
    );
    this.markUpdatesRead([
      {
        id: messageId,
        createdAt,
        channelId:
          candidate?.channelId ??
          this.snapshot.readOverrides?.[messageId]?.channelId ??
          null,
        threadId: candidate?.parentId ?? candidate?.rootId ?? null,
        rootId: candidate?.rootId,
        isOwn: candidate?.isOwn ?? false,
      },
    ]);
  }

  toggleStar(channelId: string) {
    const current = this.snapshot.stars[channelId]?.value === true;
    this.commit({
      stars: {
        ...this.snapshot.stars,
        [channelId]: { value: !current, updatedAt: Date.now() },
      },
    });
    this.schedulePublish("channel-stars");
  }

  toggleMute(channelId: string) {
    const current = this.snapshot.mutes[channelId]?.value === true;
    this.commit({
      mutes: {
        ...this.snapshot.mutes,
        [channelId]: { value: !current, updatedAt: Date.now() },
      },
    });
    this.schedulePublish("channel-mutes");
  }

  createSection(name: string) {
    const clean = name.trim().slice(0, 60);
    if (!clean) return;
    const id = globalThis.crypto?.randomUUID?.() ?? `section-${Date.now()}`;
    this.commit({
      sections: [
        ...this.snapshot.sections,
        { id, name: clean, order: this.snapshot.sections.length },
      ],
    });
    this.schedulePublish("channel-sections");
  }

  deleteSection(sectionId: string) {
    this.commit({
      sections: this.snapshot.sections.filter(
        (section) => section.id !== sectionId,
      ),
      assignments: Object.fromEntries(
        Object.entries(this.snapshot.assignments).filter(
          ([, id]) => id !== sectionId,
        ),
      ),
    });
    this.schedulePublish("channel-sections");
  }

  moveSection(sectionId: string, direction: -1 | 1) {
    const sections = [...this.snapshot.sections].sort(
      (left, right) => left.order - right.order,
    );
    const index = sections.findIndex((section) => section.id === sectionId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= sections.length) return;
    [sections[index], sections[target]] = [sections[target], sections[index]];
    this.commit({
      sections: sections.map((section, order) => ({ ...section, order })),
    });
    this.schedulePublish("channel-sections");
  }

  assignSection(channelId: string, sectionId: string | null) {
    const assignments = { ...this.snapshot.assignments };
    if (sectionId) assignments[channelId] = sectionId;
    else delete assignments[channelId];
    this.commit({ assignments });
    this.schedulePublish("channel-sections");
  }

  setSort(group: NavigationSortGroup, mode: NavigationSortMode) {
    this.commit({ sort: { ...this.snapshot.sort, [group]: mode } });
    this.schedulePublish("channel-sort");
  }

  setArchivedOpen(open: boolean) {
    this.commit({ archivedOpen: open });
  }

  async enableNotifications(): Promise<boolean> {
    if (typeof Notification === "undefined") return false;
    const permission = await Notification.requestPermission();
    const enabled = permission === "granted";
    this.commit({ notifications: enabled });
    return enabled;
  }

  disableNotifications() {
    this.commit({ notifications: false });
  }
}

const controllers = new Map<string, NavigationController>();

function controllerFor(pubkey: string): NavigationController {
  const key = pubkey.toLowerCase();
  let controller = controllers.get(key);
  if (!controller) {
    controller = new NavigationController(key);
    controllers.set(key, controller);
  }
  return controller;
}

export function useWorkspaceNavigation(
  pubkey: string,
  channels: ChannelView[],
) {
  const controller = controllerFor(pubkey);
  controller.updateChannels(channels);
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    () => EMPTY,
  );
  useEffect(() => controller.start(), [controller]);
  return { snapshot, controller };
}
