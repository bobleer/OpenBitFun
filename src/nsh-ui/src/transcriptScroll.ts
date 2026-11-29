// Intent-aware transcript scroll controller shared by primary, secondary,
// BTW, and cloud-superagent conversation threads.
//
// Why this replaces native `autoscrollToBottomThreshold` + raw `scrollToEnd`:
// 1. Single owner of bottom-following: native `autoscrollToBottomThreshold`
//    fights manual upward scrolling whenever the user starts scrolling up
//    within the threshold zone. Keep `maintainVisibleContentPosition={{}}`
//    for prepend anchoring only, and let this controller own tail following.
// 2. Immediate upward-intent detection: observes `onWheel`, `onScrollDragStart`,
//    and `onScroll` (including inside the bottom zone) so the first upward wheel
//    notch, trackpad flick, scrollbar drag, or PageUp immediately cancels any
//    pending auto-follow chase without jitter or resistance.
// 3. Overscroll & reflow immunity: clamps `offset.y` to `[0, rawMax]` so macOS
//    rubber-band overscroll bounce (`y > max` springing back to `max`) and
//    layout/content shrinkage never trigger a false detach.
// 4. Smooth streaming vertical glide: when live content grows by small line-wrap
//    increments (`handleTailResize`), eases scroll offset with a critically-damped
//    exponential curve per animation frame (`tau = 48ms`) instead of teleporting
//    the viewport 24–48px in a single frame, with a safety-net catch-up so
//    bottom-following never drops mid-stream.

import { reduceMotion, signal, type Point, type ScrollEvent, type Signal, type WheelEvent } from "nsh";
import { isHeadlessMotionSync } from "./ui/motion";

export interface ScrollContainerTarget {
  scrollToEnd(options?: { animated?: boolean }): void;
  scrollToOffset?(options: { offset: number; animated?: boolean }): void;
  scrollTo?(options: { x?: number; y?: number; animated?: boolean }): void;
}

export interface TranscriptScrollControllerOptions {
  /** Distance from the end (in points) within which downward scrolling re-engages follow. */
  reengageThreshold?: number;
  /** Called whenever scroll settles at or re-engages the latest tail. */
  onAtBottom?: () => void;
  /** Clock provider (injectable for deterministic tests). */
  now?: () => number;
  /** High-resolution clock for glide frame deltas (injectable for tests). */
  perfNow?: () => number;
  /** Override smooth-glide capability check (defaults to non-headless + non-reduced-motion + rAF). */
  canSmoothGlide?: () => boolean;
  /** Injectable animation-frame scheduler for unit tests. */
  requestFrame?: (cb: (ts: number) => void) => number;
  cancelFrame?: (id: number) => void;
  /** Injectable timer scheduler for the safety-net catch-up. */
  setTimeoutFn?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void;
}

export interface TranscriptScrollController {
  /** Whether the viewport is locked to follow new streaming output. */
  readonly following: Signal<boolean>;
  /** Whether the list is scrolled past the top (`clampedY > 4`). */
  readonly scrolled: Signal<boolean>;
  /** Current distance from the bottom of content in points. */
  readonly distanceFromEnd: Signal<number>;
  /** Epoch timestamp (ms) until which navigation-driven re-engagement is suppressed. */
  suppressAutoFollowUntil(): number;
  /** Attaches or detaches the underlying `<List>` / `<Scroll>` ref. */
  attach(ref: ScrollContainerTarget | undefined): void;
  /** Resets all geometry and re-engages follow (e.g. session switch). */
  reset(): void;
  /** Cancels all pending frames/timers and releases the attached ref. */
  dispose(): void;
  /** Observes wheel/trackpad scroll events without blocking native scrolling. */
  handleWheel(event: WheelEvent): void;
  /** Observes the start of a touch or scrollbar drag. */
  handleScrollDragStart(event: { offset: Point }): void;
  /** Observes the end of a touch or scrollbar drag. */
  handleScrollDragEnd(event: { offset: Point }): void;
  /** Observes momentum start after a fling. */
  handleMomentumStart(event: { offset: Point }): void;
  /** Observes momentum end after a fling settles. */
  handleMomentumEnd(event: { offset: Point }): void;
  /** Observes native scroll offset & content size updates. */
  handleScroll(event: ScrollEvent): void;
  /**
   * Notifies the controller that a live tail block grew by `deltaHeight` points.
   * Smoothly glides the viewport down when following is active.
   */
  handleTailResize(deltaHeight: number): void;
  /**
   * Notifies the controller that transcript content changed.
   * Pass `{ immediate: true }` for structural changes (new turn, send, load, settle);
   * omit or pass `{ immediate: false }` for per-frame streaming text ticks.
   */
  notifyContentChanged(options?: { immediate?: boolean }): void;
  /** Explicitly re-engages follow and scrolls to the latest end (e.g. Latest pill / Send). */
  jumpToEnd(options?: { animated?: boolean }): void;
  /**
   * Detaches auto-follow for an intentional programmatic jump (TurnJumpRail,
   * search match reveal, load earlier turns) so initial frames near the bottom
   * cannot accidentally re-lock follow.
   */
  detachForNavigation(suppressMs?: number): void;
}

/** Default bottom re-engage band in points when scrolling downward. */
const DEFAULT_REENGAGE_THRESHOLD = 20;
/** Minimum upward delta (points) in `onScroll` that immediately detaches follow. */
const UPWARD_STEP_EPSILON = 2;
/** Minimum drop below adjusted high-water mark that detaches follow. */
const HIGH_WATER_DETACH_EPSILON = 4;
/** Grace period (ms) after upward wheel/scroll before bottom zone can re-engage. */
const WHEEL_DETACH_GRACE_MS = 340;
/** Exponential glide time constant (ms) for smooth streaming line-wrap tracking. */
const GLIDE_TAU_MS = 48;
/** Snap cleanly to exact bottom once remaining glide distance is within this many points. */
const GLIDE_SNAP_EPSILON = 1.25;
/** Single-event delta above this snaps directly rather than gliding slowly across a large jump. */
const GLIDE_MAX_DELTA = 260;
/** Fallback safety-net delay (ms) after a streaming tick if no `handleTailResize` fired. */
const FALLBACK_SNAP_DELAY_MS = 85;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function scrollTargetToY(target: ScrollContainerTarget, y: number): void {
  if (typeof target.scrollToOffset === "function") {
    target.scrollToOffset({ offset: y, animated: false });
  } else if (typeof target.scrollTo === "function") {
    target.scrollTo({ y, animated: false });
  } else {
    target.scrollToEnd({ animated: false });
  }
}

export function createTranscriptScrollController(
  options: TranscriptScrollControllerOptions = {},
): TranscriptScrollController {
  const reengageThreshold = options.reengageThreshold ?? DEFAULT_REENGAGE_THRESHOLD;
  const now = options.now ?? (() => Date.now());
  const perfNow = options.perfNow ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
  const requestFrame =
    options.requestFrame ??
    ((cb: (ts: number) => void) =>
      typeof requestAnimationFrame === "function" ? requestAnimationFrame(cb) : -1);
  const cancelFrame =
    options.cancelFrame ??
    ((id: number) => {
      if (id >= 0 && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(id);
      }
    });
  const setTimeoutFn = options.setTimeoutFn ?? ((cb: () => void, ms: number) => setTimeout(cb, ms));
  const clearTimeoutFn = options.clearTimeoutFn ?? ((id: ReturnType<typeof setTimeout>) => clearTimeout(id));
  const canSmoothGlide =
    options.canSmoothGlide ??
    (() =>
      typeof requestAnimationFrame === "function" &&
      !isHeadlessMotionSync() &&
      !reduceMotion());

  const following = signal(true);
  const scrolled = signal(false);
  const distanceFromEnd = signal(0);

  let target: ScrollContainerTarget | undefined;
  let hasObservedScroll = false;
  let lastClampedY = 0;
  let lastRawMax = 0;
  let lastContentHeight = 0;
  let lastViewportHeight = 0;
  let highWaterY = 0;

  let userDragging = false;
  let dragStartY = 0;
  let wheelDetachUntil = 0;
  let navSuppressUntil = 0;

  let glideRafId: number | null = null;
  let glideLastFrameMs = 0;
  let glideCurrentY = 0;
  let glideTargetY = 0;
  let glideEstimatedContentHeight = 0;
  let glidePending = false;
  let glideStallFrames = 0;
  let glideLastReportedY = 0;

  let snapRafId: number | null = null;
  let fallbackSnapTimer: ReturnType<typeof setTimeout> | null = null;

  const clearFallbackSnapTimer = () => {
    if (fallbackSnapTimer !== null) {
      clearTimeoutFn(fallbackSnapTimer);
      fallbackSnapTimer = null;
    }
  };

  const cancelGlide = () => {
    if (glideRafId !== null) {
      cancelFrame(glideRafId);
      glideRafId = null;
    }
    glidePending = false;
    glideLastFrameMs = 0;
    glideStallFrames = 0;
  };

  const cancelSnap = () => {
    if (snapRafId !== null) {
      cancelFrame(snapRafId);
      snapRafId = null;
    }
  };

  const cancelChase = () => {
    cancelGlide();
    cancelSnap();
    clearFallbackSnapTimer();
  };

  const detachWithWheelGrace = (graceMs = WHEEL_DETACH_GRACE_MS) => {
    cancelChase();
    if (following()) {
      following.set(false);
    }
    wheelDetachUntil = Math.max(wheelDetachUntil, now() + graceMs);
  };

  const scheduleSnap = () => {
    if (!following() || userDragging || !target) return;
    cancelGlide();
    clearFallbackSnapTimer();
    if (isHeadlessMotionSync() || typeof requestAnimationFrame !== "function") {
      target.scrollToEnd({ animated: false });
      options.onAtBottom?.();
      return;
    }
    if (snapRafId !== null) return;
    const id = requestFrame(() => {
      snapRafId = null;
      if (!following() || userDragging || !target) return;
      target.scrollToEnd({ animated: false });
      options.onAtBottom?.();
    });
    if (id < 0) {
      target.scrollToEnd({ animated: false });
      options.onAtBottom?.();
    } else {
      snapRafId = id;
    }
  };

  const stepGlide = (frameTimestamp: number) => {
    glideRafId = null;
    if (!glidePending || !following() || userDragging || !target) {
      glidePending = false;
      return;
    }

    const currentMs = Number.isFinite(frameTimestamp) && frameTimestamp > 0 ? frameTimestamp : perfNow();
    const dt = glideLastFrameMs > 0 ? clamp(currentMs - glideLastFrameMs, 4, 32) : 16.67;
    glideLastFrameMs = currentMs;

    const remaining = glideTargetY - glideCurrentY;
    if (remaining <= GLIDE_SNAP_EPSILON) {
      glidePending = false;
      target.scrollToEnd({ animated: false });
      options.onAtBottom?.();
      return;
    }

    if (Math.abs(lastClampedY - glideLastReportedY) < 0.25) {
      glideStallFrames += 1;
    } else {
      glideStallFrames = 0;
      glideLastReportedY = lastClampedY;
    }

    if (glideStallFrames >= 3) {
      glidePending = false;
      target.scrollToEnd({ animated: false });
      options.onAtBottom?.();
      return;
    }

    const alpha = 1 - Math.exp(-dt / GLIDE_TAU_MS);
    const step = Math.max(0.75, remaining * alpha);
    glideCurrentY = Math.min(glideTargetY, glideCurrentY + step);
    scrollTargetToY(target, glideCurrentY);

    const nextId = requestFrame(stepGlide);
    if (nextId < 0) {
      glidePending = false;
      target.scrollToEnd({ animated: false });
      options.onAtBottom?.();
    } else {
      glideRafId = nextId;
    }
  };

  const startGlideIfNeeded = () => {
    if (!glidePending || glideRafId !== null) return;
    const id = requestFrame(stepGlide);
    if (id < 0) {
      glidePending = false;
      target?.scrollToEnd({ animated: false });
      options.onAtBottom?.();
    } else {
      glideRafId = id;
    }
  };

  const reset = () => {
    cancelChase();
    hasObservedScroll = false;
    lastClampedY = 0;
    lastRawMax = 0;
    lastContentHeight = 0;
    lastViewportHeight = 0;
    highWaterY = 0;
    userDragging = false;
    dragStartY = 0;
    wheelDetachUntil = 0;
    navSuppressUntil = 0;
    glideCurrentY = 0;
    glideTargetY = 0;
    glideEstimatedContentHeight = 0;
    scrolled.set(false);
    distanceFromEnd.set(0);
    following.set(true);
  };

  const handleWheel = (event: WheelEvent) => {
    // Ignore pinch-to-zoom gestures (Ctrl + wheel on Windows/web).
    if (event.modifiers?.control) return;
    const dy = event.delta.y;
    const dx = event.delta.x;
    if (Math.abs(dy) < 0.5) return;
    if (Math.abs(dx) > Math.abs(dy) * 1.5 && Math.abs(dy) < 2) return;

    if (dy < -0.5) {
      // Only detach when the list actually has scrollable extent or scroll offset.
      if (lastRawMax > 4 || lastClampedY > 4) {
        detachWithWheelGrace();
      }
      return;
    }

    // Downward wheel cancels any upward-wheel grace period immediately so
    // reversing direction back toward the tail feels instant.
    wheelDetachUntil = 0;
    if (
      !following() &&
      !userDragging &&
      now() >= navSuppressUntil &&
      hasObservedScroll &&
      lastRawMax - lastClampedY <= reengageThreshold
    ) {
      following.set(true);
      highWaterY = lastClampedY;
      options.onAtBottom?.();
    }
  };

  const handleScrollDragStart = (event: { offset: Point }) => {
    userDragging = true;
    dragStartY = hasObservedScroll ? clamp(event.offset.y, 0, Math.max(lastRawMax, event.offset.y)) : Math.max(0, event.offset.y);
    cancelChase();
  };

  const handleScrollDragEnd = (event: { offset: Point }) => {
    userDragging = false;
    const endY = hasObservedScroll ? clamp(event.offset.y, 0, Math.max(lastRawMax, event.offset.y)) : Math.max(0, event.offset.y);
    if (following()) {
      if (endY < dragStartY - 3) {
        detachWithWheelGrace();
      } else if (hasObservedScroll && lastRawMax - endY > 2) {
        scheduleSnap();
      }
    } else if (
      now() >= navSuppressUntil &&
      hasObservedScroll &&
      lastRawMax - endY <= reengageThreshold &&
      (endY > dragStartY + 2 || lastRawMax - endY <= 4)
    ) {
      following.set(true);
      highWaterY = endY;
      options.onAtBottom?.();
    }
  };

  const handleMomentumStart = () => {
    // Keep any active programmatic chase paused while fling momentum carries the viewport.
    if (!following()) {
      cancelChase();
    }
  };

  const handleMomentumEnd = () => {
    const suppressUntil = Math.max(wheelDetachUntil, navSuppressUntil);
    if (
      !following() &&
      !userDragging &&
      now() >= suppressUntil &&
      hasObservedScroll &&
      lastRawMax - lastClampedY <= 4
    ) {
      following.set(true);
      highWaterY = lastClampedY;
      options.onAtBottom?.();
    }
  };

  const handleScroll = (event: ScrollEvent) => {
    const contentHeight = Math.max(0, event.contentSize.height);
    const viewportHeight = Math.max(0, event.size.height);
    const rawMax = Math.max(0, contentHeight - viewportHeight);
    const clampedY = clamp(event.offset.y, 0, rawMax);
    const distFromEnd = Math.max(0, rawMax - clampedY);

    const prevObserved = hasObservedScroll;
    const prevClampedY = lastClampedY;
    const prevRawMax = lastRawMax;
    const maxShrink = prevObserved ? Math.max(0, prevRawMax - rawMax) : 0;

    hasObservedScroll = true;
    lastClampedY = clampedY;
    lastRawMax = rawMax;
    lastContentHeight = contentHeight;
    lastViewportHeight = viewportHeight;

    scrolled.set(clampedY > 4);
    distanceFromEnd.set(distFromEnd);

    if (maxShrink > 0) {
      highWaterY = Math.max(0, highWaterY - maxShrink);
      glideEstimatedContentHeight = contentHeight;
      if (glidePending) {
        glideTargetY = Math.min(glideTargetY, rawMax);
      }
    } else {
      glideEstimatedContentHeight = Math.max(glideEstimatedContentHeight, contentHeight);
      if (glidePending) {
        glideTargetY = Math.max(glideTargetY, rawMax);
      }
    }
    if (highWaterY > rawMax) {
      highWaterY = rawMax;
    }

    const adjustedPrevY = Math.max(0, prevClampedY - maxShrink);
    const steppedUp = prevObserved && clampedY < adjustedPrevY - UPWARD_STEP_EPSILON;
    const droppedBelowHighWater = prevObserved && clampedY < highWaterY - HIGH_WATER_DETACH_EPSILON;
    const draggedUp = userDragging && clampedY < dragStartY - UPWARD_STEP_EPSILON;
    const movedUp = steppedUp || droppedBelowHighWater || draggedUp;

    if (following() && movedUp) {
      // Detach immediately even if the user is still inside the bottom band.
      detachWithWheelGrace();
      return;
    }

    if (following()) {
      if (clampedY > highWaterY) {
        highWaterY = clampedY;
      }
      if (glidePending) {
        if (clampedY > glideCurrentY) {
          glideCurrentY = clampedY;
        }
        if (rawMax - clampedY <= 0.25 && glideTargetY <= rawMax + 0.25) {
          cancelGlide();
        }
      }
      if (distFromEnd <= reengageThreshold) {
        options.onAtBottom?.();
      }
      return;
    }

    // Currently detached: re-engage only when reaching the bottom without upward intent.
    const suppressUntil = Math.max(wheelDetachUntil, navSuppressUntil);
    const movedDown = !prevObserved || clampedY > prevClampedY + 0.5;
    const atExactEnd = distFromEnd <= 4;
    if (
      distFromEnd <= reengageThreshold &&
      !userDragging &&
      !movedUp &&
      now() >= suppressUntil &&
      (movedDown || atExactEnd)
    ) {
      following.set(true);
      highWaterY = clampedY;
      options.onAtBottom?.();
    }
  };

  const handleTailResize = (deltaHeight: number) => {
    if (!following() || userDragging || !target) return;
    if (!Number.isFinite(deltaHeight) || deltaHeight <= 0.5) return;

    clearFallbackSnapTimer();

    if (!hasObservedScroll) {
      scheduleSnap();
      return;
    }

    const baseContentHeight = Math.max(lastContentHeight, glideEstimatedContentHeight);
    const nextContentHeight = baseContentHeight + deltaHeight;
    glideEstimatedContentHeight = nextContentHeight;

    if (lastViewportHeight > 0 && nextContentHeight <= lastViewportHeight - 1) {
      return;
    }

    const projectedMax = Math.max(0, nextContentHeight - lastViewportHeight);
    const remainingFromCurrent = projectedMax - (glidePending ? glideCurrentY : lastClampedY);
    if (remainingFromCurrent <= 0.5) {
      return;
    }

    if (!canSmoothGlide() || deltaHeight > GLIDE_MAX_DELTA || remainingFromCurrent > GLIDE_MAX_DELTA) {
      scheduleSnap();
      return;
    }

    cancelSnap();
    if (!glidePending) {
      glideCurrentY = lastClampedY;
      glideTargetY = projectedMax;
      glideLastFrameMs = 0;
      glideStallFrames = 0;
      glideLastReportedY = lastClampedY;
      glidePending = true;
    } else {
      glideTargetY = Math.max(glideTargetY, projectedMax);
      glideStallFrames = 0;
    }
    startGlideIfNeeded();
  };

  const notifyContentChanged = (notifyOptions?: { immediate?: boolean }) => {
    if (!following() || userDragging || !target) return;
    const immediate = Boolean(notifyOptions?.immediate);

    if (immediate || !canSmoothGlide() || !hasObservedScroll) {
      scheduleSnap();
      return;
    }

    if (glidePending) {
      // Smooth glide is already actively tracking the tail.
      return;
    }

    // Safety net: if a streaming update grew content without firing a tracked
    // tail-row `onLayout` delta (e.g. async image/Mermaid/new block), ensure we
    // never stall above the latest output.
    if (fallbackSnapTimer === null) {
      fallbackSnapTimer = setTimeoutFn(() => {
        fallbackSnapTimer = null;
        if (!following() || userDragging || glidePending || !target) return;
        scheduleSnap();
      }, FALLBACK_SNAP_DELAY_MS);
    }
  };

  const jumpToEnd = (jumpOptions?: { animated?: boolean }) => {
    wheelDetachUntil = 0;
    navSuppressUntil = 0;
    cancelChase();
    following.set(true);
    highWaterY = lastClampedY;
    if (!target) return;
    const animated = Boolean(jumpOptions?.animated) && !isHeadlessMotionSync() && !reduceMotion();
    target.scrollToEnd({ animated });
    if (!animated) {
      scheduleSnap();
    }
    options.onAtBottom?.();
  };

  const detachForNavigation = (suppressMs = 500) => {
    cancelChase();
    if (following()) {
      following.set(false);
    }
    navSuppressUntil = Math.max(navSuppressUntil, now() + suppressMs);
  };

  const dispose = () => {
    cancelChase();
    target = undefined;
  };

  return {
    following,
    scrolled,
    distanceFromEnd,
    suppressAutoFollowUntil: () => Math.max(wheelDetachUntil, navSuppressUntil),
    attach: ref => {
      target = ref;
    },
    reset,
    dispose,
    handleWheel,
    handleScrollDragStart,
    handleScrollDragEnd,
    handleMomentumStart,
    handleMomentumEnd,
    handleScroll,
    handleTailResize,
    notifyContentChanged,
    jumpToEnd,
    detachForNavigation,
  };
}
