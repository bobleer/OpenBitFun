import { isImeOwnedKeyboardEvent } from './ime';

/** Commands whose keyboard events must reach the focused whiteboard before Crew's window shortcuts. */
export function focusedBoardShortcut(event: KeyboardEvent, platform = navigator.platform) {
  const isMac = platform.toUpperCase().includes('MAC');
  const primary = isMac
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
  if (!primary || event.altKey || isImeOwnedKeyboardEvent(event) || !(event.target instanceof Element)) return null;

  const target = event.target;
  const key = event.key.toLowerCase();
  const palette = key === '/' || (event.shiftKey && key === 'p');
  // Excalidraw portals its modal into document.body. React still delivers the
  // event to this board's stage, including when the palette search has focus.
  if (palette && target.closest('.excalidraw-modal-container .command-palette-dialog')) return 'palette';
  if (!target.closest('[data-crew-board-shortcuts]')
    || target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"]')) return null;

  if (palette) return 'palette';
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  if (!isMac && !event.shiftKey && key === 'y') return 'redo';
  if (!event.shiftKey && key === 'f') return 'find';
  if (!event.shiftKey && key === 'k') return 'link';
  if (['Equal', 'Minus', 'NumpadAdd', 'NumpadSubtract'].includes(event.code)) return 'zoom';
  return null;
}
