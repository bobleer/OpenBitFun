import type { AssistContext, AssistResult, AssistState, AssistTurn } from './types';

import { validateEdits } from './drawingEdits';

interface RecordState {
  state: AssistState; writing: Promise<void>; listeners: Set<() => void>;
}
const records = new Map<string, Promise<RecordState>>();
const running = new Map<string, { phase: 'waiting' | 'thinking' | 'writing'; preview: string; startedAtMs: number; cancel?: () => Promise<void> }>();
const key = (id: string) => 'whiteboard.ai.' + id;
export const boardWorkspace = (id: string) => 'boards/board-' + encodeURIComponent(id);

async function clearHostHistory(id: string, sessionId: string | undefined, turns: AssistTurn[]) {
  if (sessionId) {
    const action = window.app.agent?.whiteboardSession;
    if (!action) throw new Error('unsupported_whiteboard_agent');
    await action({action: 'clear', appDataWorkspace: boardWorkspace(id), sessionId,
      knownTurnIds: turns.filter(turn => turn.sessionId === sessionId).map(turn => turn.id)});
  }
}
function load(id: string) {
  let record = records.get(id);
  if (!record) {
    record = (async () => {
      const stored = await window.app.storage.get(key(id));
      if (stored !== null && (stored.version !== 1 || !Array.isArray(stored.turns))) throw new Error('Invalid whiteboard conversation');
      if (stored?.clearPending) {
        await clearHostHistory(id, stored.sessionId, stored.turns);
        stored.turns = [];
        await window.app.storage.set(key(id), {version: 1, sessionId: stored.sessionId, turns: []});
      }
      const turns: AssistTurn[] = (stored?.turns ?? []).map((t: AssistTurn) => t.status === 'running' && !t.sessionId ? { ...t, status: 'failed', error: 'interrupted' } : t);
      return { state: { turns, sessionId: stored?.sessionId }, writing: Promise.resolve(), listeners: new Set<() => void>() };
    })();
    records.set(id, record);
    void record.catch(() => records.delete(id));
  }
  return record;
}
function notify(record: RecordState) {
  record.state = { ...record.state, turns: [...record.state.turns] };
  record.listeners.forEach(fn => fn());
}
function persist(id: string, record: RecordState) {
  const snapshot = { version: 1, sessionId: record.state.sessionId, turns: structuredClone(record.state.turns) };
  record.writing = record.writing.catch(() => {}).then(() => window.app.storage.set(key(id), snapshot));
  return record.writing;
}
function parseProposal(proposal: unknown, context: AssistContext): AssistResult {
  if (!proposal || typeof proposal !== 'object') throw new Error('Invalid whiteboard proposal');
  const data = proposal as Record<string, any>;
  if (typeof data.summary !== 'string' || !data.summary.trim()) throw new Error('Invalid whiteboard summary');
  const result: AssistResult = { summary: data.summary };
  const ids = new Set(context.selectedNotes.map(note => note.id));
  const order = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  if (Array.isArray(data.boardEdits)) result.boardEdits = data.boardEdits.filter((edit: any) => ids.has(edit?.id)).map((edit: any) => ({
    id: edit.id, text: typeof edit.text === 'string' ? edit.text : undefined,
    group: typeof edit.group === 'string' ? edit.group : undefined, order: order(edit.order),
  }));
  if (data.drawingEdits !== undefined) {
    const edits = validateEdits(data.drawingEdits, context);
    result.drawingEdits = edits.filter(edit => !ids.has(edit.id));
    for (const edit of edits.filter(edit => ids.has(edit.id))) {
      const patches = result.boardEdits ??= [];
      if (patches.some(patch => patch.id === edit.id)) throw new Error('Repeated note edit');
      patches.push({ id: edit.id, text: edit.text });
    }
  }
  const creates = data.boardCreates;
  if (creates) {
    const refs = new Set([...ids, ...(context.boardSelection?.elements ?? []).map(el => el.id)]);
    const notes = Array.isArray(creates.notes) ? creates.notes.flatMap((n: any) => {
      if (!n || typeof n.ref !== 'string' || !n.ref || refs.has(n.ref) || typeof n.text !== 'string' || !n.text.trim()) return [];
      refs.add(n.ref);
      return [{ ref: n.ref, text: n.text, group: typeof n.group === 'string' ? n.group : undefined, order: order(n.order) }];
    }) : [];
    const arrows = Array.isArray(creates.arrows) ? creates.arrows.flatMap((a: any) =>
      a && refs.has(a.from) && refs.has(a.to) && a.from !== a.to ? [{ from: a.from, to: a.to, label: typeof a.label === 'string' ? a.label : undefined }] : []) : [];
    result.boardCreates = { notes, arrows, mermaid: typeof creates.mermaid === 'string' ? creates.mermaid : undefined };
  }
  return result;
}
function finish(boardId: string, record: RecordState, turn: AssistTurn, status: AssistTurn['status'], error?: string) {
  if (turn.status !== 'running') return;
  turn.status = status; turn.error = error;
  running.delete(turn.id); notify(record);
  void persist(boardId, record).catch(() => { turn.error = 'storage'; notify(record); });
}

/** Terminal events wake the reader; the host receipt also covers a missed event or reopened view. */
function follow(boardId: string, record: RecordState, turn: AssistTurn) {
  const sdk = window.app.agent, sessionId = turn.sessionId;
  if (turn.status !== 'running' || !sessionId) return;
  if (!sdk) {
    finish(boardId, record, turn, 'failed', 'unsupported_host');
    return;
  }
  const stream = { phase: 'thinking' as 'thinking' | 'writing', preview: '', startedAtMs: turn.started,
    cancel: () => sdk.cancel(sessionId, turn.id) };
  running.set(turn.id, stream);
  let reading = false;
  function stop() { clearInterval(timer); sdk?.offEvent(event); }
  async function read() {
    if (turn.status !== 'running') { stop(); return; }
    if (reading) return;
    reading = true;
    try {
      const receipt = await sdk!.turnText(sessionId!, turn.id, turn.kind === 'compact');
      if (turn.status !== 'running' || !receipt.terminalStatus) return;
      stop();
      if (receipt.terminalStatus === 'completed' && turn.kind === 'compact') {
        if (typeof receipt.compactionApplied !== 'boolean') { finish(boardId, record, turn, 'failed', 'invalid_result'); return; }
        turn.compactionApplied = receipt.compactionApplied;
      } else if (receipt.terminalStatus === 'completed') {
        try {
          turn.result = receipt.whiteboardProposal
            ? parseProposal(receipt.whiteboardProposal, turn.context)
            : { summary: receipt.text };
          if (!turn.result.summary.trim()) throw new Error('Empty Agent response');
          if (receipt.text.trim()) turn.result.summary = receipt.text;
          turn.text = turn.result.summary;
        } catch { finish(boardId, record, turn, 'failed', 'invalid_result'); return; }
      }
      finish(boardId, record, turn, receipt.terminalStatus);
    } catch (reason) {
      if (/unknown miniapp agent run|unknown agent run|agent run not found|does not belong/i.test(String(reason))) {
        stop(); finish(boardId, record, turn, 'failed', 'interrupted');
      }
    } finally { reading = false; }
  }
  function event(data: BoardAgentEvent) {
    if (data.sessionId !== sessionId || data.turnId !== turn.id) return;
    if (data.sourceEvent === 'text-chunk' && data.contentType !== 'thinking' && data.text) {
      stream.phase = 'writing'; stream.preview += data.text; notify(record);
    } else if (data.sourceEvent === 'model-round-started') {
      stream.phase = 'thinking'; stream.preview = ''; notify(record);
    } else if (data.sourceEvent?.startsWith('dialog-turn-')) void read();
  }
  sdk.onEvent(event);
  const timer = window.setInterval(() => void read(), 3000);
  void read();
}
export const assistant = {
  async get(id: string) {
    const record = await load(id);
    for (const turn of record.state.turns) if (turn.status === 'running' && turn.sessionId && !running.has(turn.id)) follow(id, record, turn);
    if (record.state.modelName) return record.state;
    const [model] = await window.app.ai.getModels();
    record.state = { ...record.state, modelName: model?.modelName || model?.model_name || model?.name };
    return record.state;
  },
  subscribe(id: string, fn: () => void) {
    let active = true;
    void load(id).then(record => { if (active) record.listeners.add(fn); }, () => {});
    return () => { active = false; void load(id).then(record => record.listeners.delete(fn), () => {}); };
  },
  progress: (id: string) => running.get(id),
  async run({ documentId, runId, message, context, appliedDiagrams }: {documentId: string; runId: string; message: string; context: AssistContext;
    appliedDiagrams?: {turnId: string; source: string; elementIds: string[]}[]}) {
    const record = await load(documentId);
    if (record.state.turns.some(turn => turn.status === 'running')) throw new Error('Board assistant is busy');
    const compaction = message.trim() === '/compact';
    if (compaction && (!record.state.sessionId || !record.state.turns.some(t => t.sessionId === record.state.sessionId && !t.kind && t.status === 'completed'))) {
      throw new Error('nothing_to_compact');
    }
    const { boardSelection, ...rest } = context;
    const compact = { ...rest, ...(boardSelection ? { boardSelection: { ...boardSelection, imageDataUrl: '' } } : {}) };
    const turn: AssistTurn = { id: runId, kind: compaction ? 'compact' : undefined, started: Date.now(), context: compact, message, status: 'running', text: '' };
    record.state.turns.push(turn);
    running.set(runId, { phase: 'waiting', preview: '', startedAtMs: turn.started });
    notify(record);
    try {
      await persist(documentId, record);
      const sdk = window.app.agent;
      if (!sdk?.ensureSession || !sdk.run) throw new Error('unsupported_whiteboard_agent');
      const options = { sessionId: record.state.sessionId, appDataWorkspace: boardWorkspace(documentId),
        sessionName: context.title, model: 'primary', enableTools: true };
      const session = await sdk.ensureSession(options);
      if (session.whiteboardAgentVersion !== 1 || (compaction && session.whiteboardSessionVersion !== 1)) throw new Error('unsupported_whiteboard_agent');
      record.state.sessionId = session.sessionId;
      if (turn.status !== 'running') return record.state;
      const objects = [...context.selectedNotes.map(note => ({ ...note, type: 'note' })), ...(boardSelection?.elements ?? [])];
      const contextFiles = [{name: 'objects.jsonl', content: objects.map(obj => JSON.stringify(obj)).join('\n')}];
      if (appliedDiagrams?.length) {
        contextFiles.push({name: 'applied-mermaid.jsonl', content: appliedDiagrams.map(diagram => JSON.stringify(diagram)).join('\n')});
      }
      if (!options.sessionId) {
        const previous = record.state.turns.filter(t => t.status === 'completed').slice(-8)
          .map(t => JSON.stringify({request:t.message, answer:t.result?.summary ?? t.text}));
        if (previous.length) contextFiles.push({name:'previous-discussion.jsonl',content:previous.join('\n')});
      }
      // Persist both IDs before dispatch so a detached view can recover the host receipt.
      turn.sessionId = session.sessionId;
      await persist(documentId, record);
      if (turn.status !== 'running') return record.state;
      const handle = await sdk.run(compaction ? '/compact' : JSON.stringify({request:message, scope:context.boardRequest.scope, board:context.title}), {
        ...options, sessionId:session.sessionId, runId, displayText:message, contextFiles: compaction ? [] : contextFiles,
        imageContexts: boardSelection?.imageDataUrl ? [{id:runId, data_url:boardSelection.imageDataUrl, mime_type:'image/png'}] : [],
      });
      if (handle.turnId !== runId || handle.sessionId !== session.sessionId) throw new Error('Unexpected Agent turn identity');
      if (turn.status !== 'running') await sdk.cancel(handle.sessionId, handle.turnId);
      else follow(documentId, record, turn);
    } catch (error) {
      finish(documentId, record, turn, 'failed', String(error).includes('unsupported_whiteboard_agent') ? 'unsupported_host' : 'request');
    }
    return record.state;
  },
  async clear(id: string) {
    const record = await load(id);
    if (record.state.turns.some(t => t.status === 'running')) throw new Error('Board assistant is busy');
    await record.writing;
    const {sessionId, turns} = record.state;
    // A closed view can finish the same fenced reset on reopen.
    await window.app.storage.set(key(id), {version: 1, clearPending: true, turns, sessionId});
    try {
      await clearHostHistory(id, sessionId, turns);
    } catch (error) {
      // Leave the conversation usable when the host rejects the reset.
      await persist(id, record);
      throw error;
    }
    record.state = {...record.state, turns: []};
    notify(record);
    // After the host acknowledges, a failed local write must leave the replay marker intact.
    await persist(id, record);
    return record.state;
  },
  async diagramSession(id: string, title: string, producingSession?: string) {
    if (producingSession) return producingSession;
    const record = await load(id);
    if (record.state.sessionId) return record.state.sessionId;
    // A pre-Agent proposal has no producing session. Associate it with the board on first apply.
    const sdk = window.app.agent;
    if (!sdk?.ensureSession) throw new Error('unsupported_whiteboard_agent');
    const session = await sdk.ensureSession({appDataWorkspace: boardWorkspace(id), sessionName: title, model: 'primary', enableTools: true});
    record.state.sessionId = session.sessionId;
    await persist(id, record);
    return session.sessionId;
  },
  async propose(context: AssistContext, id: string, summary: string, edits: unknown) {
    const record = await load(context.documentId);
    const result = parseProposal({ summary, drawingEdits: edits }, context);
    const previous = record.state.turns.find(turn => turn.id === id);
    if (previous) {
      if (JSON.stringify(previous.result) !== JSON.stringify(result)) throw new Error('Request ID already used for a different edit');
      await record.writing;
      return;
    }
    const turn: AssistTurn = { id, origin: 'hostAgent', started: Date.now(), status: 'completed', message: summary, text: '', context, result };
    record.state.turns.push(turn);
    try { await persist(context.documentId, record); }
    catch (error) { record.state.turns = record.state.turns.filter(t => t !== turn); throw error; }
    notify(record);
  },
  async cancel(id: string, runId: string) {
    const record = await load(id), turn = record.state.turns.find(t => t.id === runId);
    if (turn?.status === 'running') {
      await running.get(runId)?.cancel?.();
      if (turn.status === 'running') turn.status = 'cancelled';
      running.delete(runId); notify(record); await persist(id, record);
    }
    return record.state;
  },
};
