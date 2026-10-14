import type { ReadableUpdateView } from "@/server/types";

export type ReadOverride = {
  unread: boolean;
  changedAt: number;
  channelId: string | null;
};
export type ReadState = {
  readContexts: Record<string, number>;
  readOverrides?: Record<string, ReadOverride>;
};

export function mergeReadContexts(...sources: Record<string, number>[]) {
  const merged: Record<string, number> = {};
  for (const source of sources)
    for (const [key, value] of Object.entries(source)) {
      merged[key] = Math.max(merged[key] ?? 0, value);
    }
  return merged;
}

export function mergeReadOverrides(
  ...sources: Array<Record<string, ReadOverride> | undefined>
) {
  const merged: Record<string, ReadOverride> = {};
  for (const source of sources)
    for (const [key, value] of Object.entries(source ?? {})) {
      const previous = merged[key];
      if (
        !previous ||
        value.changedAt > previous.changedAt ||
        (value.changedAt === previous.changedAt && !value.unread)
      )
        merged[key] = value;
    }
  return merged;
}

export function updateReadAt(
  state: ReadState,
  update: ReadableUpdateView,
): number {
  return Math.max(
    update.channelId ? (state.readContexts[update.channelId] ?? 0) : 0,
    state.readContexts[`msg:${update.id}`] ?? 0,
    update.threadId
      ? (state.readContexts[`thread:${update.threadId}`] ?? 0)
      : 0,
    update.rootId ? (state.readContexts[`thread:${update.rootId}`] ?? 0) : 0,
  );
}

export function updateIsUnread(
  state: ReadState,
  update: ReadableUpdateView,
): boolean {
  if (update.isOwn) return false;
  return (
    state.readOverrides?.[update.id]?.unread === true ||
    update.createdAt > updateReadAt(state, update)
  );
}
