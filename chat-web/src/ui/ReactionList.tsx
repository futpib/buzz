"use client";

import { type ReactionTarget, useReactions } from "@/client/use-reactions";
import type { ReactionView } from "@/server/types";

export function ReactionList({
  controller,
}: {
  controller: ReturnType<typeof useReactions>;
}) {
  const { reactions, pending, error, toggle } = controller;
  return (
    <>
      {reactions.length ? (
        <ul
          className="reaction-list"
          aria-label="Reactions"
          aria-busy={pending}
        >
          {reactions.map((reaction) => (
            <li key={reaction.emoji}>
              <button
                type="button"
                className={
                  reaction.reactedByMe ? "reaction reaction-own" : "reaction"
                }
                aria-label={`${reaction.emoji}: ${reaction.count} ${reaction.count === 1 ? "reaction" : "reactions"}`}
                aria-pressed={reaction.reactedByMe}
                title={
                  reaction.reactedByMe
                    ? "Remove your reaction"
                    : "Add your reaction"
                }
                disabled={pending}
                onClick={() =>
                  void toggle(reaction.emoji).catch(() => undefined)
                }
              >
                {reaction.emoji} {reaction.count}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p className="reaction-error" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

export function MessageReactions({
  target,
  reactions,
}: {
  target: ReactionTarget;
  reactions: ReactionView[];
}) {
  const controller = useReactions(target, reactions);
  return <ReactionList controller={controller} />;
}
