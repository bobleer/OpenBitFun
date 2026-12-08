import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { injectedScript, readSource } from '../../../scripts/test-support/miniapp-bridge.mjs';

const assets = 'src/crates/contracts/product-domains/src/miniapp/builtin/assets/mind-map';
const vendorAssets = 'src/nsh-ui/assets/vendor';
const sdk = injectedScript({ app_id_esc: '"builtin-mind-map"' });
let server, browser, url;

// Exercise the compiled offline bundle with the actual MiniApp SDK. Only the
// host transport and Agent turn receipts are fixtures.
function initHost() {
  window.hostCalls = [];
  window.postMessage = ({ id, method, params, type, requestId, ok, value, error: bridgeError, state }) => {
    if (type === 'openbitfun:crew-chrome-probe' && window.enableNativeChrome) {
      queueMicrotask(() => dispatchEvent(new MessageEvent('message', {source:window, data:{type:'openbitfun:event', event:'whiteboard:chrome-ready', payload:null}})));
      return;
    }
    if (type === 'openbitfun:crew-chrome-state') {
      window.crewChrome = state;
      return;
    }
    if (type === 'openbitfun:crew-assistant-state') {
      window.crewAssistant = state;
      return;
    }
    if (type === 'openbitfun:miniapp-agent-response') {
      dispatchEvent(new CustomEvent('fixture-agent-' + requestId, { detail: {ok, value, error: bridgeError} }));
      return;
    }
    if (!id) return;
    let result = null, error;
    window.hostCalls.push({ method, params });
    if (method === 'worker.call') {
      const {key, value} = params.params;
      if (params.method === 'storage.get') result = JSON.parse(localStorage.getItem(key));
      else if (params.method === 'storage.set') {
        if (window.failEmptyWrite && key.startsWith('whiteboard.ai.') && value.turns.length === 0 && !value.clearPending) {
          window.failEmptyWrite = false;
          error = {message:'Fixture transcript write interrupted'};
        } else localStorage.setItem(key, JSON.stringify(value));
      }
    } else if (method === 'ai.getModels') result = [{ name: 'Fixture model' }];
    else if (method === 'agent.ensureSession') {
      result = {sessionId: params.sessionId ?? 'fixture-' + params.appDataWorkspace, whiteboardAgentVersion: window.oldHost ? undefined : 1, whiteboardSessionVersion: window.oldHost ? undefined : 1};
    } else if (method === 'agent.whiteboardSession') {
      if (params.action === 'recordMermaid') {
        if (window.failArchive) error = {message: 'Fixture disk unavailable'};
        else localStorage.setItem('fixture-file/' + params.sessionId + '/' + params.turnId + '.mmd', params.source);
      }
      if (params.action === 'clear' && window.rejectClear) error = {message: 'Session busy'};
    } else if (method === 'agent.run') {
      result = {sessionId: params.sessionId, turnId: params.runId};
      const key = 'fixture-run-' + params.sessionId + '/' + params.runId;
      const proposal = window.nextReply ?? { summary: 'Review the proposal.', boardCreates: {
        notes: [{ref:'goal',text:'Personal knowledge base',group:'Goal'}, {ref:'read',text:'Gather reading notes',group:'Ideas'}, {ref:'link',text:'Connect ideas',group:'Ideas'}],
        arrows:[{from:'goal',to:'read'},{from:'goal',to:'link'}],
        mermaid: 'flowchart LR\n  A[Collect] --> B[Reflect]\n  B --> C[Reuse]',
      } };
      const receipt = params.prompt === '/compact' ? {text:'', compactionApplied:window.compactionApplied ?? true} : window.textOnly ? {text:JSON.stringify(proposal)} : {text:proposal.summary, whiteboardProposal:proposal};
      localStorage.setItem(key, JSON.stringify({ready:Date.now() + (window.runDelay ?? 50), receipt:{...receipt, terminalStatus:'completed'}}));
      if (!window.skipEvent) setTimeout(() => dispatchEvent(new MessageEvent('message', {source:window, data:{
        type:'openbitfun:event', event:'agent:event', payload:{...result, sourceEvent:'dialog-turn-completed'},
      }})), window.runDelay ?? 50);
    } else if (method === 'agent.turnText' || method === 'agent.cancel') {
      const key = 'fixture-run-' + params.sessionId + '/' + params.turnId;
      const entry = JSON.parse(localStorage.getItem(key));
      if (!entry) error = {message:'Unknown MiniApp agent run'};
      else if (method === 'agent.cancel') localStorage.setItem(key, JSON.stringify({ready:0,receipt:{text:'',terminalStatus:'cancelled'}}));
      else result = Date.now() >= entry.ready ? entry.receipt : {text:''};
    } else error = {message:'Unexpected method ' + method};
    queueMicrotask(() => dispatchEvent(new MessageEvent('message',{source:window,data:{id,result,error}})));
  };
}
before(async () => {
  const bootstrap = '<script>(' + initHost.toString() + ')()</script><script>' + sdk + '</script>';
  const policy = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; connect-src 'self'; img-src data: blob:; font-src data:;\">";
  const mermaid = readSource(vendorAssets + '/mermaid-11.17.2/mermaid.min.js').replace(
    'globalThis.__esbuild_esm_mermaid_nm',
    '(globalThis.__esbuild_esm_mermaid_nm||__esbuild_esm_mermaid_nm)',
  );
  const runtime = '(()=>{\n' + mermaid + '\n})();\n' + readSource(vendorAssets + '/session-whiteboard.js');
  const html = readSource(assets + '/index.html').replace('<head>', () => '<head>' + policy + '<style>' + readSource(assets + '/style.css') + '</style>' + bootstrap)
    .replace('</body>', () => '<script type="module">' + runtime + '</script></body>');
  assert.ok(Buffer.byteLength(html) < 16 * 1024 * 1024, 'Compiled document must fit in one MiniApp IPC frame');
  server = createServer((_req, res) => { res.writeHead(200, {'content-type':'text/html; charset=utf-8'}); res.end(html); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  url = 'http://127.0.0.1:' + server.address().port;
  const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await chromium.launch({ executablePath: process.env.WHITEBOARD_CHROME || (existsSync(macChrome) ? macChrome : undefined) });
});
after(async () => { await browser?.close(); server?.close(); });

async function board(t, legacy, nativeChrome = false) {
  const context = await browser.newContext({ viewport: {width:1280,height:760}, acceptDownloads:true });
  t.after(() => context.close());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  if (legacy) await page.addInitScript(data => localStorage.setItem('mind-maps', JSON.stringify(data)), legacy);
  if (nativeChrome) await page.addInitScript(() => { window.enableNativeChrome = true; });
  await page.goto(url);
  return page;
}
async function chromeAction(page, action, staleId) {
  await page.evaluate(({action, staleId}) => dispatchEvent(new MessageEvent('message', {source:window, data:{
    type:'openbitfun:event', event:'whiteboard:chrome-action', payload:{activeId:staleId ?? window.crewChrome.activeId, action},
  }})), { action, staleId });
}
async function assistantAction(page, command) {
  await page.evaluate(command => dispatchEvent(new MessageEvent('message', {source:window, data:{
    type:'openbitfun:event', event:'whiteboard:assistant-action', payload:{boardId:window.crewAssistant.boardId, command},
  }})), command);
}
test('native chrome switches and exports boards while Excalidraw owns drawing and history', async t => {
  const page = await board(t, null, true);
  await page.waitForFunction(() => window.crewChrome?.boards.length === 1);
  assert.equal(await page.locator('.openbitfun-crew-workspace__editor-chrome').count(), 0);
  const original = await page.evaluate(() => window.crewChrome.activeId);
  const zoom = page.locator('.reset-zoom-button');
  const initialZoom = (await zoom.innerText()).trim();
  await page.locator('.zoom-in-button').click();
  assert.notEqual((await zoom.innerText()).trim(), initialZoom);
  await zoom.click();
  assert.equal((await zoom.innerText()).trim(), initialZoom);
  const rectangle = page.getByTestId('toolbar-rectangle');
  await page.locator('.Shape').filter({has:rectangle}).click();
  assert.equal(await rectangle.isChecked(), true);
  await page.locator('[data-board-tool=note]').click();
  await page.locator('[data-crew-board-note] textarea').fill('Saved before switching');
  await chromeAction(page, { type: 'create' });
  await page.waitForFunction(() => window.crewChrome?.rename?.kind === 'create');
  assert.equal(await page.locator('dialog').count(), 0);
  await chromeAction(page, { type: 'submitName', title: 'Ideas' });
  await page.waitForFunction(() => window.crewChrome?.boards.find(board => board.id === window.crewChrome.activeId)?.title === 'Ideas');
  await chromeAction(page, { type: 'rename' }, original);
  assert.equal(await page.evaluate(() => window.crewChrome.rename), null);
  await chromeAction(page, { type: 'rename' });
  await page.waitForFunction(() => window.crewChrome?.rename?.title === 'Ideas');
  await chromeAction(page, { type: 'submitName', title: 'Reading notes' });
  await page.waitForFunction(() => window.crewChrome?.boards.some(board => board.title === 'Reading notes') && !window.crewChrome.rename);
  await chromeAction(page, { type: 'choose', id: original });
  await page.waitForFunction(id => window.crewChrome?.activeId === id, original);
  const waiting = page.waitForEvent('download');
  await chromeAction(page, { type: 'export', format: 'excalidraw' });
  const item = await waiting;
  const scene = JSON.parse(await readFile(await item.path()));
  assert.ok(scene.elements.some(element => element.text === 'Saved before switching'));
  await chromeAction(page, { type: 'toggleAssistant' });
  await page.waitForFunction(() => window.crewChrome?.assistantOpen);
  await page.waitForFunction(() => window.crewAssistant?.modelLabel.includes('Fixture model'));
  assert.equal(await page.getByRole('complementary', {name:'Whiteboard AI'}).count(), 0);
  await assistantAction(page, { type: 'scope', scope: 'board' });
  await assistantAction(page, { type: 'prompt', text: 'Organize board ideas' });
  await page.waitForFunction(() => window.crewAssistant?.canSend);
  await assistantAction(page, { type: 'submit', text: 'Organize board ideas' });
  const turnId = await (await page.waitForFunction(() => window.crewAssistant?.turns.find(turn => turn.buttons.some(button => button.command.type === 'preview'))?.id)).jsonValue();
  await assistantAction(page, { type: 'preview', turnId });
  const plan = await (await page.waitForFunction(id => {
    const turn = window.crewAssistant?.turns.find(turn => turn.id === id);
    if (turn?.changes.some(change => change.label.includes('Connect ideas'))) return turn.changes;
  }, turnId)).jsonValue();
  const removed = plan.find(change => change.label.includes('Connect ideas'));
  await assistantAction(page, { type: 'chooseChange', turnId, id: removed.id, checked: false });
  await page.waitForFunction(({turnId, id}) => window.crewAssistant?.turns.find(turn => turn.id === turnId)?.changes.some(change => change.id === id && !change.checked),
    {turnId, id:removed.id});
  await assistantAction(page, { type: 'apply', turnId });
  await page.waitForFunction(id => window.crewAssistant?.turns.find(turn => turn.id === id)?.applied, turnId);
  const afterApply = page.waitForEvent('download');
  await chromeAction(page, { type: 'export', format: 'excalidraw' });
  const applied = JSON.parse(await readFile(await (await afterApply).path()));
  assert.ok(applied.elements.some(element => element.text?.includes('Gather reading notes')));
  assert.ok(applied.elements.every(element => !element.text?.includes('Connect ideas')));
  const undo = page.getByRole('button', {name:'Undo', exact:true});
  const redo = page.getByRole('button', {name:'Redo', exact:true});
  await undo.click();
  const undoExport = page.waitForEvent('download');
  await chromeAction(page, { type:'export', format:'excalidraw' });
  const reverted = JSON.parse(await readFile(await (await undoExport).path()));
  assert.ok(reverted.elements.every(element => !element.text?.includes('Gather reading notes')));
  await redo.click();
  assert.equal(await redo.isDisabled(), true);
  await chromeAction(page, { type: 'toggleAssistant' });
  await page.waitForFunction(() => window.crewChrome?.assistantOpen === false);
  await page.waitForFunction(() => window.crewAssistant === null);
});
async function download(page, kind) {
  await page.getByRole('button', {name:'Export',exact:true}).click();
  const waiting = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: new RegExp(kind, 'i') }).click();
  const item = await waiting;
  return readFile(await item.path());
}
test('the whiteboard menu keeps drawing actions and omits Excalidraw social links', async t => {
  const page = await board(t, null);
  await page.getByTestId('main-menu-trigger').click();
  const menu = page.getByTestId('dropdown-menu');
  await menu.getByTestId('clear-canvas-button').waitFor();
  assert.equal(await menu.getByText('Excalidraw links', {exact:true}).count(), 0);
  assert.equal(await menu.locator('a[href*="github.com/excalidraw"], a[href*="x.com/excalidraw"], a[href*="discord.gg"]').count(), 0);
});

test('migrates the original tree, persists native notes, and exports editable drawings and pixels', async t => {
  const legacy = {version:1,revision:'v1',maps:[{id:'r',label:'Reading notes',children:[{id:'a',label:'Synthesis',children:[]}]}]};
  const page = await board(t, legacy);
  await page.locator('.excalidraw canvas').first().waitFor();
  const scene = JSON.parse(await download(page, 'excalidraw'));
  assert.equal(scene.type, 'excalidraw');
  const arrow = scene.elements.find(el => el.type === 'arrow');
  assert.equal(arrow.startBinding.elementId, 'r'); assert.equal(arrow.endBinding.elementId, 'a');
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('mind-maps'))), legacy);
  await page.locator('[data-board-tool=note]').click();
  await page.locator('[data-crew-board-note] textarea').fill('A private idea');
  await page.locator('[data-crew-board-note] textarea').press('Escape');
  assert.equal(await page.getByRole('button', {name: 'Ask AI', exact: true}).count(), 0);
  assert.equal(await page.getByRole('button', {name: 'Whiteboard AI'}).count(), 1);
  await page.reload();
  const saved = JSON.parse(await download(page, 'excalidraw'));
  assert.ok(saved.elements.some(el => el.text === 'A private idea'));
  assert.match((await download(page, 'svg')).toString(), /<svg/);
  assert.equal((await download(page, 'png')).subarray(1, 4).toString(), 'PNG');
});
test('previews selected parts and editable Mermaid, applies once, and undoes and redoes the batch', async t => {
  const page = await board(t);
  await page.getByRole('button', {name:'Whiteboard AI'}).click();
  await page.locator('[data-openbitfun-value=board]').click();
  await page.locator('aside textarea').fill('Organize a personal knowledge base');
  await page.locator('aside button[type=submit]').click();
  await page.locator('article footer button').last().click();
  await page.locator('[data-board-preview-diagram]').waitFor();
  assert.equal(await page.locator('[data-crew-board-preview-new]').count(),3);
  assert.equal(JSON.parse(await download(page,'excalidraw')).elements.length,0);
  await page.locator('[data-board-preview-new-note] input').last().uncheck();
  await page.locator('article footer button').last().click();
  const scene = JSON.parse(await download(page,'excalidraw'));
  assert.ok(scene.elements.some(el=>el.text?.includes('Gather reading notes')));
  assert.ok(!scene.elements.some(el=>el.text?.includes('Connect ideas')));
  assert.ok(scene.elements.some(el=>el.text === 'Reflect'));
  await page.locator('.crew-board-canvas').getByRole('button',{name:'Undo',exact:true}).click();
  assert.equal(JSON.parse(await download(page,'excalidraw')).elements.length,0);
  await page.locator('.crew-board-canvas').getByRole('button',{name:'Redo',exact:true}).click();
  assert.equal(JSON.parse(await download(page,'excalidraw')).elements.length,scene.elements.length);
  await page.locator('aside textarea').fill('Explain the diagram'); await page.locator('aside button[type=submit]').click();
  await page.waitForFunction(()=>window.hostCalls.filter(call=>call.method === 'agent.run').length===2);
  const calls = await page.evaluate(()=>window.hostCalls);
  const [first, next] = calls.filter(c => c.method === 'agent.run').map(c => c.params);
  assert.equal(first.sessionId, next.sessionId);
  assert.equal(next.enableTools, true);
  assert.match(next.imageContexts[0].data_url,/^data:image\/png;base64,/);
  assert.match(next.contextFiles.find(file => file.name === 'objects.jsonl').content, /Gather reading notes/);
  assert.ok(!calls.some(c => c.method === 'ai.chat'));
  await page.reload(); await page.getByRole('button',{name:'Whiteboard AI'}).click();
  await page.getByText('Organize a personal knowledge base', {exact:true}).waitFor();
});
test('an unrecognized legacy format stays intact', async t => {
  const legacy ={version:7,maps:[]};
  const page=await board(t,legacy);
  await page.getByRole('alert').waitFor();
  assert.equal(await page.evaluate(()=>localStorage.getItem('whiteboard.index')),null);
  assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('mind-maps'))),legacy);
});

function bridge(page, method, action) {
  return page.evaluate(({ method, action }) => new Promise(resolve => {
    const requestId = crypto.randomUUID();
    window.addEventListener('fixture-agent-' + requestId, event => resolve(event.detail), { once: true });
    window.dispatchEvent(new MessageEvent('message', {source: window, data: {
      type: 'openbitfun:miniapp-agent-request', schemaVersion: 'agent.v1', requestId, method, action,
    }}));
  }), { method, action });
}

test('host agent reads objects and proposes a note rename and a reconnection, with confirmation and undo', async t => {
  const legacy = {version:1,maps:[{id:'r',label:'Root',children:[
    {id:'a',label:'First',children:[]},{id:'b',label:'Second',children:[]},
  ]}]};
  const page = await board(t, legacy);
  await page.locator('.excalidraw canvas').first().waitFor();
  const state = (await bridge(page,'observe')).value.state;
  const arrow = state.objects.find(el => el.from === 'r' && el.to === 'a');
  assert.ok(arrow);
  const detail = await bridge(page,'act',{type:'read_board',id:'a',offset:2});
  assert.equal(detail.value.text,'rst'); assert.equal(detail.value.textLength,5);
  const action = { type:'edit_board', boardId:state.boardId, revision:state.revision, requestId:'redirect',
    summary:'Redirect the edge and rename First', edits:[{id:arrow.id,from:'b',to:'a'},{id:'a',text:'Renamed'}] };
  assert.equal((await bridge(page,'act',{...action,edits:[{id:'missing',text:'oops'}]})).ok,false);
  assert.equal((await bridge(page,'act',{...action,revision:'old'})).ok,false);
  assert.equal((await bridge(page,'act',action)).value.status,'awaiting_confirmation');
  assert.equal((await bridge(page,'act',action)).value.status,'awaiting_confirmation');
  const turn = page.locator('article[data-turn-id="agent/redirect"]');
  assert.equal(await turn.count(), 1);
  await turn.getByRole('button',{name:'Preview 2 changes'}).click();
  const read = async () => JSON.parse(await download(page,'excalidraw')).elements;
  assert.equal((await read()).find(el => el.id === arrow.id).startBinding.elementId,'r');
  await turn.locator('footer button').last().click();
  let scene = await read();
  assert.equal(scene.find(el => el.id === arrow.id).startBinding.elementId,'b');
  assert.ok(scene.some(el => el.text === 'Renamed'));
  assert.equal((await bridge(page,'act',action)).value.status,'already_applied');
  await page.locator('.crew-board-canvas').getByRole('button',{name:'Undo',exact:true}).click();
  scene = await read();
  assert.equal(scene.find(el => el.id === arrow.id).startBinding.elementId,'r');
  assert.ok(scene.some(el => el.text === 'First'));
  await page.locator('.crew-board-canvas').getByRole('button',{name:'Redo',exact:true}).click();
  await page.reload();
  assert.equal((await read()).find(el => el.id === arrow.id).startBinding.elementId,'b');
});

test('whiteboard chat can edit an existing module and its bound text without replacing the diagram', async t => {
  const page = await board(t);
  await page.getByRole('button',{name:'Whiteboard AI'}).click();
  await page.locator('[data-openbitfun-value=board]').click();
  const ask = async message => { await page.locator('aside textarea').fill(message); await page.locator('aside button[type=submit]').click(); };
  const apply = async () => {
    const turn = page.locator('article').last();
    await turn.getByRole('button',{name:/Preview/}).click();
    await turn.locator('footer button').last().click();
  };
  await ask('Create a diagram'); await apply();
  const read = async () => JSON.parse(await download(page,'excalidraw')).elements;
  const initial = await read(), label = initial.find(el => el.text === 'Reflect');
  const id = label.containerId;
  assert.ok(id);
  await page.evaluate(({id}) => { window.nextReply = {summary:'Edit the review module',drawingEdits:[
    { id,shape:'diamond',text:'Review',backgroundColor:'#ddddee' },
  ]}; }, {id});
  await ask('Rename Reflect to Review and make it a diamond'); await apply();
  const edited = await read();
  assert.equal(edited.length,initial.length);
  assert.equal(edited.find(el=>el.id === id).type,'diamond');
  assert.equal(edited.find(el=>el.id === id).backgroundColor,'#ddddee');
  assert.equal(edited.find(el=>el.id === label.id).originalText,'Review');
  assert.equal(edited.find(el=>el.id === label.id).containerId,id);
  await page.locator('.crew-board-canvas').getByRole('button',{name:'Undo',exact:true}).click();
  assert.equal((await read()).find(el=>el.id === id).type,initial.find(el=>el.id === id).type);
});

test('a confirmed edit cannot overwrite a more recent label while another proposal is open', async t => {
  const page = await board(t, {version:1,maps:[{id:'root',label:'Root',children:[{id:'a',label:'A',children:[]}]}]});
  await page.locator('.excalidraw canvas').first().waitFor();
  const state = (await bridge(page,'observe')).value.state;
  const arrow = state.objects.find(el => el.type === 'arrow');
  for (const [requestId,text] of [['first','Original proposal'],['second','Latest label']]) {
    const result = await bridge(page,'act',{type:'edit_board',boardId:state.boardId,revision:state.revision,requestId,
      summary:text, edits:[{id:arrow.id,text}]});
    assert.equal(result.value.status,'awaiting_confirmation');
  }
  const latest = page.locator('[data-turn-id="agent/second"]');
  await latest.getByRole('button',{name:/Preview/}).click();
  await latest.locator('footer button').last().click();
  await page.locator('[data-turn-id="agent/first"]').getByRole('button',{name:/Preview/}).click();
  await page.getByRole('alert').filter({hasText:/changed/i}).waitFor();
  const scene = JSON.parse(await download(page,'excalidraw')).elements;
  assert.ok(scene.some(el=>el.originalText === 'Latest label' && el.containerId === arrow.id));
  assert.ok(!scene.some(el=>el.originalText === 'Original proposal'));
});

async function requestFromBoard(page, message) {
  await page.getByRole('button',{name:'Whiteboard AI'}).click();
  await page.locator('[data-openbitfun-value=board]').click();
  await page.locator('aside textarea').fill(message);
  await page.locator('aside button[type=submit]').click();
}

test('recovers a pending turn after reload and treats final text as discussion only', async t => {
  const page = await board(t);
  await page.evaluate(() => { window.runDelay = 500; window.textOnly = true; window.skipEvent = true; });
  await requestFromBoard(page, 'Explain the board');
  await page.waitForFunction(() => window.hostCalls.some(c => c.method === 'agent.run'));
  await page.reload();
  await page.getByRole('button',{name:'Whiteboard AI'}).click();
  await page.locator('article').getByText(/Personal knowledge base/).waitFor();
  assert.equal(await page.getByRole('button',{name:/Preview.*changes/}).count(), 0);
  assert.equal(await page.evaluate(() => window.hostCalls.filter(c => c.method === 'agent.run').length), 0);
});

test('stops the specific turn through the Agent bridge', async t => {
  const page = await board(t);
  await page.evaluate(() => { window.runDelay = 30_000; });
  await requestFromBoard(page,'Draft a map');
  await page.waitForFunction(() => window.hostCalls.some(c => c.method === 'agent.turnText'));
  await page.getByRole('button',{name:'Stop generating'}).click();
  await page.getByText('Stopped. You can send a new request.').waitFor();
  const calls = await page.evaluate(() => window.hostCalls);
  const run = calls.find(c => c.method === 'agent.run').params;
  assert.deepEqual(calls.find(c => c.method === 'agent.cancel').params, {sessionId:run.sessionId,turnId:run.runId});
});

test('an older host reports the missing whiteboard profile before dispatch', async t => {
  const page = await board(t);
  await page.evaluate(() => { window.oldHost = true; });
  await requestFromBoard(page, 'Create a diagram');
  await page.getByRole('alert').filter({hasText:/Update the OpenBitFun host/}).waitFor();
  assert.equal(await page.evaluate(() => window.hostCalls.some(c => c.method === 'agent.run')), false);
});

test('a board with pre-Agent history carries its discussion into the first native turn', async t => {
  const page = await board(t);
  await requestFromBoard(page, 'Old discussion');
  await page.locator('article').getByRole('button', {name:/Preview/}).waitFor();
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find(k => k.startsWith('whiteboard.ai.'));
    const legacy = JSON.parse(localStorage.getItem(key));
    delete legacy.sessionId;
    for (const turn of legacy.turns) delete turn.sessionId;
    localStorage.setItem(key, JSON.stringify(legacy));
  });
  await page.reload();
  await requestFromBoard(page, 'Continue our earlier discussion');
  await page.waitForFunction(() => window.hostCalls.some(c => c.method === 'agent.run'));
  const request = await page.evaluate(() => window.hostCalls.find(c => c.method === 'agent.run').params);
  const history = request.contextFiles.find(f => f.name === 'previous-discussion.jsonl');
  assert.equal(JSON.parse(history.content).request, 'Old discussion');
  await page.getByText('Old discussion', {exact:true}).waitFor();
});

test('records only an applied Mermaid, retries a failed save, and clears one board', async t => {
  const page = await board(t, {version:1,maps:[{id:'one',label:'One',children:[]},{id:'two',label:'Two',children:[]}]});
  const files = () => page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('fixture-file/')));
  const create = async (include) => {
    await requestFromBoard(page, 'Draw a diagram');
    const turn = page.locator('article').last();
    await turn.getByRole('button',{name:/Preview/}).click();
    await page.locator('[data-board-preview-diagram]').waitFor();
    assert.deepEqual(await files(), []);
    if (!include) await page.locator('[data-board-preview-diagram] input').uncheck();
    await turn.locator('footer button').last().click();
  };
  await create(false);
  assert.deepEqual(await files(), []);
  await page.locator('select').first().selectOption('two');
  await page.evaluate(() => { window.failArchive = true; });
  await create(true);
  await page.getByRole('alert').filter({hasText:/Mermaid source/}).waitFor();
  assert.deepEqual(await files(), []);
  await page.reload();
  await page.locator('select').first().selectOption('two');
  await page.waitForFunction(() => Object.keys(localStorage).some(k => k.startsWith('fixture-file/')));
  const keys = await files();
  assert.equal(keys.length,1);
  assert.match(keys[0],/board-two/);
  const source = await page.evaluate(k => localStorage.getItem(k),keys[0]);
  assert.match(source,/^flowchart LR\n/);
  const scene = JSON.parse(await download(page,'excalidraw'));
  await page.getByRole('button',{name:'Whiteboard AI'}).click();
  await page.getByRole('button',{name:'Clear current conversation'}).click();
  await page.getByRole('button',{name:'Cancel',exact:true}).click();
  assert.equal(await page.locator('article').count(),1);
  await page.getByRole('button',{name:'Clear current conversation'}).click();
  await page.getByRole('button',{name:'Clear conversation',exact:true}).click();
  await page.waitForFunction(() => !document.querySelector('article'));
  const elements = items => items.map(({updated, versionNonce, seed, ...content}) => content);
  assert.deepEqual(elements(JSON.parse(await download(page,'excalidraw')).elements), elements(scene.elements));
  assert.deepEqual(await files(),keys);
  await page.reload();
  await page.locator('select').first().selectOption('two');
  await page.getByRole('button',{name:'Whiteboard AI'}).click();
  assert.equal(await page.locator('article').count(),0);
  await page.locator('select').first().selectOption('one');
  await page.getByRole('button',{name:'Whiteboard AI'}).click();
  await page.getByText('Draw a diagram',{exact:true}).waitFor();
});

test('clearing can be retried after a busy host or a failed local write', async t => {
  const page = await board(t);
  await requestFromBoard(page, 'Remember this');
  await page.getByRole('button', {name:/Preview.*changes/}).waitFor();
  await page.getByRole('button', {name:'Clear current conversation'}).click();
  const confirm = page.getByRole('button', {name:'Clear conversation', exact:true});
  await page.evaluate(() => { window.rejectClear = true; });
  await confirm.click();
  await page.getByRole('alert').waitFor();
  await page.getByText('Remember this', {exact:true}).waitFor();
  await page.evaluate(() => { window.rejectClear = false; window.failEmptyWrite = true; });
  await confirm.click();
  await page.waitForFunction(() => {
    const key = Object.keys(localStorage).find(k => k.startsWith('whiteboard.ai.'));
    return JSON.parse(localStorage.getItem(key)).clearPending && !window.failEmptyWrite;
  });
  await page.reload();
  await page.getByRole('button', {name:'Whiteboard AI'}).click();
  await page.waitForFunction(() => {
    const key = Object.keys(localStorage).find(k => k.startsWith('whiteboard.ai.'));
    const value = JSON.parse(localStorage.getItem(key));
    return !value.clearPending && value.turns.length === 0 && value.sessionId;
  });
  assert.equal(await page.locator('article').count(), 0);
});

test('/compact on a new board explains the empty history without creating a session', async t => {
  const page = await board(t);
  await page.getByRole('button', {name:'Whiteboard AI'}).click();
  await page.locator('aside textarea').fill('/compact');
  await page.locator('aside button[type=submit]').click();
  await page.getByRole('alert').filter({hasText:'There is no Agent conversation to compact yet.'}).waitFor();
  assert.equal(await page.evaluate(() => window.hostCalls.some(c => c.method === 'agent.run' || c.method === 'agent.ensureSession')), false);
});

test('/compact targets the current session without a selection and retains the conversation', async t => {
  const page = await board(t);
  await requestFromBoard(page,'Design a map');
  await page.getByRole('button',{name:/Preview.*changes/}).waitFor();
  await page.locator('[data-openbitfun-value=selection]').click();
  await page.locator('aside textarea').fill('/compact');
  await page.locator('aside button[type=submit]').click();
  await page.getByText('Conversation context compacted. Your messages are still available here.').waitFor();
  const [chat,compact] = await page.evaluate(() => window.hostCalls.filter(c => c.method === 'agent.run').map(c=>c.params));
  assert.equal(compact.prompt,'/compact');
  assert.equal(compact.sessionId,chat.sessionId);
  assert.deepEqual(compact.contextFiles,[]);
  assert.deepEqual(compact.imageContexts,[]);
  await page.reload();
  await page.getByRole('button',{name:'Whiteboard AI'}).click();
  await page.getByText('Design a map',{exact:true}).waitFor();
  await page.getByText('Conversation context compacted. Your messages are still available here.').waitFor();
  await page.evaluate(() => { window.compactionApplied = false; });
  await page.locator('aside textarea').fill('/compact');
  await page.locator('aside button[type=submit]').click();
  await page.getByText('The recent conversation is already short enough to keep in context.').waitFor();
});
