// Verifies intent-aware transcript auto-follow: immediate upward wheel/drag/scroll
// detach with zero fight, macOS overscroll bounce & reflow immunity, smooth
// vertical glide on line wraps, and guaranteed safety-net bottom-following.

import { expect, test } from "nsh/test";
import type { ScrollEvent, WheelEvent } from "nsh";
import { createTranscriptScrollController, type ScrollContainerTarget } from "../src/transcriptScroll";

function scrollEvent(y: number, contentHeight: number, viewportHeight = 600): ScrollEvent {
  return {
    offset: { x: 0, y },
    contentSize: { width: 800, height: contentHeight },
    size: { width: 800, height: viewportHeight },
    zoomScale: 1,
  };
}

function wheelEvent(dy: number, dx = 0, control = false): WheelEvent {
  return {
    position: { x: 100, y: 100 },
    pagePosition: { x: 100, y: 100 },
    delta: { x: dx, y: dy },
    deltaMode: "points",
    modifiers: { shift: false, control, alt: false, platform: false, altGraph: false },
  };
}

function createHarness() {
  let clockMs = 10_000;
  let nextFrameId = 1;
  let nextTimerId = 1;
  const frames = new Map<number, (ts: number) => void>();
  const timers = new Map<number, () => void>();
  const calls: Array<{ kind: "end" | "offset"; offset?: number; animated?: boolean }> = [];

  const target: ScrollContainerTarget = {
    scrollToEnd(opts) {
      calls.push({ kind: "end", animated: opts?.animated });
    },
    scrollToOffset(opts) {
      calls.push({ kind: "offset", offset: opts.offset, animated: opts.animated });
    },
  };

  let atBottomCount = 0;
  const ctrl = createTranscriptScrollController({
    now: () => clockMs,
    perfNow: () => clockMs,
    canSmoothGlide: () => true,
    onAtBottom: () => {
      atBottomCount += 1;
    },
    requestFrame: cb => {
      const id = nextFrameId++;
      frames.set(id, cb);
      return id;
    },
    cancelFrame: id => {
      frames.delete(id);
    },
    setTimeoutFn: cb => {
      const id = nextTimerId++;
      timers.set(id, cb);
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: id => {
      timers.delete(id as unknown as number);
    },
  });
  ctrl.attach(target);

  const flushFrame = (dt = 16.67) => {
    clockMs += dt;
    const pending = [...frames.entries()];
    frames.clear();
    for (const [, cb] of pending) cb(clockMs);
  };

  const flushTimers = () => {
    const pending = [...timers.entries()];
    timers.clear();
    for (const [, cb] of pending) cb();
  };

  return {
    ctrl,
    calls,
    get atBottomCount() {
      return atBottomCount;
    },
    advanceClock(ms: number) {
      clockMs += ms;
    },
    flushFrame,
    flushTimers,
    pendingFrameCount: () => frames.size,
  };
}

test("upward wheel immediately detaches auto-follow even inside the bottom band and stays detached", () => {
  const h = createHarness();
  // Currently sitting at the bottom of a scrollable 1200px transcript (max = 600).
  h.ctrl.handleScroll(scrollEvent(600, 1200, 600));
  expect(h.ctrl.following()).toBe(true);

  // User starts scrolling up with trackpad (-6px -> y = 594, still within 20px of bottom).
  h.ctrl.handleWheel(wheelEvent(-6));
  expect(h.ctrl.following()).toBe(false);

  // Immediate native onScroll at y=594 must NOT re-lock follow during grace window.
  h.ctrl.handleScroll(scrollEvent(594, 1200, 600));
  expect(h.ctrl.following()).toBe(false);

  // Streaming keeps arriving: controller must NOT issue scrollToEnd / scrollToOffset.
  h.calls.length = 0;
  h.ctrl.handleTailResize(24);
  h.ctrl.notifyContentChanged({ immediate: false });
  h.flushFrame();
  h.flushTimers();
  expect(h.calls.length).toBe(0);

  // Reversing direction downward back to bottom re-engages immediately.
  h.ctrl.handleWheel(wheelEvent(10));
  h.ctrl.handleScroll(scrollEvent(600, 1200, 600));
  expect(h.ctrl.following()).toBe(true);
});

test("macOS rubber-band overscroll bounce past max never falsely detaches auto-follow", () => {
  const h = createHarness();
  h.ctrl.handleScroll(scrollEvent(600, 1200, 600));
  expect(h.ctrl.following()).toBe(true);

  // Rubber-band overscroll pulls y past max (622 > 600), then springs back to 600.
  h.ctrl.handleScroll(scrollEvent(622, 1200, 600));
  h.ctrl.handleScroll(scrollEvent(600, 1200, 600));
  expect(h.ctrl.following()).toBe(true);
});

test("viewport growth and content shrinkage never falsely detach auto-follow", () => {
  const h = createHarness();
  h.ctrl.handleScroll(scrollEvent(600, 1200, 600));
  expect(h.ctrl.following()).toBe(true);

  // Composer collapses -> viewport grows 600 -> 680, native clamps y 600 -> 520.
  h.ctrl.handleScroll(scrollEvent(520, 1200, 680));
  expect(h.ctrl.following()).toBe(true);

  // Thinking block collapses -> content shrinks 1200 -> 1080, native clamps y 520 -> 400.
  h.ctrl.handleScroll(scrollEvent(400, 1080, 680));
  expect(h.ctrl.following()).toBe(true);
});

test("non-wheel upward scroll (keyboard / scrollbar jump / headless scroll) detaches even within 20px of bottom", () => {
  const h = createHarness();
  h.ctrl.handleScroll(scrollEvent(600, 1200, 600));
  expect(h.ctrl.following()).toBe(true);

  // Step up 10px to y=590 without an onWheel event.
  h.ctrl.handleScroll(scrollEvent(590, 1200, 600));
  expect(h.ctrl.following()).toBe(false);
});

test("drag gestures pause chasing and never fight the user", () => {
  const h = createHarness();
  h.ctrl.handleScroll(scrollEvent(600, 1200, 600));

  h.ctrl.handleScrollDragStart({ offset: { x: 0, y: 600 } });
  h.calls.length = 0;
  h.ctrl.handleTailResize(24);
  h.ctrl.notifyContentChanged({ immediate: true });
  h.flushFrame();
  expect(h.calls.length).toBe(0);

  // User drags upward to read history and releases.
  h.ctrl.handleScroll(scrollEvent(520, 1224, 600));
  h.ctrl.handleScrollDragEnd({ offset: { x: 0, y: 520 } });
  expect(h.ctrl.following()).toBe(false);
});

test("streaming line-wrap growth glides smoothly over multiple frames and cancels immediately on upward wheel", () => {
  const h = createHarness();
  h.ctrl.handleScroll(scrollEvent(600, 1200, 600));
  h.calls.length = 0;

  // One wrapped line adds +24px.
  h.ctrl.handleTailResize(24);
  h.flushFrame(16.67);
  expect(h.calls.length).toBe(1);
  expect(h.calls[0]!.kind).toBe("offset");
  // Glides smoothly instead of jumping all +24px in one frame.
  expect(h.calls[0]!.offset!).toBeGreaterThan(600);
  expect(h.calls[0]!.offset!).toBeLessThan(620);

  // Feed native onScroll feedback for that frame, then glide to completion.
  let guard = 0;
  while (h.pendingFrameCount() > 0 && guard < 20) {
    const last = h.calls[h.calls.length - 1]!;
    if (last.kind === "offset" && last.offset !== undefined) {
      h.ctrl.handleScroll(scrollEvent(last.offset, 1224, 600));
    }
    h.flushFrame(16.67);
    guard += 1;
  }
  expect(h.calls[h.calls.length - 1]!.kind).toBe("end");
  expect(h.ctrl.following()).toBe(true);

  // Now start another glide and interrupt it mid-flight with upward wheel.
  h.ctrl.handleScroll(scrollEvent(624, 1224, 600));
  h.calls.length = 0;
  h.ctrl.handleTailResize(24);
  h.flushFrame(16.67);
  expect(h.pendingFrameCount()).toBe(1);

  h.ctrl.handleWheel(wheelEvent(-8));
  expect(h.ctrl.following()).toBe(false);
  expect(h.pendingFrameCount()).toBe(0);
});

test("safety-net catch-up fires after streaming content change when no tail resize occurred", () => {
  const h = createHarness();
  h.ctrl.handleScroll(scrollEvent(600, 1200, 600));
  h.calls.length = 0;

  h.ctrl.notifyContentChanged({ immediate: false });
  // No synchronous snap on same-line tick.
  expect(h.calls.length).toBe(0);

  // Once the safety-net delay fires, schedules a frame snap so follow never drops.
  h.flushTimers();
  h.flushFrame();
  expect(h.calls.length).toBe(1);
  expect(h.calls[0]!.kind).toBe("end");
});

test("detachForNavigation suppresses bottom re-lock until expired and jumpToEnd re-engages", () => {
  const h = createHarness();
  h.ctrl.handleScroll(scrollEvent(600, 1200, 600));

  h.ctrl.detachForNavigation(500);
  expect(h.ctrl.following()).toBe(false);

  // Initial animation frames near bottom must not re-lock follow.
  h.ctrl.handleScroll(scrollEvent(598, 1200, 600));
  expect(h.ctrl.following()).toBe(false);

  // Explicit jumpToEnd clears suppression and snaps to bottom.
  h.calls.length = 0;
  h.ctrl.jumpToEnd({ animated: false });
  expect(h.ctrl.following()).toBe(true);
  expect(h.calls.some(call => call.kind === "end")).toBe(true);
});
