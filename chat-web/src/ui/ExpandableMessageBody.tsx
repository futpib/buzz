"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useVisibleRead } from "@/client/use-visible-read";
import type { ChannelView } from "@/server/types";
import { MessageBody } from "@/ui/MessageBody";

/** Four-line previews use the row width; full content is available on demand. */
export function ExpandableMessageBody({
  channels,
  content,
  onRead,
  readReady = true,
  readId,
}: {
  channels: ChannelView[];
  content: string;
  onRead?: (visibleSince: number) => void;
  readReady?: boolean;
  readId?: string;
}) {
  const id = useId();
  const container = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const readElement = useVisibleRead(
    readId ?? content,
    expanded && readReady,
    onRead,
  );

  useEffect(() => {
    const element = container.current;
    const inner = body.current;
    if (!element || !inner) return;
    const measure = () => {
      if (!expanded)
        setOverflowing(inner.scrollHeight > element.clientHeight + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(inner);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [expanded]);

  return (
    <section className="expandable-message" ref={readElement}>
      <div
        className={`message-surface-body${expanded ? " message-surface-body-expanded" : ""}`}
        id={id}
        onFocusCapture={(event) => {
          const element = event.currentTarget;
          const target = event.target.getBoundingClientRect();
          const visible = element.getBoundingClientRect();
          // Reveal clipped controls reached by keyboard, but leave a preview
          // compact when a visible link or control receives focus.
          if (element.scrollTop > 0 || target.bottom > visible.bottom + 1) {
            setExpanded(true);
            element.scrollTop = 0;
          }
        }}
        ref={container}
      >
        <div ref={body}>
          <MessageBody channels={channels} content={content} />
        </div>
      </div>
      {overflowing || expanded ? (
        <button
          aria-controls={id}
          aria-expanded={expanded}
          className="message-expand-button"
          onClick={() => setExpanded(!expanded)}
          type="button"
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      ) : null}
    </section>
  );
}
