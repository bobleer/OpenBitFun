import { expect, open, test } from "nsh/test";
import { createLightTerminalOutput } from "../src/ui/terminalLightColors";
import { createBackend, openSession, openSessionToolTab, openToolScene } from "./support";

test("the right terminal header leaves room for Windows caption controls", async () => {
  const backend = createBackend();
  const app = await open("./fixtures/windowsCaptionApp.tsx", {
    platform: "windows", width: 1440, height: 900, host: { handlers: backend.handlers },
  });
  await openSession(app, "NSH skeleton");
  await openSessionToolTab(app, "terminal");
  await app.waitFor("aux-split-handle-right");
  const rightEdge = () => {
    const close = app.layout("aux-close")!;
    return close.x + close.width;
  };
  expect(rightEdge()).toBeLessThanOrEqual(1440 - 160);

  await app.press("aux-dock-toggle");
  await app.waitFor("aux-split-handle-bottom");
  expect(rightEdge()).toBeGreaterThan(1440 - 160);
  await app.press("aux-dock-toggle");
  await app.waitFor("aux-split-handle-right");
  expect(rightEdge()).toBeLessThanOrEqual(1440 - 160);
});

test("light terminals darken PowerShell foregrounds across output chunks", () => {
  const project = createLightTerminalOutput();
  expect(project("PS> \x1b[9")).toBe("PS> ");
  expect(project("3mWrite-Output")).toBe("\x1b[93m\x1b[38;5;94mWrite-Output");
  expect(project("\x1b[97m42\x1b[0m")).toBe("\x1b[97m\x1b[38;5;236m42\x1b[0m");
  expect(project("\x1b[38;5;7marg")).toBe("\x1b[38;5;7m\x1b[38;5;240marg");
  expect(project("\x1b[44mstatus")).toBe("\x1b[44m\x1b[38;5;7mstatus");
  expect(project("\x1b[49mplain")).toBe("\x1b[49m\x1b[38;5;240mplain");
});

test("terminal color projection preserves explicit RGB, inverse and control strings", () => {
  const project = createLightTerminalOutput();
  expect(project("\x1b]2;A\x1b[93m title\x1b")).toBe("\x1b]2;A\x1b[93m title");
  expect(project("\\\x1b[38;2;93;97;37mRGB")).toBe("\x1b\\\x1b[38;2;93;97;37mRGB");
  expect(project("\x1b[7;97mSelected")).toBe("\x1b[7;97mSelected");
  expect(project("\x1b[27mPlain")).toBe("\x1b[27m\x1b[38;5;236mPlain");
  expect(project("\x1b[39m\x1b[2K\x1b[2;1H")).toBe("\x1b[39m\x1b[2K\x1b[2;1H");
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
