"use client";

import { useRef, useState } from "react";
import {
  loadSigningCredential,
  makeDeletionEvent,
  makeReactionEvent,
} from "@/client/identity";
import { publishAction, returnToLogin } from "@/client/message-actions";
import { updatedReactions } from "@/client/reactions";
import type { ReactionView } from "@/server/types";

export type ReactionTarget = {
  messageId: string;
  channelId: string;
  expectedPubkey: string;
};

export function useReactions(
  target: ReactionTarget,
  incoming: ReactionView[],
  onChange?: (reactions: ReactionView[]) => void,
) {
  const key = `${target.expectedPubkey}:${target.channelId}:${target.messageId}`;
  const [accepted, setAccepted] = useState<{
    key: string;
    source: ReactionView[];
    reactions: ReactionView[];
  } | null>(null);
  const reactions =
    accepted?.key === key && accepted.source === incoming
      ? accepted.reactions
      : incoming;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const latest = useRef({ key, incoming, reactions, onChange });
  latest.current = { key, incoming, reactions, onChange };

  const toggle = async (emoji: string) => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError(null);
    try {
      const existing = reactions.find((reaction) => reaction.emoji === emoji);
      const credential = await loadSigningCredential(target.expectedPubkey);
      if (!credential) {
        await returnToLogin();
        throw new Error("Login required");
      }
      if (existing?.reactedByMe && !existing.ownEventId) {
        throw new Error("Reaction is still syncing. Refresh and try again.");
      }
      const removing = Boolean(existing?.reactedByMe);
      const event =
        removing && existing?.ownEventId
          ? makeDeletionEvent(credential, { targetId: existing.ownEventId })
          : makeReactionEvent(credential, target.messageId, emoji);
      await publishAction(event, target.channelId);
      if (latest.current.key !== key) return;
      const current = latest.current;
      const next = updatedReactions(
        current.reactions,
        emoji,
        removing ? null : event.id,
      );
      setAccepted({ key, source: current.incoming, reactions: next });
      current.onChange?.(next);
    } catch (caught) {
      if (latest.current.key === key) {
        setError(
          caught instanceof Error ? caught.message : "Reaction was not changed",
        );
      }
      throw caught;
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  return { reactions, pending, error, toggle };
}
