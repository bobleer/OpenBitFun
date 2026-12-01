import {
  exportToBlob, exportToSvg, getNonDeletedElements,
  MIME_TYPES, restoreElements, serializeAsJSON,
} from '@excalidraw/excalidraw';
import { themes } from '@openbitfun/theme-openbitfun';
import type { CrewBoardModel } from './boardModel';
import { selectionImageScale } from './boardImageScale';
import { isNoteCaption, noteCaptionId, projectBoardElements } from './useBoardDrawingScene';

function portableElements(model: CrewBoardModel, selection?: ReadonlySet<string>) {
  const portable = projectBoardElements(model, []).filter(element => {
    if (!selection || selection.has(element.id)) return true;
    const owner = isNoteCaption(element) ? element.customData!.crewNoteCaption : undefined;
    return typeof owner === 'string' && element.id === noteCaptionId(owner) && selection.has(owner) && !!model.getNote(owner);
  });
  if (selection) {
    const included = new Set(portable.map(element => element.id));
    for (let i = 0; i < portable.length; i++) {
      const element = { ...portable[i], boundElements: portable[i].boundElements?.filter(bound => included.has(bound.id)) ?? null };
      // Selection previews use the frame silhouette only. A selected link
      // must never cause a website request while preparing a private prompt.
      if (element.type === 'iframe' || element.type === 'embeddable') {
        element.link = null;
        element.customData = undefined;
      }
      if (element.frameId && !included.has(element.frameId)) element.frameId = null;
      if (element.type === 'text' && element.containerId && !included.has(element.containerId)) element.containerId = null;
      if (element.type === 'arrow' || element.type === 'line') {
        if (element.startBinding && !included.has(element.startBinding.elementId)) element.startBinding = null;
        if (element.endBinding && !included.has(element.endBinding.elementId)) element.endBinding = null;
      }
      portable[i] = element;
    }
  }
  return getNonDeletedElements(restoreElements(portable, null));
}

function exportState(model: CrewBoardModel) {
  const color = model.getBackgroundColor();
  return { viewBackgroundColor: color === 'transparent' ? String(themes.light['color.surface.panel']) : color,
    exportBackground: true, exportWithDarkMode: false };
}

export async function exportCrewBoard(model: CrewBoardModel, format: 'excalidraw' | 'png' | 'svg'): Promise<Blob> {
  const elements = portableElements(model);
  const appState = exportState(model), files = model.getDrawingFiles(elements);
  if (format === 'svg') {
    const svg = await exportToSvg({ elements, appState, files, exportPadding: 16 });
    return new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' });
  }
  if (format === 'excalidraw') {
    return new Blob([serializeAsJSON(elements, { ...appState, viewBackgroundColor: model.getBackgroundColor() }, files, 'local')], { type: MIME_TYPES.excalidraw });
  }
  return exportToBlob({
    elements, appState, files, mimeType: MIME_TYPES.png, exportPadding: 16,
    getDimensions(width: number, height: number) {
      // Keep PNGs inside portable canvas limits, including WebKit, without clipping a large board.
      const scale = Math.min(2, 4096 / Math.max(width, height));
      return { width: Math.max(1, Math.ceil(width * scale)), height: Math.max(1, Math.ceil(height * scale)), scale };
    },
  });
}

/** Render only the captured selection; never capture the viewport or private proposal overlays. */
export async function exportBoardSelectionImage(model: CrewBoardModel, ids: readonly string[]): Promise<string> {
  if (!ids.length) throw new Error('board_selection_changed');
  const elements = portableElements(model, new Set(ids));
  const blob = await exportToBlob({
    elements, appState: exportState(model), files: model.getDrawingFiles(elements), mimeType: MIME_TYPES.png, exportPadding: 16,
    getDimensions(width: number, height: number) {
      const scale = selectionImageScale(width, height);
      return { width: Math.max(1, Math.ceil(width * scale)), height: Math.max(1, Math.ceil(height * scale)), scale };
    },
  });
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('board_image_failed'));
    reader.onerror = () => reject(new Error('board_image_failed'));
    reader.readAsDataURL(blob);
  });
}
