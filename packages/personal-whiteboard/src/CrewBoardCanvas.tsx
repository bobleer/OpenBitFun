import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type Ref } from 'react';
import { CaptureUpdateAction, Excalidraw, exportToSvg, useHandleLibrary, viewportCoordsToSceneCoords } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI, AppState, LibraryItems } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import '@excalidraw/excalidraw/index.css';
import { IconButton } from '@openbitfun/ui';
import { Redo2, StickyNote, Undo2 } from 'lucide-react';
import { useI18n } from './i18n';
import { focusedBoardShortcut } from './boardShortcutScope';
import { CrewBoardMainMenu } from './CrewBoardMainMenu';
import { isBoardDrawingElement, type BoardGeometry, type BoardNote, type BoardNotePatch, type CrewBoardModel } from './boardModel';
import { geometry, isNoteCaption, isNoteShape, noteCaptionId, projectBoardElements, sameRect, useBoardDrawingScene } from './useBoardDrawingScene';
import { useConfirmBoardReplacement } from './useConfirmBoardReplacement';
import { boundsOf } from './boardCompose';
import './CrewBoardCanvas.scss';

interface Props {
  model: CrewBoardModel;
  onSelectionChange: (ids: string[]) => void;
  flushForExportRef?: Ref<() => void>;
  /** Board objects whose bounds intersect the current view, notes by note id. */
  visibleIdsRef?: Ref<() => string[]>;
  refreshBeforeReplace?: () => Promise<void>;
  preview?: readonly BoardNotePatch[];
  previewCreates?: BoardCreatePreview;
}

export interface BoardCreatePreview {
  notes: readonly (BoardGeometry & { id: string; text: string; group?: string })[];
  drawings: readonly ExcalidrawElement[];
}

/** Private, non-interactive rendering of proposed drawings; never enters the shared scene. */
function DrawingPreview({ elements, view, model }: { elements: readonly ExcalidrawElement[]; view: View; model: CrewBoardModel }) {
  const [svg, setSvg] = useState<{ markup: string; box: BoardGeometry } | null>(null);
  useEffect(() => {
    let active = true;
    const box = boundsOf(elements);
    if (!box || !elements.length) { setSvg(null); return; }
    void exportToSvg({
      elements, files: model.getDrawingFiles(elements), exportPadding: 0,
      appState: { exportBackground: false, exportWithDarkMode: false },
    }).then((node: SVGSVGElement) => {
      if (active) setSvg({ markup: new XMLSerializer().serializeToString(node), box });
    }).catch(() => { if (active) setSvg(null); });
    return () => { active = false; };
  }, [elements, model]);
  if (!svg) return null;
  return <div className="crew-board-canvas__preview-drawing" data-crew-board-preview-drawing
    style={stickyStyle(svg.box, view)} dangerouslySetInnerHTML={{ __html: svg.markup }} />;
}

interface View {
  scrollX: number;
  scrollY: number;
  zoom: number;
  rects: Map<string, BoardGeometry>;
}

function stickyStyle(rect: BoardGeometry, view: View): CSSProperties {
  return {
    width: rect.width,
    height: rect.height,
    transform: `translate(${(rect.x + view.scrollX) * view.zoom}px, ${(rect.y + view.scrollY) * view.zoom}px) scale(${view.zoom})`,
  };
}

// Library items belong to this local Crew profile. Board edits travel through Yjs.
const libraryKey = 'whiteboard.library-items';
const libraryAdapter = {
  async load() {
    const data = await window.app.storage.get(libraryKey);
    if (data === null) return null;
    if (!Array.isArray(data?.libraryItems)) throw new Error('Invalid whiteboard library');
    return data as { libraryItems: LibraryItems };
  },
  async save(data: { libraryItems: LibraryItems }) {
    await window.app.storage.set(libraryKey, data);
  },
};

const appearanceMode = (): 'dark' | 'light' => document.documentElement.getAttribute('data-openbitfun-appearance-mode') === 'dark' ? 'dark' : 'light';

export function CrewBoardCanvas({ model, onSelectionChange, preview = [], previewCreates, flushForExportRef, visibleIdsRef, refreshBeforeReplace }: Props) {
  const { t, currentLanguage } = useI18n();
  const stage = useRef<HTMLDivElement>(null);
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [theme, setTheme] = useState(appearanceMode);
  const lastBoardTheme = useRef(theme);
  const followsAppearance = useRef(true);
  const revision = useSyncExternalStore(model.subscribe, model.getRevision);
  const notes = useMemo(() => model.getNotes(), [model, revision]);
  const initialData = useMemo(() => ({
    scrollToContent: true,
    elements: projectBoardElements(model, []),
    files: model.getDrawingFiles(),
    appState: { viewBackgroundColor: model.getBackgroundColor() },
  }), [model]);
  useHandleLibrary({ excalidrawAPI: api, adapter: libraryAdapter });
  const scene = useBoardDrawingScene(api, model, revision, stage);
  const wasEmpty = useRef(!model.getNotes().length && !model.getDrawingCount());
  useLayoutEffect(() => {
    if (!api) return;
    const empty = !notes.length && !model.getDrawingCount();
    const firstDiagram = wasEmpty.current && !empty && (notes.length > 1 || model.getDrawingCount() > 1);
    wasEmpty.current = empty;
    if (firstDiagram) requestAnimationFrame(() => api.scrollToContent(api.getSceneElements(), { fitToViewport: true, viewportZoomFactor: 0.68, maxZoom: 1 }));
  }, [api, revision, model, notes]);
  // Keep the same point at the center when the AI sidebar opens or closes.
  useLayoutEffect(() => {
    const stageNode = stage.current;
    if (!api || !stageNode) return;
    let { width, height } = stageNode.getBoundingClientRect();
    const resize = new ResizeObserver(([entry]) => {
      const next = entry.contentRect;
      if (width && height && next.width && next.height && (width !== next.width || height !== next.height)) {
        const state = api.getAppState();
        api.updateScene({ appState: {
          scrollX: state.scrollX + (next.width - width) / (2 * state.zoom.value),
          scrollY: state.scrollY + (next.height - height) / (2 * state.zoom.value),
        } });
      }
      width = next.width; height = next.height;
    });
    resize.observe(stageNode);
    return () => resize.disconnect();
  }, [api]);
  const onBeforeSceneReplace = useConfirmBoardReplacement(model, api, refreshBeforeReplace);
  useImperativeHandle(flushForExportRef, () => () => {
    stage.current?.querySelector<HTMLTextAreaElement>('textarea.excalidraw-wysiwyg')?.blur();
    scene?.saveDraft();
  }, [scene]);
  useImperativeHandle(visibleIdsRef, () => () => {
    if (!api) return [];
    const state = api.getAppState();
    const zoom = state.zoom.value;
    const view = { x: -state.scrollX, y: -state.scrollY, width: state.width / zoom, height: state.height / zoom };
    const ids = new Set<string>();
    for (const el of api.getSceneElements()) {
      if (el.isDeleted || !isBoardDrawingElement(el)) continue;
      const box = boundsOf([el]);
      if (!box || box.x > view.x + view.width || box.y > view.y + view.height || box.x + box.width < view.x || box.y + box.height < view.y) continue;
      const owner = isNoteCaption(el) ? el.customData?.crewNoteCaption : undefined;
      if (typeof owner === 'string') { if (model.getNote(owner)) ids.add(owner); continue; }
      if (el.type === 'text' && el.containerId) continue;
      ids.add(el.id);
    }
    return [...ids].sort();
  }, [api, model]);
  const [view, setView] = useState<View>(() => ({ scrollX: 0, scrollY: 0, zoom: 1, rects: new Map() }));
  const selectionChanged = useRef(onSelectionChange);
  selectionChanged.current = onSelectionChange;
  useEffect(() => { selectionChanged.current(selected); }, [selected]);
  useEffect(() => {
    const observer = new MutationObserver(() => {
      if (followsAppearance.current) setTheme(appearanceMode());
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-openbitfun-appearance-mode'] });
    return () => observer.disconnect();
  }, []);
  // The SDK dispatches toolbar, shortcut and command palette actions through the
  // same registry. All three must undo only this member's Yjs transactions.
  useLayoutEffect(() => {
    if (!api) return;
    for (const name of ['undo', 'redo'] as const) {
      const Icon = name === 'undo' ? Undo2 : Redo2;
      api.registerAction({
        name, label: `buttons.${name}`, icon: <Icon size={16} />, trackEvent: false,
        perform() {
          scene?.flush();
          model[name]();
          return false;
        },
        PanelComponent: ({ updateData }) => {
          const enabled = useSyncExternalStore(model.subscribe, () => name === 'undo' ? model.canUndo : model.canRedo);
          return <IconButton aria-label={t(`toolbar.${name}`)} title={t(`toolbar.${name}`)} disabled={!enabled}
            icon={<Icon size={16} />} onClick={() => updateData(null)} />;
        },
      });
    }
    api.refresh();
  }, [api, model, scene, t]);

  function onSceneChange(elements: readonly ExcalidrawElement[], state: AppState) {
    if (!state.isLoading && state.theme && state.theme !== lastBoardTheme.current) {
      lastBoardTheme.current = state.theme;
      followsAppearance.current = state.theme === appearanceMode();
      setTheme(state.theme);
    }
    scene?.schedule();
    const ids = new Set<string>();
    for (const el of elements) {
      if (el.isDeleted || !state.selectedElementIds[el.id] || !isBoardDrawingElement(el)) continue;
      const owner = isNoteCaption(el) ? el.customData?.crewNoteCaption : undefined;
      ids.add(owner && el.id === noteCaptionId(owner) && model.getNote(owner) ? owner : el.id);
    }
    const next = [...ids].sort();
    setSelected(previous => next.length === previous.length && previous.every((id, i) => id === next[i]) ? previous : next);
    const rects = new Map(elements.filter(el => isNoteShape(el) && !el.isDeleted).map(el => [el.id, geometry(el)]));
    setView(previous => previous.scrollX === state.scrollX && previous.scrollY === state.scrollY
      && previous.zoom === state.zoom.value && rects.size === previous.rects.size
      && Array.from(rects).every(([id, rect]) => sameRect(previous.rects.get(id), rect))
      ? previous : { scrollX: state.scrollX, scrollY: state.scrollY, zoom: state.zoom.value, rects });
  }

  function select(ids: string[]) {
    api?.updateScene({ appState: { selectedElementIds: Object.fromEntries(ids.map(id => [id, true])) }, captureUpdate: CaptureUpdateAction.NEVER });
  }

  function edit(id: string) {
    api?.setActiveTool({ type: 'selection' });
    select([id]);
    setEditing(id);
  }

  function add() {
    if (!api || !stage.current) return;
    const bounds = stage.current.getBoundingClientRect();
    const state = api.getAppState();
    const corner = viewportCoordsToSceneCoords({ clientX: bounds.left + Math.max(32, bounds.width / 2 - 104), clientY: bounds.top + Math.max(92, bounds.height / 2 - 68) }, state);
    const columns = Math.max(1, Math.floor((bounds.width - 32) / state.zoom.value / 224));
    let x = corner.x, y = corner.y;
    for (let slot = 1; notes.some(note => note.x < x + 208 && note.x + note.width + 8 > x
      && note.y < y + 144 && note.y + note.height + 8 > y); slot++) {
      x = corner.x + slot % columns * 224;
      y = corner.y + Math.floor(slot / columns) * 160;
    }
    const id = model.addNote('', x, y);
    scene?.flush();
    if ((y - corner.y + 136) * state.zoom.value > bounds.height - 100) {
      const element = api.getSceneElements().find(el => el.id === id);
      if (element) api.scrollToContent(element);
    }
    edit(id);
  }

  function keyDown(event: KeyboardEvent) {
    const shortcut = focusedBoardShortcut(event.nativeEvent);
    if (api && shortcut === 'palette') {
      const dialog = api.getAppState().openDialog;
      if (!dialog || dialog.name === 'commandPalette') {
        api.updateScene({ appState: { openDialog: dialog ? null : { name: 'commandPalette' } } });
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (event.nativeEvent.isComposing || (event.target instanceof HTMLElement &&
      event.target.closest('textarea, input, [contenteditable=true], [role=dialog]'))) return;
    if (api?.getAppState().viewModeEnabled) return;
    const key = event.key.toLowerCase();
    const command = event.ctrlKey || event.metaKey;
    if (shortcut === 'undo' || shortcut === 'redo') {
      scene?.flush();
      model[shortcut]();
    } else if (key === 'enter' && selected.length === 1 && model.getNote(selected[0]) && Object.keys(api?.getAppState().selectedElementIds ?? {}).length === 1) {
      edit(selected[0]);
    } else if (!command && !event.altKey && !event.shiftKey && key === 'n') {
      add();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  const noteById = useMemo(() => new Map(notes.map(note => [note.id, note])), [notes]);
  const editingNote = editing ? noteById.get(editing) : undefined;
  function body(note: BoardNote) {
    return <>{note.group && <small>{note.group}</small>}<span>{note.text || t('boardCanvas.placeholder')}</span></>;
  }
  return <div className="crew-board-canvas" data-testid="crew-board-canvas" data-board-drawing-count={model.getDrawingCount()}
    data-openbitfun-scene="crew-workspace" data-openbitfun-part="editor">
    <div ref={stage} className="crew-board-canvas__stage" data-crew-board-shortcuts onKeyDownCapture={keyDown}
      onDoubleClickCapture={event => {
        if (!api || !(event.target instanceof HTMLCanvasElement)) return;
        const state = api.getAppState();
        if (state.viewModeEnabled || state.activeTool.type !== 'selection') return;
        const p = viewportCoordsToSceneCoords(event, state);
        const hit = [...view.rects].reverse().find(([, r]) => p.x >= r.x && p.y >= r.y && p.x <= r.x + r.width && p.y <= r.y + r.height);
        if (!hit || !state.selectedElementIds[hit[0]]) return;
        event.preventDefault();
        event.stopPropagation();
        edit(hit[0]);
      }}>
      <Excalidraw excalidrawAPI={setApi} onChange={onSceneChange} initialData={initialData} theme={theme}
        UIOptions={{ onBeforeSceneReplace, canvasActions: { toggleTheme: true },
          extraToolShortcuts: [{ label: t('boardCanvas.add'), shortcuts: ['N'] }] }}
        handleKeyboardGlobally={false} langCode={currentLanguage === 'en-US' ? 'en' : currentLanguage}
        aiEnabled={false} showDeprecatedFonts
        renderEmbeddable={(element, state) => state.activeEmbeddable?.element.id === element.id && state.activeEmbeddable.state === 'active'
          ? null : <div className="crew-board-canvas__embed">{t('boardCanvas.activateEmbed')}</div>}
        renderTopRightUI={(_mobile, state) => state.viewModeEnabled ? null : <IconButton data-board-tool="note" aria-label={t('boardCanvas.add')}
          title={`${t('boardCanvas.add')} (N)`} icon={<StickyNote size={17} />} onClick={add} />}>
        <CrewBoardMainMenu />
      </Excalidraw>
      <div className="crew-board-canvas__notes">
        {editingNote && <div data-crew-board-note={editingNote.id} className="crew-board-canvas__note"
          style={stickyStyle(view.rects.get(editingNote.id) ?? editingNote, view)}>
          <textarea autoFocus aria-label={t('boardCanvas.edit')} value={editingNote.text}
            placeholder={t('boardCanvas.placeholder')} onChange={event => model.changeNotes([{ id: editingNote.id, text: event.target.value }], false)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Escape' || ((event.metaKey || event.ctrlKey) && event.key === 'Enter')) event.currentTarget.blur();
            }}
            onBlur={() => { model.finishTyping(); setEditing(null); }} />
        </div>}
        {preview.map(patch => {
          const original = noteById.get(patch.id);
          if (!original) return null;
          const next = { ...original, ...patch };
          return <div key={patch.id} className="crew-board-canvas__preview" data-crew-board-preview={patch.id}
            style={stickyStyle(next, view)}><small>{t('boardCanvas.preview')}</small>{body(next)}</div>;
        })}
        {previewCreates?.notes.map(note => <div key={note.id} className="crew-board-canvas__preview" data-crew-board-preview-new={note.id}
          style={stickyStyle(note, view)}><small>{t('boardCanvas.preview')}</small>{body({ ...note })}</div>)}
        {previewCreates?.drawings.length ? <DrawingPreview elements={previewCreates.drawings} view={view} model={model} /> : null}
      </div>
    </div>

  </div>;
}
