import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TerminalOutputRenderer, type TerminalOutputHost, type TerminalOutputRendererHandle } from '../src/terminal/TerminalOutputRenderer';
import { FlowChatScenarios } from '../../../design-system/apps/design-lab/src/preview/FlowChatScenarios';
import { I18nContext } from '../../../design-system/apps/design-lab/src/i18n/I18nProvider';
import { messages } from '../../../design-system/apps/design-lab/src/i18n/messages';
import { translateFromCatalog } from '../../../design-system/apps/design-lab/src/i18n/core.mjs';

// Stub xterm while exercising the published terminal renderer, normalization,
// host lifecycle, and the reference playback that consumes it.
const terminals = vi.hoisted(() => [] as Array<any>);
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    options: Record<string, unknown>;
    text = '';
    rows = 4;
    dimensions = { css: { cell: { height: 17 } } };
    onFrame = () => {};
    dispose = vi.fn();
    write = vi.fn((text: string, callback?: () => void) => { this.text += text; callback?.(); });
    reset = vi.fn(() => { this.text = ''; });
    clear = vi.fn();
    loadAddon = vi.fn();
    open = vi.fn();
    refresh = () => this.onFrame();
    onRender(callback: () => void) { this.onFrame = callback; return { dispose: vi.fn() }; }
    get buffer() {
      const lines = this.text.split('\n');
      return { active: { viewportY: 0, baseY: 0, length: lines.length, getLine: (row: number) => ({ translateToString: () => lines[row] ?? '' }) } };
    }
    constructor(options: Record<string, unknown>) { this.options = options; terminals.push(this); }
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  terminals.length = 0;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
  container = document.createElement('div'); document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

it.each(['standalone', 'embedded'] as const)('the %s terminal view preserves output, surface colors and host bindings', (surface) => {
  container.style.color = 'rgb(120, 120, 120)';
  let updateTheme = () => {};
  const unsubscribe = vi.fn();
  const unregister = vi.fn();
  const host: TerminalOutputHost = {
    getColors: vi.fn(() => ({})),
    subscribe: (listener) => { updateTheme = listener; return unsubscribe; },
    registerActions: vi.fn(() => unregister),
  };
  const ref = createRef<TerminalOutputRendererHandle>();
  const render = (content: string) => act(() => root.render(<TerminalOutputRenderer ref={ref} host={host} content={content} maxRows={4} surface={surface} />));
  render('one\n');
  const terminal = terminals[0];
  expect(terminal.text).toBe('one');
  expect(terminal.options.allowTransparency).toBe(surface === 'embedded');
  expect(terminal.options.theme).toEqual(surface === 'embedded'
    ? { background: 'transparent', foreground: 'rgb(120, 120, 120)' } : {});
  render('one\ntwo\n');
  expect(terminals).toHaveLength(1);
  expect(terminal.write.mock.lastCall[0]).toBe('\ntwo');
  expect(ref.current?.getVisibleText()).toBe('one\ntwo');
  render('replaced\n');
  expect(terminal.text).toBe('replaced');
  container.querySelector<HTMLElement>('.terminal-output-renderer__xterm-host')!.style.color = 'rgb(90, 90, 90)';
  act(() => updateTheme());
  expect(host.getColors).toHaveBeenCalledTimes(3);
  expect(terminal.options.theme).toEqual(surface === 'embedded'
    ? { background: 'transparent', foreground: 'rgb(90, 90, 90)' } : {});
  act(() => root.render(null));
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(unregister).toHaveBeenCalledOnce();
  expect(terminal.dispose).toHaveBeenCalledOnce();
});

it.each(['host', 'surface'] as const)('changing the terminal %s restores existing output and releases old bindings', (changed) => {
  const unsubscribe = vi.fn();
  const host: TerminalOutputHost = { getColors: () => ({}), subscribe: () => unsubscribe };
  const ref = createRef<TerminalOutputRendererHandle>();
  act(() => root.render(<TerminalOutputRenderer ref={ref} host={host} content="existing output" />));
  act(() => root.render(<TerminalOutputRenderer ref={ref}
    host={changed === 'host' ? { ...host } : host}
    surface={changed === 'surface' ? 'embedded' : 'standalone'}
    content="existing output" />));
  expect(terminals).toHaveLength(2);
  expect(terminals[0].dispose).toHaveBeenCalledOnce();
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(ref.current?.getVisibleText()).toBe('existing output');
});

it('Public card reference playback retains the real card and manual state; Replay resets the scene', async () => {
  act(() => root.render(<I18nContext.Provider value={{ locale: 'en-US', setLocale: () => {}, t: (key, params) => translateFromCatalog(messages, 'en-US', key, params) }}>
    <FlowChatScenarios />
  </I18nContext.Provider>));
  const next = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Next step')!;
  const replay = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Replay')!;
  const thinking = container.querySelector('[data-testid="chat-thinking-panel"]');
  expect(thinking?.getAttribute('data-expanded')).toBe('true');
  expect(container.querySelector('[data-testid="chat-explore-group"]')).toBeNull();
  act(() => next.click());
  expect(thinking?.getAttribute('data-expanded')).toBe('false');
  expect(container.querySelector('[data-testid="chat-thinking-panel"]')).toBe(thinking);
  expect(container.querySelector('[data-testid="chat-explore-group"]')).not.toBeNull();
  act(() => next.click());
  const card = container.querySelector('[data-openbitfun-adapter="exec-process-tool-card"]');
  expect(card).not.toBeNull();
  const expanded = () => card?.querySelector('[data-openbitfun-part="surface"][data-openbitfun-state~="expanded"]');
  expect(expanded()).toBeNull();
  act(() => next.click());
  expect(expanded()).toBeNull();
  await act(async () => { next.click(); });
  expect(expanded()).toBeNull();
  await act(async () => { card!.querySelector<HTMLElement>('[data-openbitfun-part="surface"]')!.click(); });
  await act(async () => { await vi.dynamicImportSettled(); });
  expect(container.querySelector('[data-openbitfun-adapter="exec-process-tool-card"]')).toBe(card);
  expect(expanded()).not.toBeNull();
  expect(container.querySelector('.terminal-output-renderer__xterm-host')).not.toBeNull();
  act(() => next.click());
  // Completion preserves the reader's explicit expansion.
  act(() => next.click());
  expect(expanded()).not.toBeNull();
  expect(next.disabled).toBe(true);
  act(() => replay.click());
  expect(container.querySelector('[data-openbitfun-adapter="exec-process-tool-card"]')).not.toBe(card);
  expect(container.querySelector('[data-openbitfun-part="surface"][data-openbitfun-state~="expanded"]')).toBeNull();
});
