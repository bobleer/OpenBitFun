import { convertToExcalidrawElements, newElementWith } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { arrowElements, boundsOf, planLayout } from "./boardCompose";
import { planDrawingChanges, validateEdits } from "./drawingEdits";
import type { AssistResult } from "./types";

export interface ScenePatch {
  upsert: ExcalidrawElement[];
  fields: Record<string, (keyof ExcalidrawElement)[]>;
  delete: string[];
  order: string[];
  files: import("@excalidraw/excalidraw/types").BinaryFiles;
}
export interface SceneProposal {
  id: string;
  revisions: [string, number, number][];
  proposal: AssistResult & { scenePatch?: ScenePatch };
}

// Keep unselected objects in their original layer slots and merge only fields that
// changed in the isolated snapshot. Selection export can omit external bindings.
function applyPatch(current: readonly ExcalidrawElement[], captured: Map<string, ExcalidrawElement>, patch: ScenePatch) {
  const known = new Map(captured);
  const existing = new Set(current.map(e => e.id));
  const removed = new Set(patch.delete);
  for (const id of removed) {
    if (!captured.has(id)) throw new Error("stale");
    known.delete(id);
  }
  for (const el of patch.upsert) {
    const old = captured.get(el.id);
    if (removed.has(el.id) || (!old && existing.has(el.id))) throw new Error("stale");
    if (!old) { known.set(el.id, el); continue; }
    const fields = patch.fields[el.id];
    if (!Array.isArray(fields) || fields.includes("id")) throw new Error("Invalid scene patch");
    const modified = Object.fromEntries(fields.map(key => [key, el[key]]));
    if (fields.includes("boundElements")) {
      modified.boundElements = [
        ...(old.boundElements ?? []).filter(ref => !captured.has(ref.id)),
        ...(el.boundElements ?? []),
      ];
    }
    known.set(el.id, {...old, ...modified} as ExcalidrawElement);
  }
  for (const el of current) {
    if (captured.has(el.id)) continue;
    if (removed.has(el.frameId ?? "") || (el.type === "text" && removed.has(el.containerId ?? "")) ||
        (el.type === "arrow" && [el.startBinding, el.endBinding].some(b => b && removed.has(b.elementId))) ||
        el.boundElements?.some(ref => removed.has(ref.id))) throw new Error("stale");
  }
  if (new Set(patch.order).size !== known.size || patch.order.length !== known.size) throw new Error("Invalid layer order");
  const ordered = patch.order.map(id => {
    const el = known.get(id);
    if (!el) throw new Error("Invalid scene element");
    return el;
  });
  // Preserve unrelated objects and concurrent additions to the live document.
  const sorted: ExcalidrawElement[] = [];
  let next = 0;
  for (const el of current) {
    if (!captured.has(el.id)) sorted.push(el);
    else if (!removed.has(el.id) && next < ordered.length) sorted.push(ordered[next++]);
  }
  sorted.push(...ordered.slice(next));
  return sorted;
}

/** Build a single undoable scene update against the current editor after any async Mermaid conversion. */
export function applySceneProposal(
  current: readonly ExcalidrawElement[],
  review: SceneProposal,
  diagram: ExcalidrawElement[],
) {
  const existing = new Map(current.map((el) => [el.id, el]));
  const captured = new Map(
    review.revisions.map(([id, version, nonce]) => {
      const el = existing.get(id);
      if (!el || el.version !== version || el.versionNonce !== nonce) throw new Error("stale");
      return [id, el] as const;
    }),
  );
  if (review.proposal.scenePatch) return applyPatch(current, captured, review.proposal.scenePatch);
  const proposal = review.proposal,
    creates = proposal.boardCreates;
  if (proposal.boardEdits?.length) throw new Error("Unsupported native note edit");
  const edits = validateEdits(proposal.drawingEdits ?? [], {
    documentId: "",
    title: "",
    selectedNotes: [],
    boardRequest: { version: 1, scope: "selection" },
    boardSelection: {
      version: 1,
      imageDataUrl: "",
      elements: [...captured.values()].map((el) => ({
        ...el,
        containerId: el.type === "text" ? (el.containerId ?? undefined) : undefined,
        frameId: el.frameId ?? undefined,
        startBinding: el.type === "arrow" ? el.startBinding?.elementId : undefined,
        endBinding: el.type === "arrow" ? el.endBinding?.elementId : undefined,
      })),
    },
  });
  const scene = new Map(existing);
  for (const change of planDrawingChanges(
    { getDrawingElements: () => [...captured.values()], getNote: () => undefined },
    edits,
  )) {
    for (const el of change.after) scene.set(el.id, el);
  }
  const scope = boundsOf([...captured.values()]);
  const layout = planLayout({
    notes: [],
    edits: [],
    newNotes: creates?.notes ?? [],
    scope,
    obstacles: [...scene.values()],
  });
  const refs = new Map<string, string>();
  for (const note of layout.notes) {
    if (refs.has(note.ref) || captured.has(note.ref)) throw new Error("Duplicate note reference");
    refs.set(note.ref, note.id);
    const objects = convertToExcalidrawElements(
      [
        {
          type: "rectangle",
          id: note.id,
          x: note.x,
          y: note.y,
          width: note.width,
          height: note.height,
          label: { text: note.text },
        },
      ],
      { regenerateIds: false },
    );
    for (const el of objects) scene.set(el.id, el);
  }
  for (const arrow of creates?.arrows ?? []) {
    const from = refs.get(arrow.from) ?? (captured.has(arrow.from) ? arrow.from : undefined);
    const to = refs.get(arrow.to) ?? (captured.has(arrow.to) ? arrow.to : undefined);
    if (!from || !to || from === to) throw new Error("Unknown arrow endpoint");
    for (const el of arrowElements([{ ...arrow, from, to, key: "" }], (id) => scene.get(id)))
      scene.set(el.id, el);
  }
  if (creates?.mermaid && !diagram.length) throw new Error("Unsupported Mermaid diagram");
  if (diagram.length) {
    const box = boundsOf([...scene.values()]);
    for (const el of diagram)
      scene.set(el.id, { ...el, x: el.x + (box ? box.x + box.width + 80 : 0), y: el.y + (box?.y ?? 0) });
  }
  // Sync reverse bindings only for changed arrows and labels, including their former endpoints.
  const owners = (el?: ExcalidrawElement) =>
    new Set(
      el?.type === "text"
        ? [el.containerId]
        : el?.type === "arrow"
          ? [el.startBinding?.elementId, el.endBinding?.elementId]
          : [],
    );
  for (const el of [...scene.values()]) {
    if (existing.get(el.id) === el || (el.type !== "text" && el.type !== "arrow")) continue;
    const oldOwners = owners(existing.get(el.id)),
      newOwners = owners(el);
    for (const id of new Set([...oldOwners, ...newOwners])) {
      const owner = id && scene.get(id);
      if (!owner) continue;
      const bound = owner.boundElements ?? [];
      const shouldBind = newOwners.has(id);
      if (bound.some((ref) => ref.id === el.id) === shouldBind) continue;
      scene.set(
        owner.id,
        newElementWith(owner, {
          boundElements: shouldBind
            ? [...bound, { id: el.id, type: el.type }]
            : bound.filter((ref) => ref.id !== el.id),
        }),
      );
    }
  }
  return [...scene.values()];
}
