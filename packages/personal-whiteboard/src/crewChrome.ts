export const crewBoardAppId = "builtin-mind-map";
export const crewChromeProtocol = {
  probe: "openbitfun:crew-chrome-probe",
  state: "openbitfun:crew-chrome-state",
  ready: "whiteboard:chrome-ready",
  action: "whiteboard:chrome-action",
} as const;

export const crewExportFormats = ["excalidraw", "png", "svg"] as const;
export type CrewExportFormat = typeof crewExportFormats[number];

const labelKeys = ["board", "add", "retry", "export", "assistant", "cancel", "confirm", ...crewExportFormats] as const;
export type CrewChromeState = {
  boards: { id: string; title: string }[];
  activeId: string;
  labels: Record<typeof labelKeys[number], string>;
  status: string;
  saveFailed: boolean;
  assistantOpen: boolean;
  rename: { kind: "create" | "rename"; title: string; busy: boolean } | null;
};

export type CrewChromeAction =
  | { type: "choose"; id: string }
  | { type: "export"; format: CrewExportFormat }
  | { type: "submitName"; title: string }
  | { type: "rename" | "create" | "cancelName" | "retrySave" | "toggleAssistant" };

export type CrewChromeIntent = { activeId: string; action: CrewChromeAction };

export function readCrewChromeState(value: unknown): CrewChromeState | null {
  if (!value || typeof value !== "object") return null;
  const { boards, activeId, labels, status, saveFailed, assistantOpen, rename } = value as Partial<CrewChromeState>;
  if (!Array.isArray(boards) || !boards.every(board => board && typeof board.id === "string" && typeof board.title === "string") ||
    typeof activeId !== "string" || !boards.some(board => board.id === activeId) ||
    !labels || !labelKeys.every(key => typeof labels[key] === "string") || typeof status !== "string" ||
    typeof saveFailed !== "boolean" || typeof assistantOpen !== "boolean") return null;
  if (rename !== null && (!rename || (rename.kind !== "create" && rename.kind !== "rename") ||
    typeof rename.title !== "string" || typeof rename.busy !== "boolean")) return null;
  return { boards, activeId, labels, status, saveFailed, assistantOpen, rename };
}
