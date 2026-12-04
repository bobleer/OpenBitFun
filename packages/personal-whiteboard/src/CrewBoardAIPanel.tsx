import { newId } from './id';
import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Trash2 } from 'lucide-react';
import { Alert, Button, Checkbox, IconButton, SegmentedControl, Textarea } from '@openbitfun/ui';
import { assistant } from './assistant';
import { planDrawingChanges } from './drawingEdits';
import type { AssistBoardRequest, AssistState, AssistTurn } from './types';
import { useI18n } from './i18n';
import { sameBoardNote, type BoardNote, type BoardNotePatch, type CrewBoardModel } from './boardModel';
import { drawingEditsStillCurrent, selectBoardObjects, selectionBounds, selectionStillCurrent } from './boardSelection';
import { exportBoardSelectionImage } from './boardExport';
import { selectionImageScale, SELECTION_IMAGE_LEGIBLE_SCALE } from './boardImageScale';
import type { BoardCreatePreview } from './CrewBoardCanvas';
import { crewAssistantProtocol, crewAssistantScopes, type CrewAssistantButton, type CrewAssistantChange, type CrewAssistantIntent, type CrewAssistantState, type CrewAssistantTurn } from './crewAssistantChrome';
import {
  arrowElements, boundsOf, clearSpot, mermaidElements, planArrows, planLayout,
  type BoardProposalPlan, type Obstacle, type Rect,
} from './boardCompose';

const phaseKey = { waiting: 'boardAI.phase.waiting', thinking: 'boardAI.phase.thinking', writing: 'boardAI.phase.writing' } as const;
type Scope = AssistBoardRequest['scope'];
const scopes: readonly Scope[] = crewAssistantScopes;
const scopeKey = { selection: 'boardAI.scope.selection', viewport: 'boardAI.scope.viewport', board: 'boardAI.scope.board' } as const;
const ARROWS = 'arrows';
const DIAGRAM = 'diagram';

interface Props {
  boardId: string;
  title: string;
  model: CrewBoardModel;
  selectedIds: readonly string[];
  /** Objects in the current view; used by the visible-area scope. */
  getVisibleIds?: () => string[];
  onPreview: (patches: readonly BoardNotePatch[], creates?: BoardCreatePreview) => void;
  refreshBeforeApply: () => Promise<void>;
  recordMermaid: () => Promise<void>;
  native?: boolean;
}

interface Inspection { turn: AssistTurn; plan: BoardProposalPlan }

function boardObstacles(model: CrewBoardModel): Obstacle[] {
  return [
    ...model.getNotes().map(note => ({ id: note.id, x: note.x, y: note.y, width: note.width, height: note.height })),
    ...model.getDrawingElements().flatMap(element => {
      const box = boundsOf([element]);
      return box ? [{ id: element.id, ...box }] : [];
    }),
  ];
}

export function CrewBoardAIPanel({ boardId, title, model, selectedIds, getVisibleIds, onPreview, refreshBeforeApply, recordMermaid, native }: Props) {
  const { t, formatNumber } = useI18n();
  const [state, setState] = useState<AssistState | null>(null);
  const [prompt, setPromptValue] = useState('');
  const promptRef = useRef('');
  const [promptPresentation, setPromptPresentation] = useState({ value: '', sequence: 0, focus: false });
  const setPrompt = (value: string) => { promptRef.current = value; setPromptValue(value); };
  const replacePrompt = (value: string, focus = false) => {
    setPrompt(value);
    setPromptPresentation(previous => ({ value, sequence: previous.sequence + 1, focus }));
  };
  const [confirmClear, setConfirmClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const preview = inspection?.turn ?? null;
  /** Items left checked in the open preview; unchecked ones are never applied. */
  const [accepted, setAccepted] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState('');
  const [scope, setScope] = useState<Scope>('selection');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  useEffect(() => {
    if (!copiedId) return;
    const timer = window.setTimeout(() => setCopiedId(null), 2000);
    return () => window.clearTimeout(timer);
  }, [copiedId]);
  const composer = useRef<HTMLTextAreaElement | null>(null);
  const [, setRevision] = useState(0);
  const epoch = useRef(0);
  const active = useRef(true);
  const actionInFlight = useRef(false);
  const refreshNow = useRef<() => void>(() => {});
  const previewCallback = useRef(onPreview);
  previewCallback.current = onPreview;
  const turns = state?.turns ?? [];
  const running = turns.find(turn => turn.status === 'running');
  const stream = running && assistant.progress(running.id);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [running]);
  const elapsed = stream ? Math.max(0, Math.round((now - stream.startedAtMs) / 1000)) : 0;
  const activeScope = scope;
  const discussion = turns.at(-1)?.context;
  const selectionIds = [...new Set(selectedIds.length ? selectedIds : [
    ...(discussion?.selectedNotes ?? []).map(note => note.id),
    ...(discussion?.boardSelection?.elements ?? []).map(element => element.id),
  ])];
  const scopeIds = (target: Scope) => target === 'selection' ? selectionIds
    : target === 'viewport' ? getVisibleIds?.() ?? []
      : [...model.getNotes().map(note => note.id),
        ...model.getDrawingElements().filter(el => !(el.type === 'text' && el.containerId)).map(el => el.id)];
  const effectiveIds = scopeIds(activeScope);
  const includesDrawings = effectiveIds.some(id => !model.getNote(id));
  const bounds = includesDrawings ? (() => { try { return selectionBounds(selectBoardObjects(model, effectiveIds)); } catch { return null; } })() : null;
  const imageTooSmall = !!bounds && selectionImageScale(bounds.width + 32, bounds.height + 32) < SELECTION_IMAGE_LEGIBLE_SCALE;
  useEffect(() => {
    active.current = true;
    let reading = false;
    const refresh = async () => {
      if (reading || actionInFlight.current) return;
      reading = true;
      const started = epoch.current;
      try {
        const next = await assistant.get(boardId);
        if (active.current && epoch.current === started) { setState({ ...next }); setLoadFailed(false); }
      } catch {
        if (active.current && epoch.current === started) setLoadFailed(true);
      } finally { reading = false; }
    };
    refreshNow.current = () => void refresh();
    void refresh();
    // Runtime events settle a turn immediately; polling only covers hosts or
    // transports that do not deliver them.
    const stop = assistant.subscribe(boardId, refreshNow.current);
    const unsubscribe = model.subscribe(() => setRevision(value => value + 1));
    return () => {
      active.current = false;
      epoch.current += 1;
      stop();
      unsubscribe();
      previewCallback.current([]);
    };
  }, [boardId, model]);

  /** Lay out a proposal on the current board. The model names groups and order; positions are computed here. */
  const buildPlan = async (turn: AssistTurn): Promise<BoardProposalPlan> => {
    const edits = turn.result?.boardEdits ?? [];
    if (!turn.context.boardRequest) return { patches: [...edits], notes: [], arrows: [], diagram: [] };
    const creates = turn.result?.boardCreates ?? {};
    const notes = turn.context.selectedNotes ?? [];
    const scopeRect = boundsOf([...notes, ...(turn.context.boardSelection?.elements ?? [])]);
    const obstacles = boardObstacles(model);
    const layout = planLayout({ notes, edits, newNotes: creates.notes ?? [], scope: scopeRect, obstacles });
    const refs = new Map(layout.notes.map(note => [note.ref, note.id]));
    const planned = new Set(layout.notes.map(note => note.id));
    const drawingIds = new Set(model.getDrawingElements().map(element => element.id));
    const arrows = planArrows(creates.arrows ?? [], refs, id => planned.has(id) || !!model.getNote(id) || drawingIds.has(id));
    let diagram: BoardProposalPlan['diagram'] = [];
    if (creates.mermaid) {
      try {
        const converted = await mermaidElements(creates.mermaid, { x: 0, y: 0 });
        const box = boundsOf(converted);
        const beside: Rect | null = boundsOf([...(layout.area ? [layout.area] : []), ...(scopeRect ? [scopeRect] : [])]);
        if (box) {
          const spot = clearSpot({ x: beside ? beside.x + beside.width + 120 : 0, y: beside?.y ?? 0, width: box.width, height: box.height },
            [...obstacles, ...layout.notes]);
          diagram = converted.map(element => ({ ...element, x: element.x + spot.x, y: element.y + spot.y }));
        }
      } catch {
        setNotice(t('boardAI.diagramFailed'));
      }
    }
    const drawingEdits = turn.result?.drawingEdits ?? [];
    if (drawingEdits.length && !drawingEditsStillCurrent(model, turn.context, drawingEdits)) {
      throw new Error('board_selection_changed');
    }
    return { patches: layout.patches, notes: layout.notes, arrows, diagram, edits: planDrawingChanges(model, drawingEdits) };
  };
  const allKeys = (plan: BoardProposalPlan) => new Set([
    ...(plan.edits ?? []).map(change => change.edit.id), ...plan.patches.map(patch => patch.id), ...plan.notes.map(note => note.id),
    ...(plan.arrows.length ? [ARROWS] : []), ...(plan.diagram.length ? [DIAGRAM] : []),
  ]);
  /** The accepted part of a plan, as note patches plus new notes and drawings. */
  const payload = (plan: BoardProposalPlan, keep: ReadonlySet<string>) => {
    const patches = plan.patches.filter(patch => keep.has(patch.id));
    const notes = plan.notes.filter(note => keep.has(note.id));
    const placed = new Map<string, Rect>(notes.map(note => [note.id, note]));
    for (const patch of patches) {
      const current = model.getNote(patch.id);
      if (current && patch.x !== undefined && patch.y !== undefined) placed.set(patch.id, { ...current, x: patch.x, y: patch.y });
    }
    const rectOf = (id: string): Rect | undefined => placed.get(id) ?? model.getNote(id)
      ?? boundsOf(model.getDrawingElements().filter(element => element.id === id)) ?? undefined;
    const unplanned = new Set(plan.notes.filter(note => !keep.has(note.id)).map(note => note.id));
    const arrows = keep.has(ARROWS) ? plan.arrows.filter(arrow => !unplanned.has(arrow.from) && !unplanned.has(arrow.to)) : [];
    const drawings = [...arrowElements(arrows, rectOf), ...(keep.has(DIAGRAM) ? plan.diagram : [])];
    return { patches, notes, drawings, edits: (plan.edits ?? []).filter(change => keep.has(change.edit.id)) };
  };
  const showPlan = (next: Inspection | null, keep?: ReadonlySet<string>) => {
    const chosen = next ? keep ?? allKeys(next.plan) : new Set<string>();
    setInspection(next);
    setAccepted(chosen);
    if (!next) { onPreview([]); return; }
    const { patches, notes, drawings, edits } = payload(next.plan, chosen);
    if (next.turn.context.boardRequest) onPreview(patches, { notes, drawings: [...drawings, ...edits.flatMap(change => change.after)] });
    else onPreview(patches);
  };
  const changePreview = (turn: AssistTurn | null) => {
    if (!turn) { showPlan(null); return; }
    const started = epoch.current;
    void buildPlan(turn).then(plan => {
      if (active.current && epoch.current === started) showPlan({ turn, plan });
    }).catch(() => {
      if (active.current && epoch.current === started) { showPlan(null); setError(t('boardAI.conflict')); }
    });
  };
  const toggleAccepted = (key: string, checked: boolean) => {
    if (!inspection) return;
    const next = new Set(accepted);
    if (checked) next.add(key); else next.delete(key);
    showPlan(inspection, next);
  };
  const askAgain = (turn: AssistTurn) => {
    replacePrompt(turn.message, true);
    setError('');
    composer.current?.focus();
  };
  const runAction = async (action: (current: () => boolean) => Promise<void>) => {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    const started = ++epoch.current;
    const current = () => active.current && epoch.current === started;
    setBusy(true); setError(''); setNotice('');
    try { await action(current); }
    catch (reason) {
      if (!current()) return;
      const message = String(reason);
      setError(message.includes('nothing_to_compact') ? t('boardAI.nothingToCompact')
        : message.includes('unsupported_whiteboard_agent') ? t('boardAI.unsupportedHost')
        : message.includes('board_selection_changed') ? t('boardAI.selectionChanged')
        : message.includes('board_selection_unsupported') ? t('boardAI.selectionUnsupported')
          : message.includes('context_too_large') ? t('ai.contextTooLarge') : t('boardAI.actionFailed'));
    } finally {
      actionInFlight.current = false;
      if (current()) setBusy(false);
    }
  };
  /** Fail closed: an unsupported host or a stale selection never reaches the model. */
  const captureBoardContext = async (ids: readonly string[], checkpoint: () => void) => {
    const snapshot = selectBoardObjects(model, ids);
    const boardSelection = snapshot.elements.length ? {
      version: 1 as const, elements: snapshot.elements, imageDataUrl: await exportBoardSelectionImage(model, snapshot.ids),
    } : undefined;
    checkpoint();
    if (!selectionStillCurrent(model, snapshot)) throw new Error('board_selection_changed');
    return { snapshot, boardSelection };
  };
  const canSend = (value: string) => Boolean(value.trim() &&
    (value.trim() === '/compact' || activeScope !== 'selection' || effectiveIds.length) && state?.modelName && !running && !busy && !loadFailed);
  const send = (draft = promptRef.current) => {
    if (!canSend(draft)) return;
    const message = draft.trim();
    if (message === '/compact') {
      void runAction(async current => {
        const next = await assistant.run({documentId: boardId, runId: newId(), message,
          context: {documentId: boardId, title, selectedNotes: [], boardRequest: {version: 1, scope: 'board'}}});
        if (current()) { setState({...next}); if (next.turns.at(-1)?.status !== 'failed' && promptRef.current === draft) replacePrompt(''); }
      });
      return;
    }
    const requestScope = activeScope;
    void runAction(async current => {
      // A superseded action ends quietly: runAction drops errors once it is no longer current.
      const checkpoint = () => { if (!current()) throw new Error('board_ai_superseded'); };
      await refreshBeforeApply();
      checkpoint();
      // Re-read wider scopes after flushing pending edits.
      const ids = requestScope === 'selection' ? effectiveIds : scopeIds(requestScope);
      if (requestScope === 'selection' && !ids.length) throw new Error('board_selection_changed');
      const { snapshot, boardSelection } = await captureBoardContext(ids, checkpoint);
      if (!selectionStillCurrent(model, snapshot)) throw new Error('board_selection_changed');
      const runId = newId();
      const visible = new Set(snapshot.ids);
      const appliedDiagrams = model.appliedMermaid().filter(diagram => diagram.elementIds.every(id => visible.has(id)))
        .map(({turnId, source, elementIds}) => ({turnId, source, elementIds}));
      const next = await assistant.run({ documentId: boardId, runId, message, appliedDiagrams,
        context: { documentId: boardId, title, selectedNotes: snapshot.notes, boardSelection, boardRequest: { version: 1, scope: requestScope } },
      });
      checkpoint();
      setState(next);
      if (next.turns.find(turn => turn.id === runId)?.status !== 'failed') {
        if (promptRef.current === draft) replacePrompt('');
        changePreview(null);
      }
    });
  };
  const confirm = (turn: AssistTurn) => {
    if (inspection?.turn.id !== turn.id || turn.status !== 'completed' || turn.context.documentId !== boardId) return;
    const { patches, notes, drawings, edits } = payload(inspection.plan, accepted);
    const expected = turn.context.selectedNotes ?? [];
    if (!patches.length && !notes.length && !drawings.length && !edits.length) return;
    void runAction(async current => {
      const source = accepted.has(DIAGRAM) && inspection.plan.diagram.length ? turn.result?.boardCreates?.mermaid : undefined;
      const mermaid = source ? {source, sessionId: await assistant.diagramSession(boardId, title, turn.sessionId),
        elementIds: inspection.plan.diagram.map(el => el.id)} : undefined;
      await refreshBeforeApply();
      if (!current()) return;
      if (edits.length && !drawingEditsStillCurrent(model, turn.context, edits.map(change => change.edit))) {
        changePreview(null); setError(t('boardAI.conflict')); return;
      }
      const basis = turn.context.boardRequest ? undefined : turn.context.boardSelection?.elements;
      const outcome = model.applyProposal(turn.id, expected, patches, undefined, basis, { notes, drawings, edits, mermaid });
      changePreview(null);
      if (mermaid && (outcome.status === 'applied' || outcome.status === 'partial')) await recordMermaid();
      const names = (ids: readonly string[]) => ids.map(id => noteTitle(expected.find(note => note.id === id))).join(' · ');
      if (outcome.status === 'partial') {
        setNotice(t('boardAI.partiallyApplied', { applied: formatNumber(outcome.applied.length), notes: names(outcome.skipped) }));
      } else if (outcome.status === 'conflict') {
        const changed = patches.filter(change => {
          const latest = model.getNote(change.id);
          const before = expected.find(note => note.id === change.id);
          return !latest || !before || !sameBoardNote(before, latest);
        }).map(change => change.id);
        setError(changed.length ? t('boardAI.changedNotes', { notes: names(changed) }) : t('boardAI.conflict'));
      }
    });
  };
  const clear = () => void runAction(async current => {
    const next = await assistant.clear(boardId);
    if (current()) { changePreview(null); setState({...next}); replacePrompt(''); setConfirmClear(false); }
  });
  const noteTitle = (note: Pick<BoardNote, 'text'> | undefined) => note?.text.trim().split('\n')[0] || t('boardAI.emptyNote');
  const cancel = (turn: AssistTurn) => void runAction(async current => {
    const next = await assistant.cancel(boardId, turn.id);
    if (current()) setState(next);
  });
  const proposalSize = (turn: AssistTurn) => {
    const creates = turn.result?.boardCreates;
    return (turn.result?.drawingEdits?.length ?? 0) + (turn.result?.boardEdits?.length ?? 0) + (creates?.notes?.length ?? 0) + (creates?.arrows?.length ? 1 : 0) + (creates?.mermaid ? 1 : 0);
  };

  const copyReply = (turn: AssistTurn) => {
    const text = turn.result?.summary || turn.text;
    if (!text) return;
    void window.app.clipboard.writeText(text).then(() => setCopiedId(turn.id), () => setNotice(t('boardAI.copyFailed')));
  };

  const scopeDescription = activeScope === 'viewport' ? t(effectiveIds.length ? 'boardAI.viewportCount' : 'boardAI.viewportEmpty', { count: formatNumber(effectiveIds.length) })
    : activeScope === 'board' ? t(effectiveIds.length ? 'boardAI.boardCount' : 'boardAI.boardEmpty', { count: formatNumber(effectiveIds.length) })
      : effectiveIds.length ? t(selectedIds.length ? 'boardAI.selected' : 'boardAI.previousSelection', { count: formatNumber(effectiveIds.length) }) : t('boardAI.selectNotes');
  const modelLabel = state?.modelName ? t('ai.followsChatModel', { model: state.modelName }) : t('personal.noModel');
  const failure = error || (loadFailed ? t('ai.loadFailed') : '');
  const progressLabel = stream ? t(phaseKey[stream.phase], { seconds: formatNumber(elapsed) }) : t('ai.running');
  function summary(turn: AssistTurn) {
    if (turn.status === 'running') return stream?.preview ?? '';
    if (turn.status === 'cancelled') return t('ai.cancelled');
    if (turn.status === 'failed') return t(turn.error === 'unsupported_host' ? 'boardAI.unsupportedHost'
      : turn.error === 'crew_ai_image_unsupported' ? 'boardAI.imageUnsupported' : turn.kind === 'compact' ? 'boardAI.compactFailed'
        : turn.context.boardSelection ? 'boardAI.regionTurnFailed' : 'ai.turnFailed');
    if (turn.kind === 'compact') return t(turn.compactionApplied === false ? 'boardAI.compactSkipped' : 'boardAI.compacted');
    return turn.result?.summary || turn.text || t('ai.noResponse');
  }

  function turnView(turn: AssistTurn): CrewAssistantTurn {
    const size = proposalSize(turn);
    const applied = model.hasAppliedProposal(turn.id);
    const plan = preview?.id === turn.id && !applied ? inspection?.plan : undefined;
    const changes: CrewAssistantChange[] = [];
    const buttons: CrewAssistantButton[] = [];
    const turnId = turn.id;
    const addChange = (id: string, label: string, details: string[] = []) => changes.push({ id, label, checked: accepted.has(id), details });
    const askAgainButton = { label: t('boardAI.askAgain'), command: { type: 'askAgain', turnId }, disabled: busy || !!running, variant: 'quiet' } as const;
    if (turn.status === 'running') buttons.push({ label: t('ai.cancel'), command: { type: 'cancel', turnId }, disabled: busy, variant: 'quiet' });
    if (turn.status === 'failed') buttons.push(askAgainButton);
    if (turn.status === 'completed' && turn.kind !== 'compact') {
      buttons.push({ label: t(copiedId === turnId ? 'boardAI.copied' : 'boardAI.copyReply'), command: { type: 'copy', turnId },
        icon: copiedId === turnId ? 'check' : 'copy', variant: 'quiet' });
    }
    if (turn.status === 'completed' && size && !applied) {
      if (plan) {
        buttons.push({ label: t('boardAI.dismiss'), command: { type: 'dismiss', turnId }, disabled: busy, variant: 'quiet' },
          { label: accepted.size === allKeys(plan).size ? t('boardAI.confirm') : t('boardAI.confirmSome', { count: formatNumber(accepted.size) }),
            command: { type: 'apply', turnId }, disabled: busy || !accepted.size, variant: 'primary' });
      } else {
        buttons.push(askAgainButton, { label: t(turn.context.boardRequest ? 'boardAI.previewItems' : 'boardAI.preview', { count: formatNumber(size) }),
          command: { type: 'preview', turnId }, disabled: busy, variant: 'secondary' });
      }
    }
    if (plan) {
      for (const patch of plan.patches) {
        const before = turn.context.selectedNotes?.find(note => note.id === patch.id);
        if (!before) continue;
        const details = [patch.text === undefined ? '' : t('boardAI.newText', { text: patch.text || t('boardAI.emptyNote') }),
          patch.group === undefined ? '' : patch.group ? t('boardAI.newGroup', { group: patch.group }) : t('boardAI.clearGroup'),
          patch.x !== undefined && patch.y !== undefined ? t('boardAI.moved') : ''].filter(Boolean);
        addChange(patch.id, noteTitle(before), details);
      }
      const elements = turn.context.boardSelection?.elements ?? [];
      const object = (id: string) => turn.context.selectedNotes.find(note => note.id === id)?.text ||
        elements.find(element => element.containerId === id)?.text || elements.find(element => element.id === id)?.text || id;
      for (const { edit } of plan.edits ?? []) {
        const details = [edit.text === undefined ? '' : t('boardAI.newText', { text: edit.text }), edit.shape ? t('boardCanvas.' + edit.shape) : '',
          [edit.strokeColor, edit.backgroundColor].filter(Boolean).join(' · '), edit.from && edit.to ? `${object(edit.from)} → ${object(edit.to)}` : ''].filter(Boolean);
        addChange(edit.id, t('boardAI.editObject', { name: object(edit.id) }), details);
      }
      for (const note of plan.notes) addChange(note.id, t('boardAI.newNote', { text: noteTitle(note) }), note.group ? [t('boardAI.newGroup', { group: note.group })] : []);
      if (plan.arrows.length) addChange(ARROWS, t('boardAI.newArrows', { count: formatNumber(plan.arrows.length) }));
      if (plan.diagram.length) addChange(DIAGRAM, t('boardAI.newDiagram', { count: formatNumber(plan.diagram.length) }));
    }
    return { id: turn.id, request: turn.origin === 'hostAgent' ? t('boardAI.agentProposal') : turn.message, summary: summary(turn),
      error: turn.status === 'failed', progress: turn.status === 'running' ? progressLabel : undefined,
      applied: applied && size > 0 ? t('ai.applied') : undefined, changes, buttons };
  }

  const nativeIntent = useRef<((intent: CrewAssistantIntent) => void) | null>(null);
  nativeIntent.current = intent => {
    if (intent?.boardId !== boardId || !intent.command) return;
    const command = intent.command;
    if (command.type === 'prompt' && typeof command.text === 'string') setPrompt(command.text);
    if (command.type === 'submit' && typeof command.text === 'string') send(command.text);
    if (command.type === 'scope' && !busy && scopes.includes(command.scope)) setScope(command.scope);
    if (command.type === 'requestClear' && !busy && !running && turns.length) setConfirmClear(true);
    if (command.type === 'dismissClear' && !busy) setConfirmClear(false);
    if (command.type === 'clear' && confirmClear && !busy && !running) clear();
    if (!('turnId' in command)) return;
    const turn = turns.find(item => item.id === command.turnId);
    if (!turn) return;
    const permitted = turnView(turn).buttons.some(button => button.command.type === command.type && !button.disabled);
    if (command.type === 'chooseChange' && !busy && typeof command.checked === 'boolean' && inspection?.turn.id === turn.id && allKeys(inspection.plan).has(command.id)) {
      toggleAccepted(command.id, command.checked);
    }
    if (!permitted) return;
    switch (command.type) {
      case 'cancel': cancel(turn); break;
      case 'askAgain': askAgain(turn); break;
      case 'copy': copyReply(turn); break;
      case 'preview': changePreview(turn); break;
      case 'dismiss': changePreview(null); break;
      case 'apply': confirm(turn); break;
    }
  };
  useEffect(() => {
    if (!native) return;
    const receive = (intent: CrewAssistantIntent) => nativeIntent.current?.(intent);
    window.app.on(crewAssistantProtocol.action, receive);
    return () => {
      window.app.off(crewAssistantProtocol.action, receive);
      window.parent.postMessage({ type: crewAssistantProtocol.state, state: null }, '*');
    };
  }, [native]);
  const projection = native ? JSON.stringify({ type: crewAssistantProtocol.state, state: {
    boardId, title: t('ai.title'), historyLabel: t('ai.history'), detailsLabel: t('boardAI.details'),
    clearMessage: confirmClear ? t('boardAI.clearMessage') : '',
    clearButtons: !turns.length ? [] : confirmClear ? [
      { label: t('personal.cancel'), command: { type: 'dismissClear' }, variant: 'quiet', disabled: busy },
      { label: t('boardAI.clearConfirm'), command: { type: 'clear' }, disabled: busy || !!running },
    ] : [{ label: t('boardAI.clear'), icon: 'trash', command: { type: 'requestClear' }, variant: 'quiet', disabled: busy || !!running }],
    error: failure, notice, turns: turns.map(turnView), scope, scopeLabel: t('boardAI.scope.label'), scopeDescription,
    scopeOptions: scopes.map(value => ({ value, label: t(scopeKey[value]), disabled: busy })),
    prompt: promptPresentation, promptLabel: t('ai.prompt'), placeholder: t('boardAI.composePlaceholder'), sendLabel: t('ai.send'),
    canSend: canSend(prompt), busy, modelLabel, imageWarning: includesDrawings && imageTooSmall ? t('boardAI.imageTooLarge') : '',
  } satisfies CrewAssistantState }) : '';
  useEffect(() => { if (projection) window.parent.postMessage(JSON.parse(projection), '*'); }, [projection]);

  if (native) return null;

  return <aside className="openbitfun-crew-workspace__ai" aria-label={t('ai.title')}>
    <div className="openbitfun-crew-workspace__ai-body">
      {turns.length > 0 && <div className="openbitfun-crew-workspace__ai-actions">
        {confirmClear ? <>
          <span>{t('boardAI.clearMessage')}</span>
          <Button size="sm" variant="quiet" disabled={busy} onClick={() => setConfirmClear(false)}>{t('personal.cancel')}</Button>
          <Button size="sm" disabled={busy || !!running} onClick={clear}>{t('boardAI.clearConfirm')}</Button>
        </> : <IconButton size="sm" variant="quiet" icon={<Trash2 size={15}/>} disabled={busy || !!running}
          title={t('boardAI.clear')} aria-label={t('boardAI.clear')} onClick={() => setConfirmClear(true)}/>}
      </div>}
      {failure ? <Alert tone="error" message={failure} /> : null}
      {notice ? <Alert tone="warning" message={notice} /> : null}
      <section className="openbitfun-crew-workspace__ai-history" aria-label={t('ai.history')}>
        {turns.map(turn => {
          const size = proposalSize(turn);
          const applied = model.hasAppliedProposal(turn.id);
          const inspecting = preview?.id === turn.id && !applied;
          const plan = inspecting ? inspection!.plan : null;
          const total = plan ? allKeys(plan).size : size;
          return <article key={turn.id} className="openbitfun-crew-workspace__ai-turn" data-turn-id={turn.id}>
            <div className="openbitfun-crew-workspace__ai-request"><p>{turn.origin === 'hostAgent' ? t('boardAI.agentProposal') : turn.message}</p></div>
            {turn.status === 'running' && stream?.preview ? <p className="openbitfun-crew-workspace__ai-summary" data-board-ai-streaming>{stream.preview}</p> : null}
            {turn.status === 'running' ? <div className="openbitfun-crew-workspace__ai-actions">
              <span role="status">{progressLabel}</span>
              <Button size="sm" variant="quiet" disabled={busy} onClick={() => cancel(turn)}>{t('ai.cancel')}</Button>
            </div> : turn.status === 'failed' ? <Alert tone="error" message={summary(turn)} />
              : <p className="openbitfun-crew-workspace__ai-summary">{summary(turn)}</p>}
            {plan ? <ul aria-label={t('boardAI.details')} data-board-preview-details>
              {plan.patches.map(patch => {
                const before = turn.context.selectedNotes?.find(note => note.id === patch.id);
                if (!before) return null;
                const moved = patch.x !== undefined && patch.y !== undefined;
                return <li key={patch.id}>
                  <Checkbox checked={accepted.has(patch.id)} disabled={busy} label={noteTitle(before)}
                    onChange={event => toggleAccepted(patch.id, event.target.checked)} />
                  {patch.text !== undefined ? <div>{t('boardAI.newText', { text: patch.text || t('boardAI.emptyNote') })}</div> : null}
                  {patch.group !== undefined ? <div>{patch.group ? t('boardAI.newGroup', { group: patch.group }) : t('boardAI.clearGroup')}</div> : null}
                  {moved ? <div>{t('boardAI.moved')}</div> : null}
                </li>;
              })}
              {plan.edits?.map(({ edit }) => {
                const object = (id: string) => {
                  const notes = turn.context.selectedNotes, elements = turn.context.boardSelection?.elements ?? [];
                  return notes.find(n => n.id === id)?.text || elements.find(el => el.containerId === id)?.text
                    || elements.find(el => el.id === id)?.text || id;
                };
                return <li key={edit.id} data-board-preview-edit>
                  <Checkbox checked={accepted.has(edit.id)} disabled={busy} label={t('boardAI.editObject', { name: object(edit.id) })}
                    onChange={event => toggleAccepted(edit.id, event.target.checked)} />
                  {edit.text !== undefined && <div>{t('boardAI.newText', { text: edit.text })}</div>}
                  {edit.shape && <div>{t('boardCanvas.' + edit.shape)}</div>}
                  {(edit.strokeColor || edit.backgroundColor) && <div>{[edit.strokeColor, edit.backgroundColor].filter(Boolean).join(' · ')}</div>}
                  {edit.from && edit.to && <div>{object(edit.from)} → {object(edit.to)}</div>}
                </li>;
              })}
              {plan.notes.map(note => <li key={note.id} data-board-preview-new-note>
                <Checkbox checked={accepted.has(note.id)} disabled={busy} label={t('boardAI.newNote', { text: noteTitle(note) })}
                  onChange={event => toggleAccepted(note.id, event.target.checked)} />
                {note.group ? <div>{t('boardAI.newGroup', { group: note.group })}</div> : null}
              </li>)}
              {plan.arrows.length ? <li data-board-preview-arrows>
                <Checkbox checked={accepted.has(ARROWS)} disabled={busy} label={t('boardAI.newArrows', { count: formatNumber(plan.arrows.length) })}
                  onChange={event => toggleAccepted(ARROWS, event.target.checked)} />
              </li> : null}
              {plan.diagram.length ? <li data-board-preview-diagram>
                <Checkbox checked={accepted.has(DIAGRAM)} disabled={busy} label={t('boardAI.newDiagram', { count: formatNumber(plan.diagram.length) })}
                  onChange={event => toggleAccepted(DIAGRAM, event.target.checked)} />
              </li> : null}
            </ul> : null}
            {turn.status === 'completed' || turn.status === 'failed' ? <footer className="openbitfun-crew-workspace__ai-reply-bar">
              <div className="openbitfun-crew-workspace__ai-reply-tools">
                {turn.status === 'completed' && turn.kind !== 'compact' ? <IconButton size="sm" variant="quiet" aria-label={t(copiedId === turn.id ? 'boardAI.copied' : 'boardAI.copyReply')}
                  title={t(copiedId === turn.id ? 'boardAI.copied' : 'boardAI.copyReply')} icon={copiedId === turn.id ? <Check size={14} /> : <Copy size={14} />}
                  onClick={() => copyReply(turn)} /> : null}
                {applied && size > 0 ? <span className="openbitfun-crew-workspace__ai-applied" role="status"><Check size={14} aria-hidden />{t('ai.applied')}</span> : null}
              </div>
              <div className="openbitfun-crew-workspace__ai-actions">
                {turn.status === 'completed' && size > 0 && !applied ? inspecting ? <>
                  <Button size="sm" variant="quiet" disabled={busy} onClick={() => changePreview(null)}>{t('boardAI.dismiss')}</Button>
                  <Button size="sm" variant="primary" disabled={busy || !accepted.size} onClick={() => confirm(turn)}>
                    {accepted.size === total ? t('boardAI.confirm') : t('boardAI.confirmSome', { count: formatNumber(accepted.size) })}
                  </Button>
                </> : <>
                  <Button size="sm" variant="quiet" disabled={busy || !!running} onClick={() => askAgain(turn)}>{t('boardAI.askAgain')}</Button>
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => changePreview(turn)}>
                    {turn.context.boardRequest ? t('boardAI.previewItems', { count: formatNumber(size) }) : t('boardAI.preview', { count: formatNumber(size) })}
                  </Button>
                </> : turn.status === 'failed' ? <Button size="sm" variant="quiet" disabled={busy || !!running} onClick={() => askAgain(turn)}>{t('boardAI.askAgain')}</Button> : null}
              </div>
            </footer> : null}
          </article>;
        })}
      </section>
    </div>
    <form className="openbitfun-crew-workspace__ai-composer" onSubmit={event => { event.preventDefault(); send(); }}>
      <div className="openbitfun-crew-workspace__ai-input-card">
        {<SegmentedControl className="openbitfun-crew-workspace__ai-scope" size="sm" tone="neutral" distribution="fill"
          aria-label={t('boardAI.scope.label')} disabled={busy} value={scope} onValueChange={value => setScope(value as Scope)}
          options={scopes.map(option => ({ value: option, label: t(scopeKey[option]) }))} />}
        <Textarea ref={composer} rows={3} resize="none" className="openbitfun-crew-workspace__ai-input" aria-label={t('ai.prompt')}
          placeholder={t('boardAI.composePlaceholder')} value={prompt} onValueChange={setPrompt} />
        <div className="openbitfun-crew-workspace__ai-input-footer">
          <small>{scopeDescription}</small>
          <Button type="submit" size="sm" variant="primary" disabled={!canSend(prompt)}>{t('ai.send')}</Button>
        </div>
      </div>
      <p className="openbitfun-crew-workspace__ai-model">{modelLabel}</p>
      {includesDrawings && imageTooSmall ? <small>{t('boardAI.imageTooLarge')}</small> : null}
    </form>
  </aside>;
}
