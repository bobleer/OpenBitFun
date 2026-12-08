import { expect, open, test } from "nsh/test";
import { createBackend, fleetDeviceRow, fleetObpHost, fleetSessionRow } from "./support";

const MOBILE_WEB = { width: 375, height: 812, platform: "web" as const };
const ANDROID_PHONE = { width: 390, height: 844, platform: "android" as const };
const ENTRY = { protocol: 1, cursorState: {}, deviceId: "dev-a" };

function multiDeviceHost() {
  const backend = createBackend();
  const fleet = fleetObpHost(backend, {
    fleet: ENTRY,
    navigator: {
      revision: 3,
      full: true,
      removedDeviceIds: [],
      totals: { running: 0, waiting: 0, unread: 0 },
      devices: [
        fleetDeviceRow("dev-a", "MacBook", [
          {
            workspaceId: "workspace-1",
            name: "openbitfun",
            rootPath: "/repo",
            isHostCurrent: true,
            sessions: [fleetSessionRow("dev-a", "workspace-1", "session-1", "Mobile UX check")],
          },
        ], { isClientDevice: true }),
        fleetDeviceRow("dev-b", "Build Server", [
          {
            workspaceId: "workspace-2",
            name: "infra",
            rootPath: "/srv/infra",
            isHostCurrent: false,
            sessions: [],
          },
        ]),
      ],
    },
  });
  return { backend, fleet };
}

test("FilesScene on mobile browser opens bottom-sheet context menus via long-press, row ⋯, tab long-press, and preview ⋯", async () => {
  const { fleet } = multiDeviceHost();
  const app = await open("./fixtures/obpApp.tsx", { ...MOBILE_WEB, host: { handlers: fleet.handlers } });
  await app.waitFor("label:Mobile UX check");
  await app.press("label:Mobile UX check");
  await app.waitFor("id:session-tools-toggle");

  // Open AuxPane -> Files tab.
  await app.press("id:session-tools-toggle");
  await app.waitFor("aux-tab-files");
  await app.press("aux-tab-files");
  await app.waitFor("explorer-row-README.md");

  // 1. Long-pressing a file row opens the bottom-sheet context menu without opening the file.
  await app.longPress("explorer-row-README.md");
  await app.waitFor("menu-sheet-drag-handle");
  await app.waitFor("New file");
  const sheet = app.layout("role:menu")!;
  expect(sheet.width).toBeGreaterThanOrEqual(MOBILE_WEB.width - 2);
  expect(sheet.y + sheet.height).toBeGreaterThanOrEqual(MOBILE_WEB.height - 2);
  expect(app.shows("files-stack-back")).toBe(false);

  // Dismiss via backdrop.
  await app.press("id:menu-sheet-backdrop");
  await app.waitUntil(() => !app.shows("menu-sheet-drag-handle"));

  // 2. Discoverable trailing ⋯ button on each compact explorer row opens the same sheet.
  await app.press("explorer-row-more-README.md");
  await app.waitFor("menu-sheet-drag-handle");
  await app.waitFor("New file");
  await app.press("id:menu-sheet-backdrop");
  await app.waitUntil(() => !app.shows("menu-sheet-drag-handle"));

  // 3. Opening a non-markdown code file exposes preview ⋯ menu and supports tab long-press.
  await app.waitFor("explorer-row-main.rs");
  await app.press("explorer-row-main.rs");
  await app.waitFor("files-stack-back");
  await app.waitFor("file-preview-menu");

  await app.press("file-preview-menu");
  await app.waitFor("menu-sheet-drag-handle");
  await app.waitFor("file-preview-find");
  await app.press("id:menu-sheet-backdrop");
  await app.waitUntil(() => !app.shows("menu-sheet-drag-handle"));

  await app.longPress("file-tab-main.rs");
  await app.waitFor("menu-sheet-drag-handle");
  await app.press("id:menu-sheet-backdrop");
  await app.waitUntil(() => !app.shows("menu-sheet-drag-handle"));
});

test("multi-device sidebar on mobile browser shows device actions without hover and opens session actions on long-press", async () => {
  const { fleet } = multiDeviceHost();
  const app = await open("./fixtures/obpApp.tsx", { ...MOBILE_WEB, host: { handlers: fleet.handlers } });
  await app.waitFor("label:session-list-scene");
  await app.waitFor("label:Mobile UX check");

  // Device actions stay visible on mobile web without hover.
  expect(app.shows("sidebar-new-workspace-dev-a")).toBe(true);
  expect(app.shows("sidebar-device-actions-dev-a")).toBe(true);
  expect(app.shows("sidebar-device-actions-dev-b")).toBe(true);

  // Long-pressing a session row opens its bottom-sheet actions without navigating into the session.
  await app.longPress("label:Mobile UX check");
  await app.waitFor("menu-sheet-drag-handle");
  await app.waitFor("session-menu-rename-session-1");
  expect(app.shows("label:session-list-scene")).toBe(true);
  await app.press("id:menu-sheet-backdrop");
  await app.waitUntil(() => !app.shows("menu-sheet-drag-handle"));
});

test("Android back closes full-screen phone AuxPane before leaving the session", async () => {
  const { fleet } = multiDeviceHost();
  const app = await open("./fixtures/obpApp.tsx", { ...ANDROID_PHONE, host: { handlers: fleet.handlers } });
  await app.waitFor("label:Mobile UX check");
  await app.press("label:Mobile UX check");
  await app.waitFor("id:session-tools-toggle");

  await app.press("id:session-tools-toggle");
  await app.waitFor("id:aux-pane-header");
  expect(app.shows("phone-top-bar")).toBe(false);
  expect(app.shows("phone-tab-bar")).toBe(false);

  // First Android back closes AuxPane and returns to the session.
  await app.back();
  await app.waitUntil(() => !app.shows("id:aux-pane-header"));
  await app.waitFor("id:session-tools-toggle");
});

test("TerminalScene on phone provides touch accessory keys that write control sequences", async () => {
  const { backend, fleet } = multiDeviceHost();
  const app = await open("./fixtures/obpApp.tsx", { ...MOBILE_WEB, host: { handlers: fleet.handlers } });
  await app.waitFor("label:Mobile UX check");
  await app.press("label:Mobile UX check");
  await app.waitFor("id:session-tools-toggle");

  await app.press("id:session-tools-toggle");
  await app.waitFor("aux-tab-terminal");
  await app.press("aux-tab-terminal");
  await app.waitFor("id:terminal-mobile-keys");

  await app.press("terminal-key-ctrl-c");
  await app.press("terminal-key-tab");
  await app.press("terminal-key-esc");

  await app.waitUntil(() =>
    backend.calls.filter(c => c.action === "terminal_write").length >= 3,
  );
  const writes = backend.calls
    .filter(c => c.action === "terminal_write")
    .map(c => String((c.request as { data?: string })?.data ?? ""));
  expect(writes.slice(-3)).toEqual(["\x03", "\t", "\x1b"]);
});
