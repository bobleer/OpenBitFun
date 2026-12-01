import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { AssistBoardElement, AssistContext, DrawingEdit } from './types';
import { sameBoardNote, type BoardNote, type CrewBoardModel } from './boardModel';

function drawingContext(element: ExcalidrawElement, selection: ReadonlySet<string>): AssistBoardElement {
  const { id, type, x, y, width, height, angle, version, versionNonce, groupIds, strokeColor, backgroundColor } = element;
  const context: AssistBoardElement = {
    id, type, x, y, width, height, angle, version, versionNonce,
    groupIds: [...(groupIds ?? [])], strokeColor, backgroundColor,
  };
  if (type === 'text') {
    context.text = element.originalText;
    if (element.containerId && selection.has(element.containerId)) context.containerId = element.containerId;
  }
  if (element.frameId && selection.has(element.frameId)) context.frameId = element.frameId;
  if (type === 'line' || type === 'arrow' || type === 'freedraw') {
    context.points = element.points.map(([px, py]) => [px, py] as const);
  }
  if (type === 'arrow' || type === 'line') {
    if (element.startArrowhead) context.startArrowhead = element.startArrowhead;
    if (element.endArrowhead) context.endArrowhead = element.endArrowhead;
    for (const end of ['start', 'end'] as const) {
      const binding = element[`${end}Binding`];
      if (!binding) continue;
      if (selection.has(binding.elementId)) context[`${end}Binding`] = binding.elementId;
      else context[`${end}OutsideSelection`] = true;
    }
  }
  return context;
}

/** Include a selected shape's own label, without following arrows to other objects. */
export function selectBoardObjects(model: CrewBoardModel, ids: readonly string[]) {
  const drawings = model.getDrawingElements();
  const byId = new Map(drawings.map(element => [element.id, element]));
  const selected = new Set(ids);
  const notes: BoardNote[] = [];
  for (const id of selected) {
    const note = model.getNote(id);
    if (note) {
      const { text, x, y, width, height, group } = note;
      notes.push({ id, text, x, y, width, height, ...(group === undefined ? {} : { group }) });
    } else if (!byId.has(id)) throw new Error('board_selection_changed');
  }
  for (const element of drawings) {
    if (element.type === 'text' && element.containerId && selected.has(element.containerId)) selected.add(element.id);
  }
  return {
    ids: [...selected].sort(),
    notes: notes.sort((a, b) => a.id.localeCompare(b.id)),
    elements: drawings.filter(element => selected.has(element.id))
      .map(element => drawingContext(element, selected)).sort((a, b) => a.id.localeCompare(b.id)),
  };
}

export function sameSelectedDrawings(model: CrewBoardModel, expected: readonly AssistBoardElement[], notes: readonly BoardNote[]) {
  try {
    const current = selectBoardObjects(model, [...notes.map(note => note.id), ...expected.map(element => element.id)]);
    return canonical(current.elements) === canonical(expected);
  } catch { return false; }
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.entries(value).filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

export type BoardSelectionSnapshot = ReturnType<typeof selectBoardObjects>;

/** True when every captured note and drawing is still present and unchanged on the live board. */
export function selectionStillCurrent(model: CrewBoardModel, snapshot: Pick<BoardSelectionSnapshot, 'notes' | 'elements'>) {
  return sameSelectedDrawings(model, snapshot.elements, snapshot.notes) && snapshot.notes.every(note => {
    const latest = model.getNote(note.id);
    return !!latest && sameBoardNote(note, latest);
  });
}

/** Keep the captured basis of each accepted edit, including bound labels and any new endpoints. */
export function drawingEditsStillCurrent(model: CrewBoardModel, context: AssistContext, edits: readonly DrawingEdit[]) {
  const elements = context.boardSelection?.elements ?? [];
  const needed = new Set(edits.flatMap(edit => [edit.id, ...(edit.from ? [edit.from] : []), ...(edit.to ? [edit.to] : [])]));
  for (const el of elements) {
    if (el.containerId && needed.has(el.containerId)) needed.add(el.id);
  }
  const basis = elements.filter(el => needed.has(el.id)).map(el => {
    const scoped = { ...el };
    if (scoped.frameId && !needed.has(scoped.frameId)) delete scoped.frameId;
    if (scoped.containerId && !needed.has(scoped.containerId)) delete scoped.containerId;
    for (const end of ['start', 'end'] as const) {
      const target = scoped[`${end}Binding`];
      if (target && !needed.has(target)) {
        delete scoped[`${end}Binding`]; scoped[`${end}OutsideSelection`] = true;
      }
    }
    return scoped;
  });
  return selectionStillCurrent(model, { notes: context.selectedNotes.filter(note => needed.has(note.id)), elements: basis });
}

/** Scene-space bounds of the captured selection, used to warn before pixels become unreadable. */
export function selectionBounds(snapshot: Pick<BoardSelectionSnapshot, 'notes' | 'elements'>) {
  const boxes = [...snapshot.notes, ...snapshot.elements];
  if (!boxes.length) return null;
  const left = Math.min(...boxes.map(box => Math.min(box.x, box.x + box.width)));
  const top = Math.min(...boxes.map(box => Math.min(box.y, box.y + box.height)));
  const right = Math.max(...boxes.map(box => Math.max(box.x, box.x + box.width)));
  const bottom = Math.max(...boxes.map(box => Math.max(box.y, box.y + box.height)));
  return { width: right - left, height: bottom - top };
}
