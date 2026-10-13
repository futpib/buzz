"use client";

import { type RefObject, useLayoutEffect } from "react";

/** Grow with wrapped text, leaving the height limit and scrolling to CSS. */
export function useAutosizeTextarea(
  textarea: RefObject<HTMLTextAreaElement | null>,
  value: string,
) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: Remeasure after React commits each controlled value, including programmatic changes.
  useLayoutEffect(() => {
    const input = textarea.current;
    if (!input) return;
    const resize = () => {
      const scrollTop = input.scrollTop;
      input.style.height = "0px";
      input.style.height = `${input.scrollHeight}px`;
      input.scrollTop = scrollTop;
    };
    // Includes programmatic changes such as mention insertion and send/reset.
    resize();
    let width = input.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      const nextWidth = input.getBoundingClientRect().width;
      if (nextWidth === width) return;
      width = nextWidth;
      resize();
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [textarea, value]);
}
