import { assistant } from './assistant';
import { selectBoardObjects } from './boardSelection';
import { editFormat } from './drawingEdits';
import { newId } from './id';
import type { CrewBoardModel } from './boardModel';
import type { AssistContext } from './types';

interface View {
  id: string;
  title: string;
  model: CrewBoardModel;
  selection(): readonly string[];
  sync(): Promise<void>;
  showPanel(): void;
}

export function exposeBoard(view: View) {
  let active = true;
  const sdk = window.app.agent;
  if (!sdk?.expose) return;
  const instance = newId();
  const revision = () => instance + '/' + view.model.getRevision();
  const ready = async () => {
    if (!active) throw new Error('Whiteboard view is closed');
    await view.sync();
    if (!active) throw new Error('Whiteboard view has changed');
  };
  function scope() {
    const notes = view.model.getNotes(), drawings = view.model.getDrawingElements();
    const selection = view.selection();
    const ids = new Set(selection.length ? selection : [...notes, ...drawings].map(el => el.id));
    for (const el of drawings) if (el.type === 'text' && el.containerId && ids.has(el.containerId)) ids.add(el.id);
    return { notes, drawings, ids, scope: selection.length ? 'selection' as const : 'board' as const };
  }
  async function read(offset = 0, objectId?: string) {
    await ready();
    const { notes, drawings, ids, scope: mode } = scope();
    const inScope = [...notes, ...drawings].filter(el => ids.has(el.id));
    if (objectId !== undefined) {
      const el = inScope.find(object => object.id === objectId);
      if (!el) throw new Error('Object is outside the observed scope');
      const text = !('type' in el) ? el.text : el.type === 'text' ? el.originalText : undefined;
      if (text === undefined) throw new Error('Read the bound label ID to get its text');
      const part = text.slice(offset, offset + 2048);
      return { boardId: view.id, revision: revision(), id: el.id, text: part, textLength: text.length,
        nextOffset: offset + part.length < text.length ? offset + part.length : null };
    }
    const objects = inScope.slice(offset, offset + 16).map(el => {
      if (!('type' in el)) return { id: el.id, type: 'note', text: el.text.slice(0, 160), textLength: el.text.length };
      return { id: el.id, type: el.type, x: el.x, y: el.y,
        ...(el.type === 'text' ? { text: el.originalText.slice(0, 160), textLength: el.originalText.length, containerId: ids.has(el.containerId ?? '') ? el.containerId : undefined } : {}),
        ...(el.type === 'arrow' ? { from: ids.has(el.startBinding?.elementId ?? '') ? el.startBinding?.elementId : undefined,
          to: ids.has(el.endBinding?.elementId ?? '') ? el.endBinding?.elementId : undefined } : {}) };
    });
    return { boardId: view.id, revision: revision(), scope: mode, objects, nextOffset: offset + objects.length < inScope.length ? offset + objects.length : null,
      read: 'Use read_board with offset for the next page, or id and offset to read the full text of a note or label.',
      edit: 'edit_board takes boardId, revision, requestId, summary and ' + editFormat + ' User reviews the proposal in Whiteboard AI.' };
  }
  sdk.expose({ observe: read, actions: ['read_board', 'edit_board'], async act(action) {
    if (!action || typeof action !== 'object') throw new Error('Expected a board action');
    if (action.type === 'read_board') {
      const offset = action.offset ?? 0;
      if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid page offset');
      if (action.id !== undefined && typeof action.id !== 'string') throw new Error('Invalid object ID');
      return read(offset, action.id);
    }
    if (action.type !== 'edit_board' || action.boardId !== view.id || typeof action.requestId !== 'string' || !action.requestId.trim()
      || typeof action.summary !== 'string' || !action.summary.trim() || !Array.isArray(action.edits) || !action.edits.length) throw new Error('Invalid edit_board request');
    await ready();
    const id = 'agent/' + action.requestId;
    if (view.model.hasAppliedProposal(id)) return { status: 'already_applied', proposalId: id };
    if (action.revision !== revision()) throw new Error('Board changed. Read the board again');
    const { ids, drawings, scope: mode } = scope();
    const touched = new Set<string>();
    for (const edit of action.edits) {
      if (!edit || typeof edit.id !== 'string' || !ids.has(edit.id)) throw new Error('Edit target is outside the observed scope');
      touched.add(edit.id);
      const el = drawings.find(el => el.id === edit.id);
      if (el?.type === 'arrow' && ('from' in edit || 'to' in edit)) {
        for (const target of [edit.from ?? el.startBinding?.elementId, edit.to ?? el.endBinding?.elementId]) {
          if (!ids.has(target)) throw new Error('Arrow endpoint is outside the observed scope');
          touched.add(target);
        }
      }
    }
    const snapshot = selectBoardObjects(view.model, [...touched]);
    const context: AssistContext = { documentId: view.id, title: view.title, selectedNotes: snapshot.notes,
      boardSelection: { version: 1, elements: snapshot.elements, imageDataUrl: '' }, boardRequest: { version: 1, scope: mode } };
    await assistant.propose(context, id, action.summary, action.edits);
    if (active) view.showPanel();
    return { status: 'awaiting_confirmation', proposalId: id };
  } });
  return () => { active = false; };
}
