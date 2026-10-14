import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { createElement, useRef } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { useAutosizeTextarea } from "./use-autosize-textarea";

test("textarea measures changed drafts and widths, preserves scroll, and disconnects", async () => {
  const dom = new JSDOM("<div id='app'></div>");
  let resized = () => {};
  let disconnects = 0;
  const replacements = {
    window: dom.window,
    document: dom.window.document,
    ResizeObserver: class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe() {}
      disconnect() {
        disconnects++;
      }
    },
  };
  const previous = new Map(
    Object.keys(replacements).map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  for (const [key, value] of Object.entries(replacements))
    Object.defineProperty(globalThis, key, { configurable: true, value });
  let measuredHeight = 28;
  let width = 500;
  let measurements = 0;
  Object.defineProperty(
    dom.window.HTMLTextAreaElement.prototype,
    "scrollHeight",
    {
      get() {
        assert.equal(this.style.height, "0px", "shrink before measuring");
        measurements++;
        return measuredHeight;
      },
    },
  );
  dom.window.HTMLTextAreaElement.prototype.getBoundingClientRect = () =>
    ({ width }) as DOMRect;
  function Harness({ value }: { value: string }) {
    const textarea = useRef<HTMLTextAreaElement>(null);
    useAutosizeTextarea(textarea, value);
    return createElement("textarea", { ref: textarea, value, readOnly: true });
  }
  const root = createRoot(document.getElementById("app") as HTMLElement);
  try {
    const render = (value: string) =>
      flushSync(() => root.render(createElement(Harness, { value })));
    render("");
    const input = document.querySelector("textarea") as HTMLTextAreaElement;
    assert.equal(input.style.height, "28px");
    measuredHeight = 120;
    render("First line\nSecond line\nThird line");
    assert.equal(input.style.height, "120px");
    input.scrollTop = 40;
    const count = measurements;
    resized();
    assert.equal(measurements, count, "height-only changes cannot loop");
    width = 200;
    measuredHeight = 400;
    resized();
    assert.equal(input.style.height, "400px");
    assert.equal(input.scrollTop, 40);
    measuredHeight = 28;
    render("");
    assert.equal(input.style.height, "28px", "send/reset shrinks the draft");
    const beforeUnmount = disconnects;
    flushSync(() => root.unmount());
    assert.equal(disconnects, beforeUnmount + 1);
  } finally {
    // Drain React's queued tasks before removing the DOM globals. A timed
    // delay can expire before those tasks run when a build is using the CPU.
    await setImmediate();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  }
});
