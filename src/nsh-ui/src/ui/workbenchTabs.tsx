import { computed, effect, Scroll, signal, untracked, type Point } from "nsh";
import { UiTheme } from "../../../../design-system/packages/nsh-ui/src/appearance";
import { DocumentTabs } from "../../../../design-system/packages/nsh-ui/src/navigation";
import { accountStatus } from "../homeStore";
import { tr, type MessageKey } from "../i18n";
import {
  activeScene, activeSession, activeSessionDevice, activeSessionId, activeWorkspaceId, closeSessionView,
  libraryTab, navigateScene, selectSession, type LibraryTab, type SceneId,
} from "../state";
import { componentAppearance, space } from "../theme";
import { Icon } from "./icons";
import { ContextMenuOverlay, type DropdownMenuItem } from "./overlays";

type WorkbenchTarget = { pinned?: boolean } & (
  | { id: string; scene: "sessions"; sessionId: string; deviceId: string; workspaceId?: string; title: string }
  | { id: string; scene: "library"; section: LibraryTab }
  | { id: string; scene: Exclude<SceneId, "sessions" | "library">; titleKey: MessageKey }
);

const sceneLabels: Partial<Record<SceneId, MessageKey>> = {
  overview: "nav.overview",
  "task-board": "nav.taskBoard",
  openbitfun: "nav.superAgent",
  settings: "nav.settings",
  files: "tools.files",
  git: "tools.changes",
  terminal: "tools.terminal",
  browser: "tools.browser",
};

const tabs = signal<readonly WorkbenchTarget[]>([]);
const currentTarget = computed((): WorkbenchTarget | null => {
  const scene = activeScene();
  if (scene === "sessions") {
    const sessionId = activeSessionId();
    if (!sessionId) return null;
    const deviceId = activeSessionDevice();
    return { id: `workbench-session-${deviceId}/${sessionId}`, scene, sessionId, deviceId,
      workspaceId: activeSession()?.workspaceId || activeWorkspaceId() || undefined,
      title: activeSession()?.sessionName || "" };
  }
  if (scene === "library") {
    const section = libraryTab();
    return { id: `workbench-library-${section}`, scene, section };
  }
  const titleKey = sceneLabels[scene];
  return titleKey ? { id: `workbench-scene-${scene}`, scene, titleKey } : null;
});

export function trackWorkbenchTabs(enabled: () => boolean): void {
  let previousAccount: string | null = null;
  effect(() => {
    const account = accountStatus()?.userId ?? null;
    const current = enabled() ? currentTarget() : null;
    untracked(() => {
      if (previousAccount && account !== previousAccount) tabs.set([]);
      previousAccount = account;
      if (!current) return;
      const open = tabs();
      const existing = open.find(tab => tab.id === current.id);
      if (!existing) {
        tabs.set([...open, current]);
      } else if (current.scene === "sessions" && existing.scene === "sessions"
        && (current.title && current.title !== existing.title || current.workspaceId !== existing.workspaceId)) {
        tabs.set(open.map(tab => tab.id === current.id
          ? { ...current, pinned: tab.pinned, title: current.title || existing.title } : tab));
      }
    });
  });
}

function titleOf(target: WorkbenchTarget): string {
  if (target.scene === "sessions") return target.title || tr("nav.newSession");
  if (target.scene === "library") return tr(`library.${target.section}`);
  return tr(target.titleKey);
}

function activate(tab: WorkbenchTarget, after?: () => void): void {
  navigateScene(tab.scene, () => {
    if (tab.scene === "sessions") selectSession(tab.sessionId, tab.deviceId, tab.workspaceId);
    if (tab.scene === "library") libraryTab.set(tab.section);
    after?.();
  });
}

function dismiss(id: string): void {
  const open = tabs();
  const index = open.findIndex(tab => tab.id === id);
  if (index < 0) return;
  const remove = () => tabs.update(current => current.filter(tab => tab.id !== id));
  if (currentTarget()?.id !== id) {
    remove();
    return;
  }
  const next = open[index + 1] ?? open[index - 1];
  if (next) activate(next, remove);
  else navigateScene("sessions", () => { closeSessionView(); remove(); });
}

function togglePin(id: string): void {
  tabs.update(open => open.map(tab => tab.id === id ? { ...tab, pinned: !tab.pinned } : tab)
    .sort((left, right) => Number(Boolean(right.pinned)) - Number(Boolean(left.pinned))));
}

function tabMenuItems(target?: WorkbenchTarget): DropdownMenuItem[] {
  if (!target) return [];
  return [
    { id: "close-tab", label: tr("common.close"), accessibilityLabel: "workbench-close-tab",
      onSelect: () => dismiss(target.id) },
    { id: "pin-tab", label: tr(target.pinned ? "workbench.unpinTab" : "workbench.pinTab"),
      accessibilityLabel: "workbench-pin-tab", onSelect: () => togglePin(target.id) },
  ];
}

export function closeActiveWorkbenchTab(): void {
  const id = currentTarget()?.id;
  if (id) dismiss(id);
}

export function moveWorkbenchSelection(delta: number): void {
  const open = tabs();
  if (open.length < 2) return;
  const index = open.findIndex(tab => tab.id === currentTarget()?.id);
  const next = open[(Math.max(0, index) + delta + open.length) % open.length];
  if (next) activate(next);
}

export function WorkbenchTabs() {
  const menu = signal<{ id: string; position: Point } | null>(null);
  const menuTab = computed(() => tabs().find(tab => tab.id === menu()?.id));
  return <UiTheme.Provider value={componentAppearance()}>
    <Scroll horizontal scrollbar={false} testID="workbench-tabs"
      style={{ minWidth: 0, flexGrow: 1, flexShrink: 1, alignSelf: "stretch" }}
      contentStyle={{ flexDirection: "row", alignItems: "center", paddingHorizontal: space.xs }}>
      <DocumentTabs label={tr("workbench.tabs")}
        items={tabs().map(target => ({ id: target.id, label: titleOf(target),
          labelTestID: target.scene === "sessions" && target.id === currentTarget()?.id ? "session-title" : undefined,
          trailing: target.pinned ? <Icon name="pin" size={12} /> : undefined,
          closeLabel: tr("workbench.closeTab", { title: titleOf(target) }) }))}
        activeId={currentTarget()?.id ?? null}
        onSelect={id => {
          const target = tabs().find(tab => tab.id === id);
          if (target && currentTarget()?.id !== id) activate(target);
        }}
        onClose={dismiss}
        onContextMenu={(id, position) => menu.set({ id, position })}
      />
    </Scroll>
    <ContextMenuOverlay open={Boolean(menuTab())} position={menu()?.position ?? null}
      items={tabMenuItems(menuTab())} onClose={() => menu.set(null)} />
  </UiTheme.Provider>;
}
