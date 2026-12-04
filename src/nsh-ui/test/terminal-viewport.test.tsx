import { expect, open, test } from "nsh/test";
import { createTerminalColorOutput, TERMINAL_PALETTES } from "../src/ui/terminalColors";
import { createBackend, openSession, openSessionToolTab, openToolScene } from "./support";

test("terminal input keeps Enter behind a pending write without blocking other shells", async () => {
  const { backendConnection, installBackendConnection } = await import("../src/bridge");
  const { sendTerminalInput, terminalId, terminalTabs } = await import("../src/terminalStore");
  const connection = backendConnection();
  const tabs = terminalTabs();
  const selected = terminalId();
  const writes: Array<{ sessionId: string; data: string }> = [];
  let finishFirst = () => {};
  let firstStarted = () => {};
  let followUpStarted = () => {};
  const firstWrite = new Promise<void>(resolve => { finishFirst = resolve; });
  const started = new Promise<void>(resolve => { firstStarted = resolve; });
  const followUp = new Promise<void>(resolve => { followUpStarted = resolve; });
  installBackendConnection({ ...connection, async invoke(command, args) {
    if (command !== "terminal_write") return null;
    const request = args?.request as (typeof writes)[number];
    writes.push(request);
    if (request.sessionId === "shell-a" && request.data === "pri") {
      firstStarted();
      await firstWrite;
    } else if (request.sessionId === "shell-a") {
      followUpStarted();
    }
    return null;
  } });
  try {
    terminalTabs.set(["shell-a", "shell-b"].map(id => ({ id, title: id, status: "running", buffer: "", named: false })));
    terminalId.set("shell-a");
    sendTerminalInput("pri");
    await started;
    sendTerminalInput("nt");
    sendTerminalInput("\r");
    terminalId.set("shell-b");
    sendTerminalInput("\x03");
    await Promise.resolve();
    expect(writes).toEqual([
      { sessionId: "shell-a", data: "pri" },
      { sessionId: "shell-b", data: "\x03" },
    ]);
    finishFirst();
    await followUp;
    expect(writes.at(-1)).toEqual({ sessionId: "shell-a", data: "nt\r" });
  } finally {
    finishFirst();
    terminalTabs.set(tabs);
    terminalId.set(selected);
    installBackendConnection(connection);
  }
});

test("a full terminal history remains available after a small PTY delta and a tab replay", async () => {
  const { backendConnection, installBackendConnection } = await import("../src/bridge");
  const { getTerminalScrollback, resyncTerminal, selectTerminal, terminalTabs, terminalId } = await import("../src/terminalStore");
  const previous = backendConnection();
  const tabs = terminalTabs();
  const selected = terminalId();
  const id = "buffer-limit";
  const full = "x".repeat(199999) + "!";
  let data = full;
  let nextOffset = 0;
  installBackendConnection({ ...previous, async invoke(command) {
    if (command !== "terminal_get_history") return null;
    nextOffset += new TextEncoder().encode(data).length;
    return { data, nextOffset };
  } });
  try {
    terminalTabs.set([{ id, title: "shell", status: "running", buffer: "", named: false }]);
    await resyncTerminal(id, "");
    expect(getTerminalScrollback(id, "").length).toBe(full.length);
    data = "y";
    await resyncTerminal(id, "");
    selectTerminal(id);
    const history = getTerminalScrollback(id, "");
    expect(history.length).toBe(200000);
    expect(history.endsWith("!y")).toBe(true);
    data = "😀" + "z".repeat(199998);
    await resyncTerminal(id, "");
    selectTerminal(id);
    data = "x";
    await resyncTerminal(id, "");
    selectTerminal(id);
    const tail = getTerminalScrollback(id, "");
    expect(tail.length).toBe(199999);
    expect(tail.startsWith("z")).toBe(true);
    expect(tail.endsWith("x")).toBe(true);
  } finally {
    terminalTabs.set(tabs);
    terminalId.set(selected);
    installBackendConnection(previous);
  }
});

test("the terminal panel keeps redocking controls clear of the Windows caption buttons", async () => {
  const backend = createBackend();
  const app = await open("./fixtures/windowsCaptionApp.tsx", {
    platform: "windows", width: 1440, height: 900, host: { handlers: backend.handlers },
  });
  await openSession(app, "NSH skeleton");
  await openSessionToolTab(app, "terminal");
  const verifyControls = () => {
    const pane = app.layout("id:aux-pane-header")!;
    const dock = app.layout("aux-dock-toggle")!;
    const expand = app.layout("aux-expand")!;
    const close = app.layout("aux-close")!;
    const canvas = app.layout("id:shell-canvas")!;
    const edge = pane.y < 44 ? Math.min(pane.x + pane.width, canvas.x + canvas.width - 160) : pane.x + pane.width;
    const [left, middle, right] = [dock, expand, close].sort((a, b) => a.x - b.x);
    expect(left.x).toBeGreaterThanOrEqual(pane.x);
    expect(left.x + left.width).toBeLessThanOrEqual(middle.x);
    expect(middle.x + middle.width).toBeLessThanOrEqual(right.x);
    expect(right.x + right.width).toBeLessThanOrEqual(edge);
  };
  await app.waitFor("aux-split-handle-right");
  verifyControls();
  await app.press("aux-dock-toggle");
  await app.waitFor("aux-split-handle-bottom");
  verifyControls();
  await app.press("aux-dock-toggle");
  await app.waitFor("aux-split-handle-right");
  verifyControls();
  await app.setViewport(1030, 800);
  await app.waitFor("aux-split-handle-right");
  verifyControls();
  await app.setViewport(960, 800);
  await app.waitFor("aux-pane-sheet");
  verifyControls();
  await app.press("aux-close");
  await app.waitUntil(() => !app.shows("id:aux-pane-header"));
  expect(app.shows("id:window-caption-divider")).toBe(true);
});

const rgb = (prefix: 38 | 48, [r, g, b]: readonly number[]) => `${prefix};2;${r};${g};${b}`;
const light = TERMINAL_PALETTES.light;
const dark = TERMINAL_PALETTES.dark;

test("light terminals darken PowerShell foregrounds across output chunks", () => {
  const project = createTerminalColorOutput("light");
  expect(project("PS> \x1b[9")).toBe("PS> ");
  expect(project("3mWrite-Output")).toBe(`\x1b[${rgb(38, light.foreground[11])}mWrite-Output`);
  expect(project("\x1b[97m42\x1b[0m")).toBe(`\x1b[${rgb(38, light.foreground[15])}m42\x1b[0m`);
  expect(project("\x1b[38;5;7marg")).toBe(`\x1b[${rgb(38, light.foreground[7])}marg`);
  // A background takes over: the foreground in effect switches to its on-color shade.
  expect(project("\x1b[44mstatus")).toBe(`\x1b[${rgb(48, light.background[4])};${rgb(38, light.foregroundOnColor[7])}mstatus`);
  expect(project("\x1b[49mplain")).toBe(`\x1b[49;${rgb(38, light.foreground[7])}mplain`);
  expect(project("\x1b[97;41mERR")).toBe(`\x1b[${rgb(38, light.foregroundOnColor[15])};${rgb(48, light.background[1])}mERR`);
});

test("dark terminals map the 16 ANSI colors and leave the rest to the program", () => {
  const project = createTerminalColorOutput("dark");
  // `ls --color`: bold blue directories, bold red archives.
  expect(project("\x1b[01;34mdocs\x1b[0m")).toBe(`\x1b[01;${rgb(38, dark.foreground[4])}mdocs\x1b[0m`);
  expect(project("\x1b[1;31ma.tar.gz\x1b[m")).toBe(`\x1b[1;${rgb(38, dark.foreground[1])}ma.tar.gz\x1b[m`);
  // Black stays black over a colored background (`ls` other-writable dirs).
  expect(project("\x1b[30;42mtmp")).toBe(`\x1b[${rgb(38, dark.foregroundOnColor[0])};${rgb(48, dark.background[2])}mtmp`);
  expect(project("\x1b[0m\x1b[38;5;208m\x1b[48;5;236mx")).toBe("\x1b[0m\x1b[38;5;208m\x1b[48;5;236mx");
  expect(project("\x1b[38:5:12mx")).toBe(`\x1b[${rgb(38, dark.foreground[12])}mx`);
  expect(project("\x1b[4:3;38;2;1;2;3mx")).toBe("\x1b[4:3;38;2;1;2;3mx");
});

test("terminal color projection preserves explicit RGB, inverse and control strings", () => {
  const project = createTerminalColorOutput("light");
  expect(project("\x1b]2;A\x1b[93m title\x1b")).toBe("\x1b]2;A\x1b[93m title");
  expect(project("\\\x1b[38;2;93;97;37mRGB")).toBe("\x1b\\\x1b[38;2;93;97;37mRGB");
  // Inverse with no background: the foreground becomes the cell, so keep it dark.
  expect(project("\x1b[7;97mSelected")).toBe(`\x1b[7;${rgb(38, light.foreground[15])}mSelected`);
  expect(project("\x1b[27mPlain")).toBe("\x1b[27mPlain");
  expect(project("\x1b[39m\x1b[2K\x1b[2;1H")).toBe("\x1b[39m\x1b[2K\x1b[2;1H");
  expect(project("\x1b[>4;2m")).toBe("\x1b[>4;2m");
});

test("a new terminal keeps the whole first prompt visible", async () => {
  const app = await open("./fixtures/terminalScene.tsx", { platform: "windows", width: 800, height: 850 });
  async function checkFirstRow(prompt: string) {
    await app.waitFor(prompt);
    expect(app.layout(prompt)?.clipped).toBe(false);
    await app.drag(prompt, { y: 80 });
    await app.drag(prompt, { y: -80 });
    expect(app.layout(prompt)?.clipped).toBe(false);
  }
  await checkFirstRow("terminal-1 %");
  await app.press("New shell");
  await checkFirstRow("terminal-2 %");
});

test("a font change in a fixed pane updates the PTY size and the cursor's wrap column", async () => {
  const backend = createBackend();
  const invoke = backend.handlers["openbitfun.invoke"]!;
  const fontFamily = '"Missing Mono", "Courier New", monospace';
  let fontSize = 13;
  backend.handlers["openbitfun.invoke"] = (data: unknown) => {
    const { action, request } = data as { action: string; request?: { path?: string } };
    if (action === "get_config" && request?.path === "terminal") {
      return { ok: true, value: { font_size: fontSize, font_family: fontFamily, scrollback: 1000 } };
    }
    return invoke(data);
  };
  const app = await open("../App.tsx", {
    platform: "windows", width: 1200, height: 850, host: { handlers: backend.handlers },
  });
  await openToolScene(app, "terminal");
  await app.waitFor("terminal-1 %");
  expect(app.spanStyle("terminal-1 %").fontFamily).toBe(fontFamily);
  const size = (id: string) => backend.calls.findLast(call =>
    call.action === "terminal_resize" && (call.request as { sessionId: string }).sessionId === id,
  )?.request as { cols: number; rows: number } | undefined;
  await app.waitUntil(() => !!size("terminal-1"));
  const initial = size("terminal-1")!;

  // Opening the next shell reloads the device preferences while the pane stays mounted.
  fontSize = 26;
  await app.press("New shell");
  await app.waitFor("terminal-2 %");
  await app.waitUntil(() => (size("terminal-2")?.cols ?? initial.cols) < initial.cols);
  const resized = size("terminal-2")!;
  expect(resized.rows).toBeLessThan(initial.rows);
  await app.press("label:terminal-tab-shell 1");
  await app.waitFor("terminal-1 %");
  expect(size("terminal-1")).toMatchObject({ cols: resized.cols, rows: resized.rows });
  // From the rightmost cell, the second character must wrap to row 2.
  await app.host.send("openbitfun.event", {
    event: "terminal_event",
    payload: { type: "Data", payload: { session_id: "terminal-1", data: `\x1b[1;${resized.cols}HAB\x1b[6n` } },
  });
  await app.waitUntil(() => backend.calls.some(call => {
    const input = call.request as { sessionId?: string; data?: string } | null;
    return call.action === "terminal_write" && input?.sessionId === "terminal-1" && input.data === "\x1b[2;2R";
  }));
});

test("the shell keeps the size of the terminal view the user works in", async () => {
  const backend = createBackend();
  const app = await open("../App.tsx", {
    platform: "windows", width: 1440, height: 900, host: { handlers: backend.handlers },
  });
  const lastSize = () => backend.calls.findLast(call => call.action === "terminal_resize")?.request as
    { cols: number; rows: number } | undefined;
  // The inspector's terminal beside a session, then the full-width tool over it.
  await openSession(app, "NSH skeleton");
  await openSessionToolTab(app, "terminal");
  await app.waitFor("terminal-1 %");
  await app.waitUntil(() => !!lastSize());
  const inspector = lastSize()!;
  await openToolScene(app, "terminal");
  await app.waitUntil(() => (lastSize()?.cols ?? 0) > inspector.cols);
  const fullWidth = lastSize()!;
  // Narrowing the inspector widens the tool beside it: both views measure new
  // cells, and the shell takes the size of the view opened last, not of the one
  // whose resize happened to land last.
  await app.drag("aux-split-handle-right", { x: 160 });
  // Past the widget's 80 ms resize settle.
  await app.wait(200);
  expect(lastSize()!.cols).toBeGreaterThan(fullWidth.cols);
});

test("terminal grid scales cell metrics and line height with OS fontScale and device pixels", async () => {
  const { resolveTerminalGrid } = await import("../src/scenes/TerminalScene");

  expect(resolveTerminalGrid({ fontSize: 14, pixelRatio: 2, fontScale: 1 })).toMatchObject({
    fontSize: 14,
    drawnFontSize: 14,
    lineHeight: 19,
  });

  // 2880x1800 @ 200% Windows display scaling with OS Accessibility Text Size (115%..225%).
  for (const textScale of [1.15, 1.25, 1.5, 2.25]) {
    const grid = resolveTerminalGrid({ fontSize: 14, pixelRatio: 2, fontScale: textScale });
    expect(grid.fontSize).toBe(14);
    expect(Math.abs(grid.drawnFontSize - 14 * textScale)).toBeLessThan(1e-6);
    expect(grid.lineHeight).toBe(Math.round(19 * textScale * 2) / 2);
    expect(Math.abs(grid.lineHeight * 2 - Math.round(grid.lineHeight * 2))).toBeLessThan(1e-6);
  }

  // Fractional display scaling + OS text scale keeps rows on whole device pixels.
  for (const ratio of [1.25, 1.5]) {
    const grid = resolveTerminalGrid({ fontSize: 14, pixelRatio: ratio, fontScale: 1.15 });
    expect(Math.abs(grid.drawnFontSize - 14 * 1.15)).toBeLessThan(1e-6);
    expect(Math.abs(grid.lineHeight * ratio - Math.round(grid.lineHeight * ratio))).toBeLessThan(1e-6);
  }

  // Non-finite or non-positive scales fall back safely to 1.
  expect(resolveTerminalGrid({ fontSize: 14, pixelRatio: 0, fontScale: Number.NaN })).toMatchObject({
    fontSize: 14,
    drawnFontSize: 14,
    lineHeight: 19,
  });
});

test("terminal rows never soft-wrap and collide vertically when the pane narrows past a wide line", async () => {
  const backend = createBackend();
  const app = await open("../App.tsx", {
    platform: "windows", width: 1200, height: 850, host: { handlers: backend.handlers },
  });
  await openToolScene(app, "terminal");
  await app.waitFor("terminal-1 %");

  const row0 = "root@ubuntu:~/workspace/sub2api# ls";
  const row1 = "backups  data  docker-compose.yml  postgres_data  redis_data";
  const row2 = "root@ubuntu:~/workspace/sub2api# ready";
  await app.host.send("openbitfun.event", {
    event: "terminal_event",
    payload: {
      type: "Data",
      payload: { session_id: "terminal-1", data: `\r\n${row0}\r\n${row1}\r\n${row2}` },
    },
  });
  await app.waitFor(row2);

  // Shrink narrower than the 60-col `ls` row before resize settle reflows the PTY.
  await app.setViewport(480, 850);
  const top = app.layout(row0)!;
  const middle = app.layout(row1)!;
  const bottom = app.layout(row2)!;
  expect(middle.height).toBeLessThanOrEqual(20);
  expect(top.y + top.height).toBeLessThanOrEqual(middle.y + 0.5);
  expect(middle.y + middle.height).toBeLessThanOrEqual(bottom.y + 0.5);
});
