import { signal } from "nsh";
import type { MessageKey } from "./i18n";
import type { LibraryTab, SceneId } from "./state";

export type WorkbenchTarget = { pinned?: boolean } & (
  | { id: string; scene: "sessions"; sessionId: string; deviceId: string; workspaceId?: string; title: string }
  | { id: string; scene: "library"; section: LibraryTab }
  | { id: string; scene: Exclude<SceneId, "sessions" | "library">; titleKey: MessageKey }
);

export const workbenchTabs = signal<readonly WorkbenchTarget[]>([]);

export function removeSessionTab(sessionId: string, deviceId: string): void {
  workbenchTabs.update(tabs => tabs.filter(tab =>
    !(tab.scene === "sessions" && tab.sessionId === sessionId && tab.deviceId === deviceId),
  ));
}
