import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { useVisibleRead } from "./use-visible-read";

test("full-message observation handles live mounts, scrolling, focus, overlays, and cleanup", async (t) => {
  const dom = new JSDOM("<div id='app'></div><div id='overlay'></div>", {
    pretendToBeVisual: true,
  });
  let emit = (_visible: boolean) => {};
  let disconnects = 0;
  let focused = true;
  let covered = false;
  const reads: string[] = [];
  const replacements = {
    window: dom.window,
    document: dom.window.document,
    innerWidth: 1000,
    innerHeight: 800,
    IntersectionObserver: class {
      constructor(callback: (entries: unknown[]) => void) {
        emit = (visible) =>
          callback([
            {
              isIntersecting: visible,
              intersectionRect: { height: visible ? 100 : 0 },
              boundingClientRect: { height: 100 },
            },
          ]);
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
  dom.window.HTMLElement.prototype.getBoundingClientRect = () =>
    ({
      top: 0,
      bottom: 100,
      left: 0,
      right: 100,
      height: 100,
      width: 100,
    }) as DOMRect;
  document.hasFocus = () => focused;
  document.elementFromPoint = () =>
    document.querySelector(covered ? "#overlay" : "article");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  function Harness({ id, enabled }: { id: string; enabled: boolean }) {
    const ref = useVisibleRead(id, enabled, () => reads.push(id));
    return createElement("article", { ref }, id);
  }
  const root = createRoot(document.getElementById("app") as HTMLElement);
  const render = (id: string, enabled = true) =>
    flushSync(() => root.render(createElement(Harness, { id, enabled })));
  try {
    render("initial");
    emit(false);
    t.mock.timers.tick(600);
    assert.deepEqual(reads, []);
    emit(true);
    t.mock.timers.tick(499);
    assert.deepEqual(reads, []);
    t.mock.timers.tick(1);
    assert.deepEqual(reads, ["initial"]);
    emit(true);
    t.mock.timers.tick(600);
    assert.equal(reads.length, 1);
    render("live-arrival");
    emit(true);
    focused = false;
    window.dispatchEvent(new dom.window.Event("blur"));
    t.mock.timers.tick(600);
    assert.equal(reads.length, 1);
    focused = true;
    window.dispatchEvent(new dom.window.Event("focus"));
    t.mock.timers.tick(500);
    assert.deepEqual(reads, ["initial", "live-arrival"]);
    render("history");
    covered = true;
    emit(true);
    t.mock.timers.tick(600);
    assert.equal(reads.length, 2);
    covered = false;
    document.dispatchEvent(new dom.window.Event("focusin"));
    t.mock.timers.tick(500);
    assert.equal(reads.at(-1), "history");
    covered = true;
    document.dispatchEvent(new dom.window.Event("focusin"));
    covered = false;
    document.dispatchEvent(new dom.window.Event("focusin"));
    t.mock.timers.tick(600);
    assert.equal(
      reads.length,
      3,
      "closing the unread menu cannot re-read the row",
    );
    render("preview", false);
    emit(true);
    t.mock.timers.tick(600);
    assert.equal(reads.length, 3);
    render("preview", true);
    emit(true);
    t.mock.timers.tick(500);
    assert.equal(reads.at(-1), "preview");
    render("cancelled");
    emit(true);
    flushSync(() => root.unmount());
    t.mock.timers.tick(600);
    assert.equal(reads.length, 4);
    assert.ok(disconnects >= 5);
  } finally {
    t.mock.timers.reset();
    await setImmediate();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  }
});
