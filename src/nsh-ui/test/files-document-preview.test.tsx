import { expect, open, test } from "nsh/test";
import { createBackend, openToolScene } from "./support";

const DESKTOP = { width: 1440, height: 900, platform: "macos" as const };

test("Office documents preview as Markdown converted on the device that owns the workspace", async () => {
  const backend = createBackend({
    files: [
      { name: "report.docx", path: "/repo/report.docx", isDirectory: false },
      { name: "index.html", path: "/repo/index.html", isDirectory: false },
    ],
    fileContent: { "/repo/index.html": "<!doctype html><link rel=stylesheet href=style.css><h1>Site</h1>" },
  });
  const invoke = backend.handlers["openbitfun.invoke"];
  const seen: Array<{ action: string; request: Record<string, unknown> }> = [];
  backend.handlers["openbitfun.invoke"] = (data: unknown) => {
    const args = (data ?? {}) as { action?: string; request?: Record<string, unknown> };
    const action = args.action ?? "";
    if (action === "preview_document" || action.startsWith("html_preview_")) {
      seen.push({ action, request: args.request ?? {} });
    }
    if (action === "preview_document") {
      return {
        ok: true,
        value: { markdown: "# Quarterly report\n\n| Region | Sales |\n|---|---|\n| North | 42 |\n", truncated: true },
        transport: "dev",
      };
    }
    if (action === "html_preview_create") {
      return { ok: true, value: { url: "http://127.0.0.1:43210/t0k3n/index.html", sessionId: "s1" }, transport: "dev" };
    }
    if (action === "html_preview_release") return { ok: true, value: null, transport: "dev" };
    return invoke(data);
  };
  const app = await open("../App.tsx", { ...DESKTOP, host: { handlers: backend.handlers } });
  await openToolScene(app, "files");
  await app.waitFor("Explorer");

  // A Word file is converted on the workspace's device; the UI renders the Markdown.
  await app.press("report.docx");
  await app.waitFor("Quarterly report");
  await app.waitFor("North");
  await app.waitFor("Showing the beginning of a long document");
  expect(seen.find(call => call.action === "preview_document")?.request).toMatchObject({
    workspaceId: "workspace-1",
    path: "/repo/report.docx",
  });
  // A hosted page (no desktop gateway) keeps the script-free inline HTML preview.
  await app.press("index.html");
  await app.press("file-html-preview");
  await app.waitFor("file-html-view");
  expect(seen.some(call => call.action === "html_preview_create")).toBe(false);
});

/** The native desktop's in-process wire, answering from the harness's invoke handler. */
function overNativeWire(handlers: Record<string, (data: unknown) => unknown>): Record<string, (data: unknown) => unknown> {
  return {
    ...handlers,
    "openbitfun.wireReady": () => JSON.stringify({ version: "9.8.7", platform: "macos", dataDir: "/tmp/openbitfun-test" }),
    "openbitfun.wirePickDirectory": () => "null",
    "openbitfun.wireInvoke": (data: unknown) => {
      const { command, argsJson } = data as { command: string; argsJson: string };
      const args = JSON.parse(argsJson) as Record<string, unknown>;
      if (command === "host_shell_attach" || command === "host_shell_respond") return "null";
      const keys = Object.keys(args);
      const requestShape = keys.length === 0 || (keys.length === 1 && keys[0] === "request");
      const reply = handlers["openbitfun.invoke"](
        requestShape ? { action: command, request: args.request ?? null } : { action: command, raw: args },
      ) as { ok: boolean; value?: unknown; error?: string };
      if (!reply.ok) throw new Error(reply.error ?? `${command} failed`);
      return JSON.stringify(reply.value ?? null);
    },
  };
}

test("the desktop app previews HTML through its gateway, with the page's own CSS and scripts, and releases it", async () => {
  const backend = createBackend({
    files: [
      { name: "index.html", path: "/repo/index.html", isDirectory: false },
      { name: "README.md", path: "/repo/README.md", isDirectory: false },
    ],
    fileContent: {
      "/repo/index.html": "<!doctype html><link rel=stylesheet href=style.css><h1>Site</h1>",
      "/repo/README.md": "# Readme",
    },
  });
  const invoke = backend.handlers["openbitfun.invoke"];
  const seen: Array<{ action: string; request: Record<string, unknown> }> = [];
  backend.handlers["openbitfun.invoke"] = (data: unknown) => {
    const args = (data ?? {}) as { action?: string; request?: Record<string, unknown> };
    const action = args.action ?? "";
    if (action === "html_preview_create") {
      seen.push({ action, request: args.request ?? {} });
      return { ok: true, value: { url: "http://127.0.0.1:43210/t0k3n/index.html", sessionId: "s1" }, transport: "dev" };
    }
    if (action === "html_preview_release") {
      seen.push({ action, request: args.request ?? {} });
      return { ok: true, value: null, transport: "dev" };
    }
    return invoke(data);
  };
  const app = await open("./fixtures/nativeApp.tsx", { ...DESKTOP, host: { handlers: overNativeWire(backend.handlers) } });
  await app.waitFor("nav-library");
  await openToolScene(app, "files");
  await app.waitFor("Explorer");

  await app.press("index.html");
  await app.press("file-html-preview");
  await app.waitFor("file-html-view");
  expect(seen.find(call => call.action === "html_preview_create")?.request).toMatchObject({
    filePath: "/repo/index.html",
    workspaceId: "workspace-1",
  });

  // Leaving the page releases its gateway session.
  await app.press("README.md");
  await app.waitUntil(() => seen.some(call => call.action === "html_preview_release"));
  expect(seen.find(call => call.action === "html_preview_release")?.request).toMatchObject({ sessionId: "s1" });
});
