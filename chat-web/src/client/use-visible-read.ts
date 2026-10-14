"use client";

import { useEffect, useRef } from "react";

/** Record full messages only after they are visible in an active tab. */
export function useVisibleRead(
  id: string,
  enabled: boolean,
  onRead?: (visibleSince: number) => void,
) {
  const element = useRef<HTMLElement>(null);
  const callback = useRef(onRead);
  callback.current = onRead;
  const hasCallback = Boolean(onRead);
  useEffect(() => {
    const node = element.current;
    if (
      !id ||
      !enabled ||
      !hasCallback ||
      !node ||
      !callback.current ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    let visible = false;
    let consumed = false;
    let visibleSince: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const canRead = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus())
        return false;
      const bounds = node.getBoundingClientRect();
      if (
        Math.min(innerHeight, bounds.bottom) - Math.max(0, bounds.top) <
        Math.min(40, bounds.height)
      )
        return false;
      const x =
        (Math.max(0, bounds.left) + Math.min(innerWidth, bounds.right)) / 2;
      const y =
        (Math.max(0, bounds.top) + Math.min(innerHeight, bounds.bottom)) / 2;
      const top = document.elementFromPoint(x, y);
      return !!top && node.contains(top);
    };
    const update = () => {
      clearTimeout(timer);
      if (
        !visible ||
        document.visibilityState !== "visible" ||
        !document.hasFocus()
      ) {
        consumed = false;
        visibleSince = undefined;
        return;
      }
      visibleSince ??= Date.now();
      // Opening a context menu pauses observation without starting a new visit.
      // Otherwise closing Mark unread would immediately mark the row read again.
      if (consumed || !canRead()) return;
      const started = visibleSince;
      timer = setTimeout(() => {
        if (!canRead()) return;
        consumed = true;
        callback.current?.(started);
      }, 500);
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting;
        update();
      },
      { threshold: [0, 0.1, 0.5, 1] },
    );
    observer.observe(node);
    document.addEventListener("visibilitychange", update);
    document.addEventListener("focusin", update);
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    window.addEventListener("scroll", update, true);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
      document.removeEventListener("focusin", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [id, enabled, hasCallback]);
  return element;
}
