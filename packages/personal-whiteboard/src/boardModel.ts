import { newId } from './id';
import type { BoundElement, ExcalidrawElement, ExcalidrawTextElement } from '@excalidraw/excalidraw/element/types';
import type { BinaryFileData, BinaryFiles } from '@excalidraw/excalidraw/types';
import { diffChars } from 'diff';
import * as Y from 'yjs';
import type { DrawingChange } from './drawingEdits';
import type { AssistBoardElement } from './types';
import { sameSelectedDrawings } from './boardSelection';

export interface BoardNote {
  id: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  group?: string;
}

export interface BoardProposalOutcome {
  status: 'applied' | 'partial' | 'conflict' | 'alreadyApplied';
  applied: string[];
  skipped: string[];
}

/** New content from an AI proposal, already laid out by the client. */
export interface BoardProposalCreates {
  notes?: readonly { id: string; text: string; x: number; y: number; group?: string }[];
  drawings?: readonly ExcalidrawElement[];
  edits?: readonly DrawingChange[];
  mermaid?: AppliedMermaid;

}

export interface AppliedMermaid { sessionId: string; source: string; elementIds: string[]; recorded?: boolean }

export interface BoardNotePatch {
  id: string;
  text?: string;
  x?: number;
  y?: number;
  group?: string;
}

export type BoardGeometry = Pick<BoardNote, 'x' | 'y' | 'width' | 'height'>;
type NoteChange = BoardNotePatch & Partial<BoardGeometry>;

const ROWS = 'crew.board.notes';
const DRAWINGS = 'crew.board.elements';
// Legacy editors project only DRAWINGS. Keep newer element types in a separate
// collection so those editors can still edit their visible portion of the board.
const NATIVE_DRAWINGS = 'crew.board.nativeElements';
const FILES = 'crew.board.files';
const CANVAS = 'crew.board.canvas';
const FILE_CHUNK = 512 * 1024;
const nativeTypes = new Set(['image', 'iframe', 'embeddable', 'magicframe']);
const RECEIPTS = 'crew.board.applied';
const CREATED_NOTES = Symbol('crew-board-created-notes');
const CREATED_DRAWINGS = Symbol('crew-board-created-drawings');
interface CreatedNote { note: BoardNote; bindingIds: string[]; paper: NoteStyle; caption: NoteStyle }
const drawingTypes = new Set(['freedraw', 'text', 'line', 'arrow', 'rectangle', 'ellipse', 'diamond', 'frame']);

export function isBoardDrawingElement(element: Pick<ExcalidrawElement, 'type'>) {
  return drawingTypes.has(element.type) || nativeTypes.has(element.type);
}

function validDrawingRow(id: string, row: unknown) {
  if (!id || !(row instanceof Y.Map) || !isBoardDrawingElement({ type: row.get('type') })) return false;
  if (!['x', 'y', 'width', 'height', 'angle'].every(key => Number.isFinite(row.get(key)))) return false;
  const index = row.get('index');
  if (index !== null && typeof index !== 'string') return false;
  switch (row.get('type')) {
    case 'text':
      return row.get('text') instanceof Y.Text && row.get('originalText') instanceof Y.Text;
    case 'line':
    case 'arrow':
    case 'freedraw': {
      const points = row.get('points');
      return Array.isArray(points) && points.every(point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite));
    }
    default:
      return true;
  }
}

export function assertCrewBoardCompatible(doc: Y.Doc): void {
  try {
    if (doc.getMap('crew.board').get('schemaVersion') !== 1) throw new Error();
    for (const name of [DRAWINGS, NATIVE_DRAWINGS]) {
      for (const [id, row] of doc.getMap<unknown>(name)) if (!validDrawingRow(id, row)) throw new Error();
    }
    for (const [id, row] of doc.getMap<unknown>(FILES)) {
      if (!(row instanceof Y.Map) || !id || !(row.get('parts') instanceof Y.Array)
        || !Number.isSafeInteger(row.get('length')) || row.get('length') <= 0
        || typeof row.get('mimeType') !== 'string' || !Number.isFinite(row.get('created'))) throw new Error();
    }
    for (const [id, row] of doc.getMap<unknown>(ROWS)) {
      if (!id || !(row instanceof Y.Map)) throw new Error();
      const position = row.get('position'), size = row.get('size'), group = row.get('group');
      if (!(row.get('text') instanceof Y.Text)
        || !Array.isArray(position) || position.length !== 2 || !position.every(Number.isFinite)
        || !Array.isArray(size) || size.length !== 2 || !size.every(value => Number.isFinite(value) && value > 0)
        || (group !== undefined && typeof group !== 'string')) throw new Error();
    }
  } catch {
    throw new Error('crew_ws_newer_doc_schema');
  }
}

function readNote(id: string, row: Y.Map<unknown>): BoardNote {
  const [x, y] = row.get('position') as number[];
  const [width, height] = row.get('size') as number[];
  const group = row.get('group') as string | undefined;
  return { id, x, y, width, height, text: (row.get('text') as Y.Text).toString(), ...(group ? { group } : {}) };
}

/** Keep untouched character identities so simultaneous insertions and local undo work in Y.Text. */
function changeText(text: Y.Text, value: string) {
  const before = text.toString();
  // Compare whole Unicode scalars; Yjs uses UTF-16 offsets and cannot split a surrogate pair.
  const left = Array.from(before), right = Array.from(value);
  let prefix = 0, suffix = 0, start = 0, end = 0;
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) {
    start += left[prefix].length;
    prefix++;
  }
  while (prefix + suffix < left.length && prefix + suffix < right.length
    && left[left.length - 1 - suffix] === right[right.length - 1 - suffix]) {
    end += left[left.length - 1 - suffix].length;
    suffix++;
  }
  const removed = before.length - start - end;
  if (removed) text.delete(start, removed);
  const inserted = value.slice(start, value.length - end);
  if (inserted) text.insert(start, inserted);
}

/** Replay the draft's edits against characters that survived a peer update during local typing. */
function changeDrawingText(text: Y.Text, before: string, after: string) {
  const current = text.toString();
  if (before === current) {
    changeText(text, after);
    return;
  }
  let baseOffset = 0, currentOffset = 0;
  const positions: (number | undefined)[] = [];
  for (const part of diffChars(before, current)) {
    if (!part.added && !part.removed) {
      for (let i = 0; i < part.value.length; i++) positions[baseOffset + i] = currentOffset + i;
    }
    if (!part.added) baseOffset += part.value.length;
    if (!part.removed) currentOffset += part.value.length;
  }
  positions[before.length] = current.length;
  const edits: { offset: number; remove: number; insert: string }[] = [];
  baseOffset = 0;
  for (const part of diffChars(before, after)) {
    if (part.added) {
      let next = baseOffset;
      while (positions[next] === undefined) next++;
      edits.push({ offset: positions[next]!, insert: part.value, remove: 0 });
    } else {
      if (part.removed) {
        for (let i = 0; i < part.value.length; i++) {
          const offset = positions[baseOffset + i];
          if (offset === undefined) continue;
          const last = edits[edits.length - 1];
          if (last && last.remove && last.offset + last.remove === offset) last.remove++;
          else edits.push({ offset, remove: 1, insert: '' });
        }
      }
      baseOffset += part.value.length;
    }
  }
  for (const edit of edits.reverse()) {
    if (edit.remove) text.delete(edit.offset, edit.remove);
    else text.insert(edit.offset, edit.insert);
  }
}

function sameDrawingValue(a: unknown, b: unknown): boolean {
  return a === b || (a !== null && typeof a === 'object' && b !== null && typeof b === 'object'
    && JSON.stringify(a) === JSON.stringify(b));
}

// ID and existence live in the outer map. Derive reverse bindings from the forward references.
const derivedFields = new Set(['id', 'isDeleted', 'boundElements']);
const editorRevisions = new Set(['version', 'versionNonce', 'updated']);
function writeDrawing(row: Y.Map<unknown>, before: ExcalidrawElement | undefined, after: ExcalidrawElement) {
  if (before === after) return;
  const previous = before as Record<string, unknown> | undefined;
  const fields: Record<string, unknown> = after;
  const keys = [...new Set([...Object.keys(previous ?? {}), ...Object.keys(after)])]
    .filter(key => !derivedFields.has(key) && !sameDrawingValue(fields[key], previous?.[key]));
  if (before && keys.every(key => editorRevisions.has(key))) return;
  for (const key of keys) {
    const value = fields[key], oldValue = previous?.[key];
    if (after.type === 'text' && (key === 'text' || key === 'originalText') && typeof value === 'string') {
      if (typeof oldValue === 'string') changeDrawingText(row.get(key) as Y.Text, oldValue, value);
      else row.set(key, new Y.Text(value));
    } else if (value === undefined) {
      row.delete(key);
    } else {
      // The editor may mutate point arrays in place, even after firing onChange.
      row.set(key, typeof value === 'object' && value !== null ? JSON.parse(JSON.stringify(value)) : value);
    }
  }
}

const paperStyleKeys = ['index', 'angle', 'groupIds', 'frameId', 'fillStyle', 'backgroundColor', 'strokeColor',
  'strokeStyle', 'strokeWidth', 'roughness', 'roundness', 'opacity', 'locked', 'link', 'seed'] as const;
const captionStyleKeys = [...paperStyleKeys, 'fontFamily', 'fontSize', 'lineHeight', 'textAlign', 'verticalAlign'] as const;
type NoteStyle = Partial<Pick<ExcalidrawTextElement, typeof captionStyleKeys[number]>>;

function isInlineImage(url: string) {
  return typeof url === 'string' && /^data:(?:image\/[a-z0-9.+-]+|application\/octet-stream)[;,]/i.test(url);
}

function validPatch(patch: BoardNotePatch) {
  return typeof patch.id === 'string'
    && (patch.text === undefined || typeof patch.text === 'string')
    && (patch.group === undefined || typeof patch.group === 'string')
    && (patch.x === undefined || Number.isFinite(patch.x))
    && (patch.y === undefined || Number.isFinite(patch.y));
}

export function sameBoardNote(a: BoardNote, b: BoardNote) {
  return a.id === b.id && a.text === b.text && a.x === b.x && a.y === b.y
    && a.width === b.width && a.height === b.height && a.group === b.group;
}

export class CrewBoardModel {
  private readonly rows: Y.Map<Y.Map<unknown>>;
  private readonly drawings: Y.Map<Y.Map<unknown>>;
  private readonly nativeDrawings: Y.Map<Y.Map<unknown>>;
  private readonly files: Y.Map<Y.Map<unknown>>;
  private readonly canvas: Y.Map<string>;
  private readonly fileCache = new WeakMap<Y.Map<unknown>, BinaryFileData>();
  private readonly receipts: Y.Map<boolean | { memberId?: string; displayName?: string; mermaid?: AppliedMermaid }>;
  private readonly local = Symbol('crew-board-local');
  private readonly history: Y.UndoManager;
  private readonly listeners = new Set<() => void>();
  private revision = 0;
  private createdInGesture: { drawings: Set<string>; notes: Set<string> } | undefined;

  constructor(private readonly doc: Y.Doc) {
    this.rows = doc.getMap(ROWS);
    this.drawings = doc.getMap(DRAWINGS);
    this.nativeDrawings = doc.getMap(NATIVE_DRAWINGS);
    this.files = doc.getMap(FILES);
    this.canvas = doc.getMap(CANVAS);
    this.receipts = doc.getMap(RECEIPTS);
    this.history = new Y.UndoManager([this.rows, this.drawings, this.nativeDrawings, this.canvas], { trackedOrigins: new Set([this.local]) });
    doc.on('afterTransaction', this.afterTransaction);
  }

  private afterTransaction = (transaction: Y.Transaction) => {
    if (transaction.changed.size) this.notify();
  };

  private notify() {
    this.revision++;
    for (const listener of this.listeners) listener();
  }

  getRevision = () => this.revision;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getNotes(): BoardNote[] {
    return Array.from(this.rows, ([id, row]) => readNote(id, row)).sort((a, b) => a.id.localeCompare(b.id));
  }

  getNote(id: string): BoardNote | undefined {
    const row = this.rows.get(id);
    return row && readNote(id, row);
  }

  getDrawingCount(): number { return this.drawings.size + this.nativeDrawings.size; }

  getBackgroundColor(): string { return this.canvas.get('viewBackgroundColor') ?? 'transparent'; }
  setBackgroundColor(color: string) {
    if (color !== this.getBackgroundColor()) this.changeScene(() => this.canvas.set('viewBackgroundColor', color));
  }

  private drawingRow(id: string) { return this.drawings.get(id) ?? this.nativeDrawings.get(id); }

  getDrawingFiles(elements: readonly ExcalidrawElement[] = this.getDrawingElements()): BinaryFiles {
    const files: BinaryFiles = Object.create(null);
    for (const el of elements) {
      if (el.isDeleted || el.type !== 'image' || !el.fileId || files[el.fileId]) continue;
      const row = this.files.get(el.fileId);
      if (!row) continue;
      let file = this.fileCache.get(row);
      if (!file) {
        const dataURL = (row.get('parts') as Y.Array<string>).toArray().join('');
        if (dataURL.length !== row.get('length') || !isInlineImage(dataURL)) continue;
        file = { id: el.fileId, dataURL, mimeType: row.get('mimeType'), created: row.get('created'),
          version: row.get('version') } as BinaryFileData;
        this.fileCache.set(row, file);
      }
      files[el.fileId] = file;
    }
    return files;
  }

  // Store only referenced image bytes. Splitting the data into independent Yjs
  // updates also allows an imported scene with many images to cross the shared
  // record size limit. Incomplete rows are never passed to the renderer.
  saveDrawingFiles(elements: readonly ExcalidrawElement[], files: BinaryFiles) {
    for (const el of elements) {
      if (el.isDeleted || el.type !== 'image' || !el.fileId) continue;
      const file = files[el.fileId];
      if (!file || !isInlineImage(file.dataURL)) continue;
      const current = this.files.get(el.fileId);
      if (current && (Number(current.get('version')) || 1) >= (file.version ?? 1)) continue;
      const row = new Y.Map<unknown>();
      const parts = new Y.Array<string>();
      row.set('parts', parts);
      row.set('length', file.dataURL.length);
      row.set('created', file.created);
      row.set('mimeType', file.mimeType);
      row.set('version', file.version ?? 1);
      this.doc.transact(() => {
        this.files.set(file.id, row);
        parts.push([file.dataURL.slice(0, FILE_CHUNK)]);
      }, this.local);
      for (let start = FILE_CHUNK; start < file.dataURL.length; start += FILE_CHUNK) {
        this.doc.transact(() => parts.push([file.dataURL.slice(start, start + FILE_CHUNK)]), this.local);
      }
      this.fileCache.set(row, file);
    }
  }

  editNoteCaption(id: string, before: string, group: string | undefined, caption: string) {
    const row = this.rows.get(id);
    if (!row) return;
    const prefix = group ? `${group}\n` : '';
    let next = caption;
    if (group && caption === group) next = '';
    else if (caption.startsWith(prefix)) next = caption.slice(prefix.length);
    else if (group === row.get('group')) row.set('group', '');
    changeDrawingText(row.get('text') as Y.Text, before, next);
  }

  getNoteStyle(id: string, part: 'paper' | 'caption'): NoteStyle {
    const row = this.rows.get(id);
    if (!row) return {};
    const nested = row.get(part);
    const keys = part === 'paper' ? paperStyleKeys : captionStyleKeys;
    return Object.fromEntries(keys.flatMap(key => {
      const field = `${part}.${key}`;
      if (row.has(field)) return [[key, row.get(field)]];
      return nested instanceof Y.Map && nested.has(key) ? [[key, nested.get(key)]] : [];
    }));
  }

  updateNoteStyle(id: string, part: 'paper' | 'caption', before: ExcalidrawElement | undefined, after: ExcalidrawElement, reordered: boolean) {
    const row = this.rows.get(id);
    if (!row) return;
    const styles = part === 'paper' ? paperStyleKeys : captionStyleKeys;
    const nested = row.get(part);
    for (const key of styles) {
      // The note row already exists on all replicas. Using it directly avoids
      // concurrent first edits installing competing child maps on older notes.
      const field = `${part}.${key}`;
      const useNested = nested instanceof Y.Map && !row.has(field);
      const saved: Y.Map<unknown> = useNested ? nested : row;
      const storedKey = useNested ? key : field;
      const value = (after as Record<string, unknown>)[key];
      // A legacy note initially has no index. Capture its SDK-assigned index
      // when another item moves around it so reopening keeps the same order.
      const old = reordered && key === 'index' ? saved.get(storedKey) : before?.[key as keyof ExcalidrawElement];
      if (sameDrawingValue(value, old)) continue;
      if (value === undefined) {
        saved.delete(storedKey);
        if (!useNested && nested instanceof Y.Map) nested.delete(key);
      } else saved.set(storedKey, structuredClone(value));
    }
  }

  private noteBindingIds(id: string): string[] {
    const ids: string[] = [];
    for (const [drawingId, row] of this.drawings) {
      const start = row.get('startBinding') as { elementId: string } | null;
      const end = row.get('endBinding') as { elementId: string } | null;
      if ((row.get('type') === 'arrow' && (start?.elementId === id || end?.elementId === id))
        || (row.get('type') === 'text' && row.get('containerId') === id)) ids.push(drawingId);
    }
    return ids.sort();
  }

  getDrawingElements(): ExcalidrawElement[] {
    const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
    const rows = Array.from([...this.drawings, ...this.nativeDrawings], ([id, row]) => ({ id, fields: structuredClone(row.toJSON()) }));
    rows.sort((a, b) => compare(a.fields.index ?? '', b.fields.index ?? '') || compare(a.id, b.id));
    const byTarget = new Map<string, BoundElement[]>();
    const targetType = (id: string) => this.rows.has(id) ? 'rectangle' : this.drawingRow(id)?.get('type');
    const textOwners = new Map<string, string>();
    // Excalidraw supports one bound label per container. Concurrent labels stay independently editable.
    for (const { fields, id } of rows) {
      if (fields.type !== 'text' || !fields.containerId) continue;
      const target = fields.containerId, type = targetType(target);
      if (!textOwners.has(target) && (type === 'arrow' || type === 'rectangle' || type === 'diamond' || type === 'ellipse')) {
        textOwners.set(target, id);
      } else {
        fields.containerId = null;
      }
    }
    const boundText = new Set(textOwners.values());
    for (const { id, fields } of rows) {
      const targets = new Set<string>();
      if (fields.type === 'arrow') {
        for (const key of ['startBinding', 'endBinding']) {
          const target = fields[key]?.elementId;
          const type = target && targetType(target);
          if (type === 'rectangle' || type === 'diamond' || type === 'ellipse' || type === 'frame' || nativeTypes.has(type)
            || (type === 'text' && !boundText.has(target))) targets.add(target);
          else fields[key] = null;
        }
      } else if (fields.type === 'line') {
        fields.startBinding = fields.endBinding = null;
      } else if (fields.type === 'text' && fields.containerId) {
        targets.add(fields.containerId);
      }
      if (fields.frameId) {
        const type = targetType(fields.frameId);
        if (type !== 'frame' && type !== 'magicframe') fields.frameId = null;
      }
      for (const target of targets) {
        const list = byTarget.get(target) ?? [];
        list.push({ id, type: fields.type === 'text' ? 'text' : 'arrow' });
        byTarget.set(target, list);
      }
    }
    return rows.map(({ id, fields }) => {
      const bound = byTarget.get(id);
      return { ...fields, id, isDeleted: false, boundElements: bound?.sort((a, b) => compare(a.id, b.id)) ?? null } as ExcalidrawElement;
    });
  }

  /** Group changes to native elements and Crew notes from one editor action. */
  changeScene(change: () => void) {
    if (this.createdInGesture) { change(); return; }
    const created = { drawings: new Set<string>(), notes: new Set<string>() };
    this.createdInGesture = created;
    this.history.stopCapturing();
    try {
      this.doc.transact(change, this.local);
      const stack = this.history.undoStack;
      const step = stack[stack.length - 1];
      if (step && created.drawings.size) {
        const snapshots = this.getDrawingElements().filter(element => created.drawings.has(element.id));
        step.meta.set(CREATED_DRAWINGS, snapshots);
      }
      if (step && created.notes.size) {
        const notes = this.getNotes().filter(note => created.notes.has(note.id));
        step.meta.set(CREATED_NOTES, notes.map(note => ({
          note, bindingIds: this.noteBindingIds(note.id), paper: this.getNoteStyle(note.id, 'paper'), caption: this.getNoteStyle(note.id, 'caption'),
        })));
      }
    } finally {
      this.createdInGesture = undefined;
      this.history.stopCapturing();
    }
  }

  /** Apply only fields edited relative to the gesture's baseline, even if peers have advanced the scene. */
  commitDrawingChanges(before: readonly ExcalidrawElement[], after: readonly ExcalidrawElement[]) {
    const previous = new Map(before.filter(el => !el.isDeleted && isBoardDrawingElement(el)).map(el => [el.id, el]));
    this.changeScene(() => {
      for (const element of after) {
        if (element.isDeleted || !isBoardDrawingElement(element)) continue;
        const old = previous.get(element.id);
        previous.delete(element.id);
        const collection = nativeTypes.has(element.type) ? this.nativeDrawings : this.drawings;
        const row = collection.get(element.id);
        if (old && row) writeDrawing(row, old, element);
        else if (!old && !row) {
          const newRow = new Y.Map<unknown>();
          writeDrawing(newRow, undefined, element);
          collection.set(element.id, newRow);
          this.createdInGesture!.drawings.add(element.id);
        }
      }
      // These IDs were on this replica's canvas at gesture start. Remote additions stay intact.
      for (const [id, old] of previous) (nativeTypes.has(old.type) ? this.nativeDrawings : this.drawings).delete(id);
    });
  }

  addNote(text: string, x: number, y: number, id: string = newId()): string {
    this.changeScene(() => {
      const row = new Y.Map<unknown>();
      row.set('position', [x, y]);
      row.set('size', [200, 136]);
      row.set('text', new Y.Text(text));
      this.rows.set(id, row);
      this.createdInGesture!.notes.add(id);
    });
    return id;
  }

  private patch(patch: NoteChange) {
    const row = this.rows.get(patch.id);
    if (!row) return;
    const current = readNote(patch.id, row);
    if ((patch.x !== undefined && patch.x !== current.x) || (patch.y !== undefined && patch.y !== current.y)) {
      row.set('position', [patch.x ?? current.x, patch.y ?? current.y]);
    }
    if ((patch.width !== undefined && patch.width !== current.width) || (patch.height !== undefined && patch.height !== current.height)) {
      row.set('size', [patch.width ?? current.width, patch.height ?? current.height]);
    }
    if (patch.text !== undefined && patch.text !== current.text) changeText(row.get('text') as Y.Text, patch.text);
    if (patch.group !== undefined && patch.group !== (current.group ?? '')) row.set('group', patch.group);
  }

  /** A drag, resize or multi-selection move is one local undo step. Typing coalesces naturally. */
  changeNotes(patches: readonly NoteChange[], gesture = true) {
    if (gesture) this.history.stopCapturing();
    this.doc.transact(() => patches.forEach(patch => this.patch(patch)), this.local);
    if (gesture) this.history.stopCapturing();
  }

  finishTyping() { this.history.stopCapturing(); }

  deleteNotes(ids: readonly string[]) {
    this.history.stopCapturing();
    this.doc.transact(() => ids.forEach(id => this.rows.delete(id)), this.local);
    this.history.stopCapturing();
  }

  appliedMermaid() {
    return [...this.receipts.entries()].flatMap(([turnId, receipt]) =>
      typeof receipt === 'object' && receipt.mermaid ? [{turnId, ...receipt.mermaid}] : []);
  }

  markMermaidRecorded(id: string) {
    const receipt = this.receipts.get(id);
    if (typeof receipt === 'object' && receipt.mermaid && !receipt.mermaid.recorded) {
      this.receipts.set(id, {...receipt, mermaid: {...receipt.mermaid, recorded: true}});
    }
  }

  hasAppliedProposal(id: string) { return this.receipts.has(id); }

  /**
   * Apply the accepted part of a private AI proposal as one shared, personally
   * undoable step. Each edit is checked against the note it was based on: a
   * note a teammate changed meanwhile is skipped, the rest still apply. A
   * change to selected drawings invalidates the whole basis and rejects it.
   */
  applyProposal(proposalId: string, expected: readonly BoardNote[], changes: readonly BoardNotePatch[], source?: { memberId: string; displayName: string }, expectedDrawings?: readonly AssistBoardElement[], creates?: BoardProposalCreates): BoardProposalOutcome {
    if (this.hasAppliedProposal(proposalId)) return { status: 'alreadyApplied', applied: [], skipped: [] };
    const basis = new Map(expected.map(note => [note.id, note]));
    const edits = creates?.edits ?? [];
    const newNotes = creates?.notes ?? [];
    const newDrawings = (creates?.drawings ?? []).filter(element => !element.isDeleted && isBoardDrawingElement(element));
    if (!proposalId || (!changes.length && !newNotes.length && !newDrawings.length && !edits.length) || new Set(changes.map(change => change.id)).size !== changes.length
      || changes.some(change => !basis.has(change.id) || !validPatch(change))
      || newNotes.some(note => !note.id || this.rows.has(note.id) || !Number.isFinite(note.x) || !Number.isFinite(note.y))
      || newDrawings.some(element => !!this.drawingRow(element.id))) return { status: 'conflict', applied: [], skipped: [] };
    if (expectedDrawings && !sameSelectedDrawings(this, expectedDrawings, expected.filter(note => !!this.getNote(note.id)))) {
      return { status: 'conflict', applied: [], skipped: changes.map(change => change.id) };
    }
    const fresh = changes.filter(change => {
      const current = this.getNote(change.id);
      return !!current && sameBoardNote(basis.get(change.id)!, current);
    });
    const skipped = changes.filter(change => !fresh.includes(change)).map(change => change.id);
    if (!fresh.length && !newNotes.length && !newDrawings.length && !edits.length) return { status: 'conflict', applied: [], skipped };
    // A new arrow may point at a note or shape a teammate removed meanwhile; drop only that arrow.
    const created = new Set([...newNotes.map(note => note.id), ...newDrawings.map(element => element.id)]);
    const present = (id: string) => created.has(id) || !!this.getNote(id) || !!this.drawingRow(id);
    const drawings = newDrawings.filter(element => element.type !== 'arrow'
      || [element.startBinding?.elementId, element.endBinding?.elementId].every(id => !id || present(id)));
    const kept = new Set(drawings.map(element => element.id));
    const labels = drawings.filter(element => element.type !== 'text' || !element.containerId || kept.has(element.containerId)
      || present(element.containerId));
    this.changeScene(() => {
      for (const change of fresh) this.patch(change);
      for (const note of newNotes) {
        this.addNote(note.text, note.x, note.y, note.id);
        if (note.group) this.patch({ id: note.id, group: note.group });
      }
      for (const edit of edits) this.commitDrawingChanges(edit.before, edit.after);
      if (labels.length) this.commitDrawingChanges([], labels);
      const mermaid = creates?.mermaid;
      const appliedIds = new Set(labels.map(element => element.id));
      this.receipts.set(proposalId, mermaid && mermaid.elementIds.every(id => appliedIds.has(id))
        ? {...source, mermaid} : source ?? true);
    });
    return {
      status: skipped.length ? 'partial' : 'applied',
      applied: [...fresh.map(change => change.id), ...edits.map(change => change.edit.id), ...newNotes.map(note => note.id), ...labels.map(element => element.id)],
      skipped,
    };
  }

  get canUndo() { return this.history.canUndo(); }
  get canRedo() { return this.history.canRedo(); }
  undo() { this.applyHistoryStep('undo'); }
  redo() { this.applyHistoryStep('redo'); }

  private applyHistoryStep(direction: 'undo' | 'redo') {
    const stackKey = direction === 'undo' ? 'undoStack' : 'redoStack';
    const otherKey = direction === 'undo' ? 'redoStack' : 'undoStack';
    const earlier = this.history[stackKey];
    const step = earlier.pop();
    if (!step) return;
    const createdNotes = step.meta.get(CREATED_NOTES) as CreatedNote[] | undefined;
    const createdDrawings = step.meta.get(CREATED_DRAWINGS) as ExcalidrawElement[] | undefined;
    if (direction === 'undo' && createdDrawings?.length) {
      const scene = new Map(this.getDrawingElements().map(element => [element.id, element]));
      if (createdDrawings.some(element => scene.has(element.id) && !sameDrawingValue(element, scene.get(element.id)))) {
        this.notify();
        return;
      }
    }
    // Undoing a creation must not remove a teammate's surviving edits to that note.
    if (direction === 'undo' && createdNotes?.some(({ note, bindingIds, paper, caption }) => {
      const current = this.getNote(note.id);
      return current && (!sameBoardNote(note, current) || !sameDrawingValue(bindingIds, this.noteBindingIds(note.id))
        || !sameDrawingValue(paper, this.getNoteStyle(note.id, 'paper')) || !sameDrawingValue(caption, this.getNoteStyle(note.id, 'caption')));
    })) {
      this.notify();
      return;
    }
    // Yjs normally skips obsolete entries until it finds a live one. Expose only
    // this gesture to it so one click cannot also undo an earlier creation.
    this.history[stackKey] = [step];
    try {
      const applied = this.history[direction]();
      const others = this.history[otherKey];
      if (applied && createdNotes && others.length) others[others.length - 1].meta.set(CREATED_NOTES, createdNotes);
      if (applied && createdDrawings && others.length) others[others.length - 1].meta.set(CREATED_DRAWINGS, createdDrawings);
    } finally {
      this.history[stackKey] = earlier;
      this.notify();
    }
  }
  destroy() {
    this.doc.off('afterTransaction', this.afterTransaction);
    this.history.destroy();
    this.listeners.clear();
  }
}
