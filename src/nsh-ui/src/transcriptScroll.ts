// Intent-aware transcript scroll controller shared by primary, secondary,
// BTW, and cloud-superagent conversation threads.
//
// Design:
// 1. Native scroll physics stay in charge: smooth wheel/trackpad scrolling and
//    momentum belong to the native `<List smoothWheel>` / `<Scroll smoothWheel>`.
//    This controller never runs a JS per-frame `scrollToOffset` chase loop.
// 2. Single owner of bottom-following: keep `maintainVisibleContentPosition={{}}`
//    for prepend anchoring only; when `following()` is true and content grows,
//    coalesce tail-follow into at most one `requestAnimationFrame` calling
//    `scrollToEnd({ animated: false })`.
// 3. Immediate upward-intent detection: observes `onWheel`, `onScrollDragStart`,
//    and `onScroll` (including inside the bottom band) so the first upward
//    gesture detaches follow without fighting the user.
// 4. Overscroll & reflow immunity: clamps `offset.y` to `[0, rawMax]` so macOS
//    rubber-band bounce and content shrinkage never trigger a false detach.
// 5. Coarse signals only: exposes `following`, `scrolled`, and optional
//    thresholded `farFromEnd` so high-frequency scrolling never triggers
//    per-pixel reactive updates across the UI tree.
// 6. Constant work per scroll frame: activity is a timestamp (no timer is
//    armed per wheel or scroll event) and `onAtBottom` fires on transitions,
//    not on every frame spent at the end.

import { platform, signal, type Point, type ScrollEvent, type Signal, type WheelEvent } from "nsh";
import { isHeadlessMotionSync } from "./ui/motion";

/**
 * Points one mouse-wheel line scrolls a conversation (`wheelLineHeight`), set to
 * what Chromium-based browsers and editors scroll so a notch moves the reader as
 * far as it does there: 100 per notch on Windows (three lines), 40 per AppKit line
 * on macOS (whose own acceleration still applies), 53 per notch on Linux. The
 * platform defaults (16, 10, a notch's length) move a 25.5pt-leading reply only
 * one to two lines per notch. Touchpads report points and never use it.
 */
export const CONVERSATION_WHEEL_LINE_HEIGHT = platform.os === "windows" ? 33 : platform.os === "macos" ? 40 : platform.os === "linux" ? 53 : 0;

export interface ScrollContainerTarget {
  scrollToEnd(options?: { animated?: boolean }): void;
  scrollToOffset?(options: { offset: number; animated?: boolean }): void;
  scrollTo?(options: { x?: number; y?: number; animated?: boolean }): void;
}

export interface TranscriptScrollControllerOptions {
  /** Distance from the end (in points) within which downward scrolling re-engages follow. */
  reengageThreshold?: number;
  /** Optional distance threshold (in points) that toggles `farFromEnd`. */
  farThreshold?: number;
  /** Called whenever scroll settles at or re-engages the latest tail. */
  onAtBottom?: () => void;
  /** Called once when the viewport transitions from idle into active scrolling. */
  onScrollStart?: () => void;
  /** Clock provider (injectable for deterministic tests). */
  now?: () => number;
  /** Injectable animation-frame scheduler for unit tests. */
  requestFrame?: (cb: (ts: number) => void) => number;
  cancelFrame?: (id: number) => void;
}

export interface TranscriptScrollSnapshot {
  following: boolean;
  offsetY: number;
  scrolled: boolean;
  farFromEnd: boolean;
}

export interface TranscriptScrollController {
  /** Whether the viewport is locked to follow new streaming output. */
  readonly following: Signal<boolean>;
  /** Whether the list is scrolled past the top (`clampedY > 4`). */
  readonly scrolled: Signal<boolean>;
  /** Whether the viewport is farther than `farThreshold` points from the end. */
  readonly farFromEnd: Signal<boolean>;
  /** Plain non-reactive check for whether the user is actively scrolling or flinging. */
  isScrolling(): boolean;
  /** Let a programmatic jump settle before prepending history to its target. */
  navigationSettlesAt(): number;
  /** The measured transcript fits in the viewport, so it cannot cross a paging threshold. */
  isUnderfilled(): boolean;
  /** Captures follow mode and scroll offset so a pane transfer can restore it. */
  snapshot(): TranscriptScrollSnapshot;
  /** Restores follow mode and schedules offset restoration for the next attached `<List>`. */
  restore(snapshot: TranscriptScrollSnapshot): void;
  /** Attaches or detaches the underlying `<List>` / `<Scroll>` ref. */
  attach(ref: ScrollContainerTarget | undefined): void;
  /** Resets geometry and re-engages follow (e.g. session switch). */
  reset(): void;
  /** Cancels pending frames/timers and releases the attached ref. */
  dispose(): void;
  /** Observes wheel/trackpad scroll events without blocking native scrolling. */
  handleWheel(event: WheelEvent, onUnderfilledUp?: () => void): void;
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
  /** Notifies the controller that a live tail block grew by `deltaHeight` points. */
  handleTailResize(deltaHeight: number): void;
  /** Notifies the controller that transcript rows or content structurally changed. */
  notifyContentChanged(): void;
  /**
   * Scrolls by `deltaPoints` without re-engaging follow, to bring an expansion that
   * landed below the viewport into view (a folded group's steps, whose rows the list
   * inserts in place, leaving the rows under the click where they were). The list
   * clamps it inside its content.
   */
  revealPoints(deltaPoints: number): void;
  /**
   * Notifies the controller that older rows were prepended above an unchanged tail.
   * When the list already has scrollable extent, native `maintainVisibleContentPosition`
   * keeps the viewport anchored; when underfilled or unmeasured, snap to the end
   * immediately in the same frame so prepended history never flashes over the tail.
   */
  notifyPrepended(): void;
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
/** Quiet window (ms) after wheel/scroll before hover effects resume. */
const SCROLL_ACTIVE_SETTLE_MS = 140;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function createTranscriptScrollController(
  options: TranscriptScrollControllerOptions = {},
): TranscriptScrollController {
  const reengageThreshold = options.reengageThreshold ?? DEFAULT_REENGAGE_THRESHOLD;
  const farThreshold = options.farThreshold ?? 0;
  const now = options.now ?? (() => Date.now());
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
  // Headless suites without an injected clock never see the user scrolling, so
  // hover assertions right after a programmatic scroll stay deterministic.
  const tracksActivity = options.now !== undefined || !isHeadlessMotionSync();

  const following = signal(true);
  const scrolled = signal(false);
  const farFromEnd = signal(false);

  let target: ScrollContainerTarget | undefined;
  let hasObservedScroll = false;
  let lastClampedY = 0;
  let lastRawMax = 0;
  let lastContentHeight = 0;
  let lastViewportHeight = 0;
  let pendingTailGrowth = 0;
  let highWaterY = 0;
  let lastScrolledState = false;
  let lastFarState = false;

  let userDragging = false;
  let inMomentum = false;
  /** When the last wheel or scroll step was seen; idle once `SCROLL_ACTIVE_SETTLE_MS` passed. */
  let lastActivityAt = Number.NEGATIVE_INFINITY;
  let dragStartY = 0;
  let wheelDetachUntil = 0;
  let navSuppressUntil = 0;

  let followRafId: number | null = null;
  let restoreRafId: number | null = null;
  let pendingRestoreOffset: number | null = null;

  const setScrolledState = (next: boolean) => {
    if (next !== lastScrolledState) {
      lastScrolledState = next;
      scrolled.set(next);
    }
  };

  const setFarState = (next: boolean) => {
    if (next !== lastFarState) {
      lastFarState = next;
      farFromEnd.set(next);
    }
  };

  const isIdle = (at: number) => !userDragging && !inMomentum && at - lastActivityAt >= SCROLL_ACTIVE_SETTLE_MS;

  const markScrollActivity = () => {
    if (!tracksActivity) return;
    const at = now();
    if (isIdle(at)) options.onScrollStart?.();
    lastActivityAt = at;
  };

  const cancelFollowFrame = () => {
    if (followRafId !== null) {
      cancelFrame(followRafId);
      followRafId = null;
    }
  };

  const cancelRestoreFrame = () => {
    if (restoreRafId !== null) {
      cancelFrame(restoreRafId);
      restoreRafId = null;
    }
  };

  const detachWithWheelGrace = (graceMs = WHEEL_DETACH_GRACE_MS) => {
    cancelFollowFrame();
    if (following()) {
      following.set(false);
    }
    wheelDetachUntil = Math.max(wheelDetachUntil, now() + graceMs);
  };

  const scheduleFollowEnd = () => {
    if (!following() || userDragging || !target) return;
    const syncHeadless = options.requestFrame === undefined && (isHeadlessMotionSync() || typeof requestAnimationFrame !== "function");
    if (syncHeadless) {
      target.scrollToEnd({ animated: false });
      options.onAtBottom?.();
      return;
    }
    if (followRafId !== null) return;
    const id = requestFrame(() => {
      followRafId = null;
      if (!following() || userDragging || !target) return;
      target.scrollToEnd({ animated: false });
      options.onAtBottom?.();
    });
    if (id < 0) {
      target.scrollToEnd({ animated: false });
      options.onAtBottom?.();
    } else {
      followRafId = id;
    }
  };

  const reset = () => {
    cancelFollowFrame();
    cancelRestoreFrame();
    pendingRestoreOffset = null;
    hasObservedScroll = false;
    lastClampedY = 0;
    lastRawMax = 0;
    lastContentHeight = 0;
    lastViewportHeight = 0;
    pendingTailGrowth = 0;
    highWaterY = 0;
    userDragging = false;
    inMomentum = false;
    lastActivityAt = Number.NEGATIVE_INFINITY;
    dragStartY = 0;
    wheelDetachUntil = 0;
    navSuppressUntil = 0;
    setScrolledState(false);
    setFarState(false);
    following.set(true);
  };

  const snapshot = (): TranscriptScrollSnapshot => ({
    following: following(),
    offsetY: lastClampedY,
    scrolled: lastScrolledState,
    farFromEnd: lastFarState,
  });

  const restore = (state: TranscriptScrollSnapshot) => {
    cancelFollowFrame();
    cancelRestoreFrame();
    hasObservedScroll = false;
    lastClampedY = Math.max(0, Number.isFinite(state.offsetY) ? state.offsetY : 0);
    lastRawMax = 0;
    lastContentHeight = 0;
    lastViewportHeight = 0;
    pendingTailGrowth = 0;
    highWaterY = lastClampedY;
    userDragging = false;
    inMomentum = false;
    lastActivityAt = Number.NEGATIVE_INFINITY;
    dragStartY = 0;
    wheelDetachUntil = 0;
    navSuppressUntil = state.following ? 0 : now() + 500;
    pendingRestoreOffset = state.following ? null : lastClampedY;
    setScrolledState(state.scrolled);
    setFarState(state.farFromEnd);
    following.set(state.following);
  };

  const isUnderfilled = () => lastViewportHeight > 0 && lastRawMax <= HIGH_WATER_DETACH_EPSILON;

  const handleWheel = (event: WheelEvent, onUnderfilledUp?: () => void) => {
    // Ignore pinch-to-zoom gestures (Ctrl + wheel on Windows/web).
    if (event.modifiers?.control) return;
    const dy = event.delta.y;
    const dx = event.delta.x;
    if (Math.abs(dy) < 0.5) return;
    if (Math.abs(dx) > Math.abs(dy) * 1.5 && Math.abs(dy) < 2) return;

    markScrollActivity();
    cancelRestoreFrame();
    pendingRestoreOffset = null;

    if (dy < -0.5) {
      // Only detach when the list actually has scrollable extent or scroll offset.
      if (lastRawMax > HIGH_WATER_DETACH_EPSILON || lastClampedY > HIGH_WATER_DETACH_EPSILON) {
        detachWithWheelGrace();
      } else if (isUnderfilled() && Math.abs(dx) < -dy) {
        onUnderfilledUp?.();
      }
      return;
    }

    // Downward wheel clears upward-wheel grace immediately so reversing back
    // toward the tail feels responsive.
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
    markScrollActivity();
    cancelRestoreFrame();
    pendingRestoreOffset = null;
    userDragging = true;
    dragStartY = hasObservedScroll
      ? clamp(event.offset.y, 0, Math.max(lastRawMax, event.offset.y))
      : Math.max(0, event.offset.y);
    cancelFollowFrame();
  };

  const handleScrollDragEnd = (event: { offset: Point }) => {
    userDragging = false;
    markScrollActivity();
    cancelRestoreFrame();
    pendingRestoreOffset = null;
    const endY = hasObservedScroll
      ? clamp(event.offset.y, 0, Math.max(lastRawMax, event.offset.y))
      : Math.max(0, event.offset.y);
    if (following()) {
      if (endY < dragStartY - 3) {
        detachWithWheelGrace();
      } else if (hasObservedScroll && lastRawMax - endY > 2) {
        scheduleFollowEnd();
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
    markScrollActivity();
    cancelRestoreFrame();
    pendingRestoreOffset = null;
    inMomentum = true;
    if (!following()) {
      cancelFollowFrame();
    }
  };

  const handleMomentumEnd = () => {
    inMomentum = false;
    // The fling has settled: hover may resume at once.
    lastActivityAt = Number.NEGATIVE_INFINITY;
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
    pendingTailGrowth = 0;

    if (prevObserved && Math.abs(clampedY - prevClampedY) > 0.5) {
      markScrollActivity();
    }

    setScrolledState(clampedY > 4);
    if (farThreshold > 0) {
      setFarState(distFromEnd > farThreshold);
    }

    if (maxShrink > 0) {
      highWaterY = Math.max(0, highWaterY - maxShrink);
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
      // Already at the tail: `onAtBottom` fired when follow engaged and fires
      // with every follow frame, never once per scroll frame.
      if (clampedY > highWaterY) {
        highWaterY = clampedY;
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

    pendingTailGrowth += deltaHeight;
    if (
      hasObservedScroll &&
      lastViewportHeight > 0 &&
      lastContentHeight + pendingTailGrowth <= lastViewportHeight - 1
    ) {
      return;
    }
    scheduleFollowEnd();
  };

  const notifyContentChanged = () => {
    if (!following() || userDragging || !target) return;
    scheduleFollowEnd();
  };

  const revealPoints = (deltaPoints: number) => {
    if (!target || userDragging || !hasObservedScroll) return;
    if (!Number.isFinite(deltaPoints) || Math.abs(deltaPoints) < 0.5) return;
    cancelFollowFrame();
    if (following()) following.set(false);
    target.scrollToOffset?.({ offset: lastClampedY + deltaPoints, animated: true });
  };

  const notifyPrepended = () => {
    if (!following() || userDragging || !target) return;
    if (hasObservedScroll && !isUnderfilled()) return;
    cancelFollowFrame();
    target.scrollToEnd({ animated: false });
    options.onAtBottom?.();
  };

  const jumpToEnd = (jumpOptions?: { animated?: boolean }) => {
    wheelDetachUntil = 0;
    navSuppressUntil = 0;
    cancelFollowFrame();
    cancelRestoreFrame();
    pendingRestoreOffset = null;
    following.set(true);
    highWaterY = lastClampedY;
    if (!target) return;
    const animated = Boolean(jumpOptions?.animated) && !isHeadlessMotionSync();
    target.scrollToEnd({ animated });
    if (!animated) {
      scheduleFollowEnd();
    }
    options.onAtBottom?.();
  };

  const detachForNavigation = (suppressMs = 500) => {
    cancelFollowFrame();
    cancelRestoreFrame();
    pendingRestoreOffset = null;
    if (following()) {
      following.set(false);
    }
    navSuppressUntil = Math.max(navSuppressUntil, now() + suppressMs);
  };

  const dispose = () => {
    cancelFollowFrame();
    cancelRestoreFrame();
    pendingRestoreOffset = null;
    userDragging = false;
    inMomentum = false;
    lastActivityAt = Number.NEGATIVE_INFINITY;
    target = undefined;
  };

  return {
    following,
    scrolled,
    farFromEnd,
    isScrolling: () => !isIdle(now()),
    navigationSettlesAt: () => navSuppressUntil,
    isUnderfilled,
    snapshot,
    restore,
    attach: ref => {
      target = ref;
      if (!ref || pendingRestoreOffset === null) return;
      const offset = pendingRestoreOffset;
      pendingRestoreOffset = null;
      cancelRestoreFrame();
      ref.scrollToOffset?.({ offset, animated: false });
      const syncHeadless = options.requestFrame === undefined && (isHeadlessMotionSync() || typeof requestAnimationFrame !== "function");
      if (!syncHeadless) {
        const id = requestFrame(() => {
          restoreRafId = null;
          if (target !== ref || following() || userDragging) return;
          ref.scrollToOffset?.({ offset, animated: false });
        });
        if (id >= 0) restoreRafId = id;
      }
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
    revealPoints,
    notifyPrepended,
    jumpToEnd,
    detachForNavigation,
  };
}
