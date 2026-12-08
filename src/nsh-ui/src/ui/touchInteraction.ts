import { platform, type ContextMenuEvent, type Point, type PressEvent } from "nsh";
import { Haptics } from "nsh/mobile";
import { compactLayout } from "../theme";

/** Window within which a browser touch `contextmenu` event duplicates NSH's `onLongPress`. */
const CONTEXT_MENU_DEDUPE_MS = 350;

/**
 * Plays subtle tactile feedback on native mobile hosts; silently ignored on
 * desktop and web where haptics are unavailable.
 */
export function triggerTouchHaptic(kind: "light" | "medium" | "selection" = "medium"): void {
  if (platform.os !== "ios" && platform.os !== "android") return;
  try {
    if (kind === "selection") Haptics.selection();
    else Haptics.impact(kind);
  } catch {
    // Ignore on headless runtimes or devices without a haptic engine.
  }
}

/**
 * Pairs desktop right-click (`onContextMenu`) with touch hold (`onLongPress`)
 * while deduplicating back-to-back events when mobile Chromium fires both for
 * the same long press.
 */
export function createContextMenuTrigger(onOpen: (position: Point) => void): {
  onContextMenu: (event: ContextMenuEvent) => void;
  onLongPress: (event: PressEvent) => void;
} {
  let lastOpenedAt = -Infinity;
  const openAt = (position: Point | undefined, fromLongPress: boolean) => {
    const now = Date.now();
    if (now - lastOpenedAt < CONTEXT_MENU_DEDUPE_MS) return;
    lastOpenedAt = now;
    if (fromLongPress) triggerTouchHaptic("medium");
    onOpen(position ?? { x: 0, y: 0 });
  };
  return {
    onContextMenu: event => openAt(event.pagePosition, false),
    onLongPress: event => openAt(event?.pagePosition, true),
  };
}

/** Suppresses sticky CSS `:hover` fills on touch/compact viewports. */
export function touchAwareHoverStyle<T>(style: T): T | undefined {
  return compactLayout() ? undefined : style;
}
