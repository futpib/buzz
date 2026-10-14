import type { ReactionView } from "@/server/types";

export function updatedReactions(
  reactions: ReactionView[],
  emoji: string,
  ownEventId: string | null,
): ReactionView[] {
  const current = reactions.find((reaction) => reaction.emoji === emoji);
  if (ownEventId) {
    if (current) {
      return reactions.map((reaction) =>
        reaction.emoji === emoji
          ? {
              ...reaction,
              count: reaction.count + (reaction.reactedByMe ? 0 : 1),
              reactedByMe: true,
              ownEventId,
            }
          : reaction,
      );
    }
    return [...reactions, { emoji, count: 1, reactedByMe: true, ownEventId }];
  }
  if (!current?.reactedByMe) return reactions;
  if (current.count <= 1) {
    return reactions.filter((reaction) => reaction.emoji !== emoji);
  }
  return reactions.map((reaction) =>
    reaction.emoji === emoji
      ? {
          emoji,
          count: reaction.count - 1,
          reactedByMe: false,
        }
      : reaction,
  );
}
