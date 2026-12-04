import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { Download, Plus, Sparkles, Pencil, PanelsTopLeft } from 'lucide-react';
import { Button, IconButton, MenuPopover } from '@openbitfun/ui';
import '@openbitfun/theme-openbitfun/default.css';
import '@openbitfun/ui/styles.css';
import { CrewBoardCanvas, type BoardCreatePreview } from './CrewBoardCanvas';
import { CrewBoardAIPanel } from './CrewBoardAIPanel';
import type { BoardNotePatch } from './boardModel';
import { exportCrewBoard } from './boardExport';
import { loadBoards, updateBoard, openBoard, type BoardEntry } from './storage';
import { exposeBoard } from './boardAgent';
import { useI18n } from './i18n';
import { crewChromeProtocol, crewExportFormats, type CrewChromeIntent, type CrewChromeState, type CrewExportFormat } from './crewChrome';
import './workbench.scss';

type Resource = Awaited<ReturnType<typeof openBoard>>;
type NameDialog = CrewChromeState['rename'];
function Workbench({ board, resource, boards, change, manage, nativeChrome, nameDialog, submitName, cancelName }: {
  board: BoardEntry; resource: Resource; boards: BoardEntry[]; change(id: string): void; manage(id: string | null): void;
  nativeChrome: boolean; nameDialog: NameDialog; submitName(value: string): Promise<void>; cancelName(): void;
}) {
  const { t } = useI18n();
  const [ai, setAI] = useState(false), [menu, setMenu] = useState(false), [error, setError] = useState('');
  const [downloadNotice, setDownloadNotice] = useState('');
  useEffect(() => {
    const received = (event: { state: string; filename: string }) => {
      if (event.state === 'finished') setDownloadNotice(t('personal.downloaded', { name: event.filename }));
      if (event.state === 'failed') setError(t('personal.downloadFailed'));
    };
    window.app.on('whiteboard:download', received);
    return () => window.app.off('whiteboard:download', received);
  }, [t]);
  const [selected, setSelected] = useState<string[]>([]);
  const [patches, setPatches] = useState<readonly BoardNotePatch[]>([]);
  const [creates, setCreates] = useState<BoardCreatePreview>();
  const preview = useCallback((p: readonly BoardNotePatch[], c?: BoardCreatePreview) => { setPatches(p); setCreates(c); }, []);
  const visible = useRef<() => string[]>(null), saveDraft = useRef<() => void>(null), anchor = useRef<HTMLButtonElement>(null);
  const sync = useCallback(async () => { saveDraft.current?.(); await resource.flush(); await resource.refresh(); }, [resource]);
  const [archiveFailed, setArchiveFailed] = useState(false);
  const recordMermaid = useCallback(async () => {
    try { await resource.recordMermaid(); setArchiveFailed(false); }
    catch { setArchiveFailed(true); }
  }, [resource]);
  useEffect(() => { void recordMermaid(); }, [recordMermaid]);
  const selection = useRef(selected);
  selection.current = selected;
  useEffect(() => exposeBoard({ id: board.id, title: board.title, model: resource.model, selection: () => selection.current,
    sync, showPanel: () => setAI(true) }), [board.id, board.title, resource, sync]);
  const status = useSyncExternalStore(resource.subscribe, resource.status);
  async function afterSave(action: () => void) {
    try { await sync(); action(); } catch { setError(t('personal.storageError')); }
  }
  async function download(format: CrewExportFormat) {
    setMenu(false); setDownloadNotice('');
    try {
      await sync();
      const file = await exportCrewBoard(resource.model, format);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file); link.download = board.title.replace(/[/\\:*?"<>|]/g, '-') + '.' + format;
      document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    } catch (e) { setError(t('export.failed', { reason: String(e) })); }
  }
  const statusText = downloadNotice || t(status === 'saved' ? 'doc.saved' : status === 'saving' ? 'doc.saving' : 'personal.storageError');
  const chooseBoard = (id: string) => {
    if (id !== board.id && boards.some(entry => entry.id === id)) void afterSave(() => change(id));
  };
  const createBoard = () => { void afterSave(() => manage(null)); };
  const retrySave = () => { void afterSave(() => setError('')); };
  const toggleAssistant = () => { preview([]); setAI(value => !value); };
  const handleIntent = useRef<((intent: CrewChromeIntent) => void) | null>(null);
  handleIntent.current = intent => {
    if (intent?.activeId !== board.id || !intent.action) return;
    const action = intent.action;
    if (nameDialog) {
      if (action.type === 'submitName' && typeof action.title === 'string') void submitName(action.title);
      if (action.type === 'cancelName') cancelName();
      return;
    }
    switch (action.type) {
      case 'choose': chooseBoard(action.id); break;
      case 'rename': manage(board.id); break;
      case 'create': createBoard(); break;
      case 'export': if (crewExportFormats.includes(action.format)) void download(action.format); break;
      case 'retrySave': if (status === 'error') retrySave(); break;
      case 'toggleAssistant': toggleAssistant(); break;
    }
  };
  useEffect(() => {
    if (!nativeChrome) return;
    const receive = (intent: CrewChromeIntent) => handleIntent.current?.(intent);
    window.app.on(crewChromeProtocol.action, receive);
    return () => window.app.off(crewChromeProtocol.action, receive);
  }, [nativeChrome]);
  const chromeState = nativeChrome ? JSON.stringify({
    type: crewChromeProtocol.state,
    state: {
      boards, activeId: board.id, status: statusText, saveFailed: status === 'error', assistantOpen: ai,
      rename: nameDialog,
      labels: {
        board: t('personal.name'), add: t('personal.new'), retry: t('personal.retry'),
        export: t('export.action'), assistant: t('ai.open'), cancel: t('personal.cancel'), confirm: t('boardAI.confirm'),
        excalidraw: t('export.excalidraw'), png: t('export.png'), svg: t('export.svg'),
      },
    } satisfies CrewChromeState,
  }) : '';
  useEffect(() => { if (chromeState) window.parent.postMessage(JSON.parse(chromeState), '*'); }, [chromeState]);
  return <main className="openbitfun-crew-workspace__editor" data-ai-open={ai}>
    {!nativeChrome && <header className="openbitfun-crew-workspace__editor-chrome">
      <PanelsTopLeft size={17} aria-hidden />
      <select aria-label={t('personal.name')} value={board.id} onChange={e => chooseBoard(e.target.value)}>
        {boards.map(b => <option value={b.id} key={b.id}>{b.title}</option>)}</select>
      <IconButton size="sm" icon={<Pencil size={14} />} aria-label={t('personal.name')} onClick={() => manage(board.id)} />
      <IconButton size="sm" icon={<Plus size={16} />} aria-label={t('personal.new')} onClick={createBoard} />
      <span className="board-status" role="status">{statusText}</span>
      {status === 'error' && <Button size="sm" onClick={retrySave}>{t('personal.retry')}</Button>}
      <IconButton ref={anchor} icon={<Download size={17} />} title={t('export.action')} aria-label={t('export.action')} aria-expanded={menu} onClick={() => setMenu(!menu)} />
      <MenuPopover anchorRef={anchor} open={menu} onClose={() => setMenu(false)} aria-label={t('export.action')}
        items={crewExportFormats.map(id => ({ id, label: t('export.' + id), onSelect: () => void download(id) }))} />
      <IconButton icon={<Sparkles size={17} />} aria-label={t('ai.open')} title={t('ai.open')} aria-pressed={ai} onClick={toggleAssistant} />
    </header>}
    {archiveFailed && <div role="alert">{t('boardAI.archiveFailed')} <Button size="sm" onClick={() => void recordMermaid()}>{t('personal.retry')}</Button></div>}
    {error && <div role="alert" onClick={() => setError('')}>{error}</div>}
    <div className="openbitfun-crew-workspace__board-layout" data-ai-open={ai && !nativeChrome}>
      <CrewBoardCanvas model={resource.model} onSelectionChange={setSelected} preview={patches} previewCreates={creates}
        flushForExportRef={saveDraft} visibleIdsRef={visible} refreshBeforeReplace={sync}/>
      {ai && <CrewBoardAIPanel native={nativeChrome} boardId={board.id} title={board.title} model={resource.model} selectedIds={selected}
        getVisibleIds={() => visible.current?.() ?? []} onPreview={preview} refreshBeforeApply={sync} recordMermaid={recordMermaid}/>}
    </div>
  </main>;
}
function App() {
  const {t} = useI18n(), [boards, setBoards] = useState<BoardEntry[]>([]), [id, setId] = useState('');
  const [resource, setResource] = useState<Resource>(), [error, setError] = useState(false), [retry, setRetry] = useState(0);
  const [editing, setEditing] = useState<string | null | undefined>(), [title, setTitle] = useState(''), [busy, setBusy] = useState(false);
  const [nativeChrome, setNativeChrome] = useState(false);
  const writingName = useRef(false);
  const localBoards = boards.map(b => ({ ...b, title: b.title || t('personal.default') }));
  const board = localBoards.find(b => b.id === id);
  const ready = Boolean(board && resource?.id === board.id);
  useEffect(() => {
    const enable = () => setNativeChrome(true);
    window.app.on(crewChromeProtocol.ready, enable);
    if (window.parent === window) window.parent.postMessage({ type: crewChromeProtocol.probe }, '*');
    return () => window.app.off(crewChromeProtocol.ready, enable);
  }, []);
  useEffect(() => {
    if (nativeChrome && !ready) window.parent.postMessage({ type: crewChromeProtocol.state, state: null }, '*');
  }, [nativeChrome, ready]);
  useEffect(() => {
    let active = true;
    loadBoards().then(list => { if (active) {setBoards(list); setId(i => i || list[0].id);} }, () => active && setError(true));
    return () => { active = false; };
  }, [retry]);
  useEffect(() => {
    if (!id) return;
    let active = true, opened: Resource | undefined;
    setResource(undefined);
    openBoard(id).then(r => { if (active) {opened = r; setResource(r);} else r.close(); }, () => active && setError(true));
    return () => { active = false; opened?.close(); };
  }, [id, retry]);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!nativeChrome && editing !== undefined) dialog.current?.showModal(); }, [editing, nativeChrome]);
  const manage = (target: string | null) => { setTitle(target ? board!.title : ''); setEditing(target); };
  const nameDialog: NameDialog = editing === undefined ? null : { kind: editing ? 'rename' : 'create', title, busy };
  const cancelName = () => { if (!writingName.current) setEditing(undefined); };
  async function submitName(value: string) {
    if (editing === undefined || !value.trim() || writingName.current) return;
    writingName.current = true;
    setBusy(true);
    try { const {next, entry} = await updateBoard(editing, value.trim()); setBoards(next); setId(entry.id); setEditing(undefined); }
    catch { setError(true); } finally { writingName.current = false; setBusy(false); }
  }
  return <>{error && <div role="alert">{t('personal.storageError')} <Button onClick={() => {setError(false);setRetry(i => i + 1);}}>{t('personal.retry')}</Button></div>}
    {board && resource?.id === board.id ? <Workbench key={board.id} {...{board, boards: localBoards, resource, manage, nativeChrome, nameDialog, submitName, cancelName}} change={setId}/> : !error && <p role="status">{t('board.loading')}</p>}
    {!nativeChrome && editing !== undefined && <dialog ref={dialog} onClose={cancelName} onCancel={event => { if (writingName.current) event.preventDefault(); }}>
      <form onSubmit={e => { e.preventDefault(); void submitName(title); }}>
        <label>{t(editing ? 'personal.name' : 'personal.new')}<input autoFocus value={title} onChange={e => setTitle(e.target.value)}/></label>
        <footer><Button type="button" disabled={busy} onClick={cancelName}>{t('personal.cancel')}</Button>
        <Button type="submit" variant="primary" disabled={!title.trim() || busy}>{t('boardAI.confirm')}</Button></footer></form>
    </dialog>}</>;
}
function appearance() {
  document.documentElement.dataset.colorScheme = document.documentElement.dataset.openbitfunAppearanceMode || 'light';
}
appearance();
new MutationObserver(appearance).observe(document.documentElement, { attributes: true, attributeFilter: ['data-openbitfun-appearance-mode'] });
createRoot(document.getElementById('root')!).render(<App/>);
