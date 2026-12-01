import { boardWorkspace } from './assistant';
import { newId } from './id';
import * as Y from 'yjs';
import { assertCrewBoardCompatible, CrewBoardModel } from './boardModel';
import { arrowElements } from './boardCompose';

export interface BoardEntry { id: string; title: string }
interface Index { version: 2; boards: BoardEntry[] }
interface OldNode { id: string; label: string; children: OldNode[] }
const indexKey = 'whiteboard.index';
const boardKey = (id: string) => 'whiteboard.scene.' + id;
function encode(doc: Y.Doc) {
  const bytes = Y.encodeStateAsUpdate(doc);
  let raw = '';
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { version: 2, update: btoa(raw) };
}
function decode(value: unknown) {
  const record = value as ReturnType<typeof encode> | null;
  if (record?.version !== 2 || typeof record.update !== 'string') throw new Error('Invalid whiteboard scene');
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Uint8Array.from(atob(record.update), c => c.charCodeAt(0)));
  assertCrewBoardCompatible(doc);
  return doc;
}
function newDoc() {
  const doc = new Y.Doc();
  doc.getMap('crew.board').set('schemaVersion', 1);
  return doc;
}
async function createScene(id: string, tree?: OldNode) {
  const doc = newDoc();
  const model = new CrewBoardModel(doc);
  try {
    if (tree) {
      const edges = [];
      const stack = [{ node: tree, depth: 0 }];
      let row = 0;
      while (stack.length) {
        const { node, depth } = stack.pop()!;
        model.addNote(node.label, 70 + depth * 260, 86 + row * 166, node.id);
        if (node.children.length === 0) row++;
        for (const child of node.children) edges.push({ key: child.id, from: node.id, to: child.id });
        for (const child of [...node.children].reverse()) stack.push({ node: child, depth: depth + 1 });
      }
      model.commitDrawingChanges([], arrowElements(edges, id => model.getNote(id)));
    }
    await window.app.storage.set(boardKey(id), encode(doc));
  } finally { model.destroy(); doc.destroy(); }
}
export async function loadBoards(): Promise<BoardEntry[]> {
  const stored: Index | null = await window.app.storage.get(indexKey);
  if (stored !== null) {
    if (stored.version !== 2 || !Array.isArray(stored.boards) || !stored.boards.length ||
        !stored.boards.every(board => typeof board?.id === 'string' && typeof board.title === 'string')) throw new Error('Invalid whiteboard index');
    return stored.boards;
  }
  const old = await window.app.storage.get('mind-maps');
  let boards: BoardEntry[];
  if (old === null) {
    boards = [{ id: newId(), title: '' }];
    await createScene(boards[0].id);
  } else {
    if (old.version !== 1 || !Array.isArray(old.maps) || !old.maps.length) throw new Error('Unknown mind map format');
    const seen = new Set<string>(), pending = [...old.maps];
    while (pending.length) {
      const node = pending.pop();
      if (!node || typeof node.id !== 'string' || !node.id || seen.has(node.id) ||
          typeof node.label !== 'string' || !Array.isArray(node.children)) throw new Error('Invalid mind map');
      seen.add(node.id); pending.push(...node.children);
    }
    boards = old.maps.map((node: OldNode) => ({ id: node.id, title: node.label }));
    for (const tree of old.maps) await createScene(tree.id, tree);
  }
  await window.app.storage.set(indexKey, { version: 2, boards });
  return boards;
}
export async function updateBoard(id: string | null, title: string) {
  const boards = await loadBoards();
  const entry = { id: id ?? newId(), title };
  if (!id) await createScene(entry.id);
  const next = id ? boards.map(b => b.id === id ? entry : b) : [...boards, entry];
  await window.app.storage.set(indexKey, { version: 2, boards: next });
  return { next, entry };
}
export async function openBoard(id: string) {
  const key = boardKey(id);
  let lastSaved = await window.app.storage.get(key);
  const doc = decode(lastSaved);
  const model = new CrewBoardModel(doc);
  let dirty = false, status: 'saved' | 'saving' | 'error' = 'saved';
  let writing: Promise<void> | undefined;
  const listeners = new Set<() => void>();
  function report(next: typeof status) { status = next; listeners.forEach(fn => fn()); }
  async function refresh() {
    const value = await window.app.storage.get(key);
    if (value?.version === 2 && value.update === lastSaved.update) return;
    // Validate the external revision in isolation before touching the open board.
    const incoming = decode(value);
    try { Y.applyUpdate(doc, Y.encodeStateAsUpdate(incoming), 'storage'); }
    finally { incoming.destroy(); }
    lastSaved = value;
  }
  function flush(): Promise<void> {
    if (writing) return writing;
    if (!dirty) return Promise.resolve();
    writing = (async () => {
      report('saving');
      while (dirty) {
        dirty = false;
        await refresh();
        const next = encode(doc);
        await window.app.storage.set(key, next);
        lastSaved = next;
      }
      report('saved');
    })().catch(error => { dirty = true; report('error'); throw error; }).finally(() => { writing = undefined; });
    return writing;
  }
  const changed = (_update: Uint8Array, origin: unknown) => {
    if (origin === 'storage') return;
    dirty = true; void flush().catch(() => {});
  };
  doc.on('update', changed);
  let recording: Promise<void> | undefined;
  function recordMermaid(): Promise<void> {
    if (recording) return recording;
    recording = (async () => {
      for (;;) {
        await flush();
        const pending = model.appliedMermaid().find(diagram => !diagram.recorded);
        if (!pending) return;
        const {turnId, sessionId, source} = pending;
        const write = window.app.agent?.whiteboardSession;
        if (!write) throw new Error('unsupported_whiteboard_agent');
        await write({action: 'recordMermaid', appDataWorkspace: boardWorkspace(id), sessionId, turnId, source});
        model.markMermaidRecorded(turnId);
      }
    })().finally(() => { recording = undefined; });
    return recording;
  }
  return { id, model, flush, refresh, recordMermaid, status: () => status, subscribe(fn: () => void) {
    listeners.add(fn); return () => { listeners.delete(fn); };
  }, close() { doc.off('update', changed); model.destroy(); doc.destroy(); listeners.clear(); } };
}
