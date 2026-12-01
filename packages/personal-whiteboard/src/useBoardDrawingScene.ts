import { useLayoutEffect, useMemo, type RefObject } from 'react';
import { CaptureUpdateAction, convertToExcalidrawElements, FONT_FAMILY, restoreElements } from '@excalidraw/excalidraw';
import type { BoundElement, ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { ExcalidrawImperativeAPI, PointerDownState } from '@excalidraw/excalidraw/types';
import { tokens } from '@openbitfun/design-tokens';
import { themes } from '@openbitfun/theme-openbitfun';
import { type BoardGeometry, type CrewBoardModel } from './boardModel';

export function geometry({ x, y, width, height }: BoardGeometry): BoardGeometry {
  return { x, y, width, height };
}

export function sameRect(a: BoardGeometry | undefined, b: BoardGeometry) {
  return a && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

// Native paper and text remain visible when copied into a standalone Excalidraw
// editor. Crew keeps its original note IDs and collaborative text underneath.
export function isNoteShape(el: ExcalidrawElement) {
  return el.type === 'rectangle' && typeof el.customData?.crewNoteId === 'string';
}

export function isNoteCaption(el: ExcalidrawElement) {
  return el.type === 'text' && typeof el.customData?.crewNoteCaption === 'string';
}

export function noteCaptionId(note: string) { return `crew-note-caption-${note}`; }

function applyChanges(model: CrewBoardModel, before: readonly ExcalidrawElement[], after: readonly ExcalidrawElement[]) {
  const previous = new Map(before.map(el => [el.id, el]));
  const afterIds = new Set(after.map(el => el.id));
  const previousOrder = before.filter(el => afterIds.has(el.id)).map(el => el.id);
  const reordered = after.filter(el => previous.has(el.id)).some((el, i) => el.id !== previousOrder[i]);
  const papers = new Map(after.filter(isNoteShape).map(el => [el.id, el]));
  function noteOwner(el: ExcalidrawElement) {
    if (el.type !== 'text' || !isNoteCaption(el)) return;
    const source = el.customData!.crewNoteCaption as string;
    if (el.containerId && papers.get(el.containerId)?.customData?.crewNoteId === source) return el.containerId;
    if (el.id === noteCaptionId(source) && papers.has(source)) return source;
    if (el.groupIds?.length) {
      for (const [id, paper] of papers) {
        if (paper.customData?.crewNoteId === source && paper.groupIds?.some(group => el.groupIds.includes(group))) return id;
      }
    }
  }
  const captions = new Map<string, ExcalidrawElement>();
  for (const el of after) {
    const id = noteOwner(el);
    if (id) captions.set(id, el);
  }
  model.changeScene(() => {
    for (const [id, paper] of papers) {
      const old = previous.get(id);
      let note = model.getNote(id);
      if (!note && !old) {
        // Copies retain their source customData while the SDK remaps element IDs.
        const { crewNoteText, crewNoteGroup } = paper.customData!;
        model.addNote(typeof crewNoteText === 'string' ? crewNoteText : '', paper.x, paper.y, id);
        model.changeNotes([{ id, ...geometry(paper), group: typeof crewNoteGroup === 'string' ? crewNoteGroup : undefined }]);
        note = model.getNote(id);
      }
      if (!note) continue;
      if (old && !sameRect(old, paper)) {
        const patch: { id: string } & Partial<BoardGeometry> = { id };
        for (const key of ['x', 'y', 'width', 'height'] as const) if (paper[key] !== old[key]) patch[key] = paper[key];
        model.changeNotes([patch]);
      }
      model.updateNoteStyle(id, 'paper', old, paper, reordered);
      const caption = captions.get(id);
      if (caption?.type === 'text') {
        const oldCaption = previous.get(caption.id);
        model.updateNoteStyle(id, 'caption', oldCaption, caption, reordered);
        if (oldCaption?.type !== 'text' || oldCaption.originalText !== caption.originalText) {
          const oldGroup = old?.customData?.crewNoteGroup ?? note.group;
          const oldText = old?.customData?.crewNoteText ?? note.text;
          model.editNoteCaption(id, oldText, oldGroup, caption.originalText);
        }
      } else if (previous.has(noteCaptionId(id))) {
        model.editNoteCaption(id, old?.customData?.crewNoteText ?? note.text, old?.customData?.crewNoteGroup ?? note.group, '');
      }
    }
    const removed = before.filter(el => isNoteShape(el) && !papers.has(el.id));
    if (removed.length) model.deleteNotes(removed.map(el => el.id));
    const originals = before.filter(el => !isNoteShape(el) && !isNoteCaption(el));
    const drawings = after.filter(el => !isNoteShape(el) && !noteOwner(el)).map(el =>
      isNoteCaption(el) ? { ...el, customData: undefined } : el);
    model.commitDrawingChanges(originals, drawings);
  });
}

export function projectBoardElements(model: CrewBoardModel, existing: readonly ExcalidrawElement[]) {
  const byId = new Map(existing.map(el => [el.id, el]));
  const drawings = model.getDrawingElements();
  const rows = model.getNotes();
  const noteIds = new Set(rows.map(note => note.id));
  const bindings = new Map<string, BoundElement[]>();
  function bind(target: string | null | undefined, element: BoundElement) {
    if (!target || !noteIds.has(target)) return;
    const refs = bindings.get(target) ?? [];
    if (!refs.some(ref => ref.id === element.id)) refs.push(element);
    bindings.set(target, refs);
  }
  for (const el of drawings) {
    if (el.type === 'text') bind(el.containerId, { id: el.id, type: 'text' });
    if (el.type === 'arrow') {
      for (const end of [el.startBinding, el.endBinding]) bind(end?.elementId, { id: el.id, type: 'arrow' });
    }
  }
  const notes = rows.flatMap(note => {
    const old = byId.get(note.id);
    const refs = bindings.get(note.id) ?? [];
    const paperStyle = model.getNoteStyle(note.id, 'paper');
    const labelStyle = model.getNoteStyle(note.id, 'caption');
    const text = [note.group, note.text].filter(Boolean).join('\n');
    const marker = { crewNoteId: note.id, crewNoteText: note.text, crewNoteGroup: note.group };
    const [paper, label] = convertToExcalidrawElements([{
      type: 'rectangle', id: note.id, ...geometry(note), roughness: 0, fillStyle: 'solid',
      backgroundColor: String(themes.light['color.status.warning.surface']),
      strokeColor: String(themes.light['color.status.warning.border']), strokeWidth: 1,
      ...paperStyle, customData: marker,
      label: text ? { text, fontFamily: FONT_FAMILY.Helvetica, textAlign: 'left', verticalAlign: 'top',
        fontSize: Number.parseFloat(String(tokens['type.body.md.fontSize'])), strokeColor: String(themes.light['color.content.primary']),
        ...labelStyle } : undefined,
    }], { regenerateIds: false });
    const rect = { ...paper, ...geometry(note), index: paperStyle.index ?? old?.index ?? null,
      customData: marker, boundElements: refs } as ExcalidrawElement;
    if (label?.type !== 'text') return [rect];
    const id = noteCaptionId(note.id);
    const separate = refs.some(ref => ref.type === 'text');
    const caption = { ...label, ...labelStyle, id, index: labelStyle.index ?? byId.get(id)?.index ?? null,
      containerId: separate ? null : rect.id, customData: { crewNoteCaption: note.id } } as ExcalidrawElement;
    if (separate) {
      // A native label attached to a legacy note keeps its binding. Group the
      // projected Crew caption so clipboard and multi-selection follow the paper.
      const groups = [...(rect.groupIds ?? []), `crew-note-group-${note.id}`].filter((group, i, groups) => groups.indexOf(group) === i);
      return [{ ...rect, groupIds: groups }, { ...caption, groupIds: groups }];
    }
    return [{ ...rect, boundElements: [...refs, { id, type: 'text' as const }] }, caption];
  });
  const elements = [...notes, ...drawings].sort((a, b) => {
    const left = a.index ?? '', right = b.index ?? '';
    return left < right ? -1 : left > right ? 1 : 0;
  });
  if (!drawings.some(el => el.type === 'text')) return elements;
  // Character-level merges can create text whose width neither author measured.
  // Reflow using this editor's fonts, preserving positions and manually set widths.
  const layout = restoreElements(elements.map(el => el.type === 'text' ? { ...el, text: el.originalText } : el),
    null, { repairBindings: true, refreshDimensions: true });
  const labels = new Map(layout.filter(el => el.type === 'text').map(el => [el.id, el]));
  return elements.map(el => {
    const label = labels.get(el.id);
    return el.type === 'text' && label
      ? { ...el, text: label.text, width: el.autoResize ? label.width : el.width, height: label.height }
      : el;
  });
}

function sameVersions(before: readonly ExcalidrawElement[], after: readonly ExcalidrawElement[]) {
  return before.length === after.length && before.every((el, i) => {
    const other = after[i];
    return el.id === other.id && el.versionNonce === other.versionNonce && el.index === other.index;
  });
}

/**
 * Keep a detached copy of the last scene the user actually saw. Excalidraw mutates
 * live objects during gestures. A peer can edit the Y.Doc before a stroke or a
 * text editor closes, so the latest Y.Doc itself is not a valid local baseline.
 */
export function connectBoardScene(api: ExcalidrawImperativeAPI, model: CrewBoardModel) {
  let baseline: ExcalidrawElement[] | undefined;
  let background: string | undefined;
  let previousBackground: string | undefined;
  let revision = -1;
  let scheduled = false;
  let closed = false;
  let pointerDown = false;
  let pen: { pointerId: number; gesture: PointerDownState } | undefined;
  let flushing = false;

  function flush(final = false) {
    if (closed || flushing || api.getAppState().isLoading) return;
    const state = api.getAppState();
    if (!final && (pointerDown || state.editingTextElement || state.newElement || state.multiElement || state.resizingElement)) return;
    flushing = true;
    try {
      const live = api.getSceneElements();
      // The SDK inserts a live placeholder, then mutates that very object after
      // asynchronous decode (fileId, followed by dimensions). Replacing it with
      // a CRDT projection severs that reference and leaves a broken image.
      const initializing = live.filter(el => el.type === 'image' && el.status === 'pending'
        && (!el.fileId || !el.width || !el.height || state.pendingImageElementId === el.id));
      const pendingIds = new Set(initializing.map(el => el.id));
      const current = initializing.length ? live.filter(el => !pendingIds.has(el.id)) : live;
      const changed = baseline && !sameVersions(baseline, current);
      // updateScene applies its React appState asynchronously. A flush before
      // that paint must not echo the old color as a new local edit.
      if (state.viewBackgroundColor === background) previousBackground = undefined;
      const backgroundChanged = background !== undefined && typeof state.viewBackgroundColor === 'string'
        && state.viewBackgroundColor !== previousBackground && state.viewBackgroundColor !== background;
      if (baseline) {
        if (current.some(el => el.type === 'image')) model.saveDrawingFiles(current, api.getFiles());
        if (backgroundChanged || changed) model.changeScene(() => {
          if (backgroundChanged) model.setBackgroundColor(state.viewBackgroundColor);
          if (changed) applyChanges(model, baseline!, current);
        });
      }
      if (final) {
        if (changed) baseline = structuredClone([...current]);
        return;
      }
      if (!changed && revision === model.getRevision()) return;
      const next = projectBoardElements(model, current);
      // updateScene normalizes element indices synchronously. Snapshot its result
      // so that SDK normalization does not become a separate local undo action.
      const sharedFiles = Object.values(model.getDrawingFiles(next));
      if (sharedFiles.length) {
        const local = api.getFiles();
        const missing = sharedFiles.filter(file => !local[file.id] || (local[file.id].version ?? 1) < (file.version ?? 1));
        if (missing.length) api.addFiles(missing);
      }
      const nextBackground = model.getBackgroundColor();
      const elements = initializing.length ? [...next.filter(el => !pendingIds.has(el.id)), ...initializing] : next;
      api.updateScene({ elements, appState: { viewBackgroundColor: nextBackground }, captureUpdate: CaptureUpdateAction.NEVER });
      if (state.viewBackgroundColor !== nextBackground) previousBackground = state.viewBackgroundColor;
      background = nextBackground;
      baseline = structuredClone(api.getSceneElements().filter(el => !pendingIds.has(el.id)));
      revision = model.getRevision();
    } finally {
      flushing = false;
    }
  }

  function schedule() {
    if (scheduled || pointerDown || closed) return;
    scheduled = true;
    // WebKit suspends animation frames in obscured windows. Persist completed
    // editor actions independently of paint, including the final pointer sample.
    queueMicrotask(() => { scheduled = false; flush(); });
  }

  return {
    flush, schedule,
    pointerDown(pointerId?: number, drawing?: PointerDownState) {
      pointerDown = true;
      pen = drawing && pointerId !== undefined ? { pointerId, gesture: drawing } : undefined;
    },
    flushPendingStroke(pointerId: number, hidden: boolean) {
      // The SDK buffers one move per animation frame, and flushes the final move
      // on pointerup. An obscured WebView can suspend every frame. Drain the
      // previous native event before another move replaces it in that buffer.
      if (hidden && pen?.pointerId === pointerId) pen.gesture.eventListeners.onMove?.flush();
    },
    pointerUp(event?: Pick<PointerEvent, 'pointerId'>) {
      if (pen && event && pen.pointerId !== event.pointerId) return;
      pen = undefined;
      if (!pointerDown) return;
      pointerDown = false;
      schedule();
    },
    deactivate() {
      pointerDown = false;
      schedule();
    },
    saveDraft() { flush(true); },
    close() {
      flush(true);
      closed = true;
    },
  };
}

export function useBoardDrawingScene(api: ExcalidrawImperativeAPI | null, model: CrewBoardModel, revision: number, stage: RefObject<HTMLElement>) {
  const scene = useMemo(() => api && connectBoardScene(api, model), [api, model]);
  useLayoutEffect(() => { scene?.flush(); }, [scene, revision]);
  useLayoutEffect(() => {
    if (!scene || !api) return;
    const onDown = api.onPointerDown((tool, gesture, event) => {
      scene.pointerDown(event.pointerId, tool.type === 'freedraw' && event.isPrimary ? gesture : undefined);
    });
    const onUp = api.onPointerUp((_tool, _gesture, event) => scene.pointerUp(event));
    const beforeMove = (event: PointerEvent) => scene.flushPendingStroke(event.pointerId, document.hidden);
    window.addEventListener('pointermove', beforeMove, true);
    window.addEventListener('pointerup', scene.pointerUp, true);
    window.addEventListener('pointercancel', scene.pointerUp, true);
    window.addEventListener('blur', scene.deactivate);
    document.addEventListener('visibilitychange', scene.deactivate);
    window.addEventListener('pagehide', scene.saveDraft);
    return () => {
      onDown();
      onUp();
      window.removeEventListener('pointermove', beforeMove, true);
      window.removeEventListener('blur', scene.deactivate);
      document.removeEventListener('visibilitychange', scene.deactivate);
      window.removeEventListener('pagehide', scene.saveDraft);
      window.removeEventListener('pointerup', scene.pointerUp, true);
      window.removeEventListener('pointercancel', scene.pointerUp, true);
      // Let the SDK detach its text listeners before its canvas is destroyed.
      stage.current?.querySelector<HTMLTextAreaElement>('textarea.excalidraw-wysiwyg')?.blur();
      scene.close();
    };
  }, [api, scene, stage]);
  return scene;
}
