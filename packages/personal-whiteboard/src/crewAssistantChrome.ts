export const crewAssistantProtocol = {
  state: "openbitfun:crew-assistant-state",
  action: "whiteboard:assistant-action",
} as const;

export const crewAssistantScopes = ["selection", "viewport", "board"] as const;
export type CrewAssistantScope = typeof crewAssistantScopes[number];

export type CrewAssistantCommand =
  | { type: "prompt" | "submit"; text: string }
  | { type: "scope"; scope: CrewAssistantScope }
  | { type: "chooseChange"; turnId: string; id: string; checked: boolean }
  | { type: "cancel" | "askAgain" | "copy" | "preview" | "dismiss" | "apply"; turnId: string }
  | { type: "requestClear" | "dismissClear" | "clear" };

export type CrewAssistantIntent = { boardId: string; command: CrewAssistantCommand };

export type CrewAssistantButton = {
  label: string;
  command: CrewAssistantCommand;
  variant?: "quiet" | "secondary" | "primary";
  icon?: "copy" | "check" | "trash";
  disabled?: boolean;
};

export type CrewAssistantChange = { id: string; label: string; checked: boolean; details: string[] };

export type CrewAssistantTurn = {
  id: string;
  request: string;
  summary: string;
  error: boolean;
  progress?: string;
  applied?: string;
  changes: CrewAssistantChange[];
  buttons: CrewAssistantButton[];
};

export type CrewAssistantState = {
  boardId: string;
  title: string;
  historyLabel: string;
  detailsLabel: string;
  clearMessage: string;
  clearButtons: CrewAssistantButton[];
  error: string;
  notice: string;
  turns: CrewAssistantTurn[];
  scope: CrewAssistantScope;
  scopeLabel: string;
  scopeOptions: { value: CrewAssistantScope; label: string; disabled: boolean }[];
  scopeDescription: string;
  prompt: { value: string; sequence: number; focus: boolean };
  promptLabel: string;
  placeholder: string;
  sendLabel: string;
  canSend: boolean;
  busy: boolean;
  modelLabel: string;
  imageWarning: string;
};

function isText(value: unknown): value is string { return typeof value === "string"; }

function isButton(value: CrewAssistantButton) {
  return value && isText(value.label) && value.command && isText(value.command.type);
}

function isTurn(value: CrewAssistantTurn) {
  return value && [value.id, value.request, value.summary].every(isText) && typeof value.error === "boolean" &&
    (!value.progress || isText(value.progress)) && (!value.applied || isText(value.applied)) &&
    Array.isArray(value.buttons) && value.buttons.every(isButton) && Array.isArray(value.changes) &&
    value.changes.every(change => change && isText(change.id) && isText(change.label) && typeof change.checked === "boolean" &&
      Array.isArray(change.details) && change.details.every(isText));
}

export function readCrewAssistantState(value: unknown): CrewAssistantState | null {
  if (!value || typeof value !== "object") return null;
  const state = value as CrewAssistantState;
  return [state.boardId, state.title, state.historyLabel, state.detailsLabel, state.clearMessage, state.error, state.notice,
    state.scopeLabel, state.scopeDescription, state.promptLabel, state.placeholder, state.sendLabel, state.modelLabel, state.imageWarning].every(isText) &&
    crewAssistantScopes.includes(state.scope) && typeof state.canSend === "boolean" && typeof state.busy === "boolean" &&
    state.prompt && isText(state.prompt.value) && Number.isSafeInteger(state.prompt.sequence) && typeof state.prompt.focus === "boolean" &&
    Array.isArray(state.scopeOptions) && state.scopeOptions.every(option => option && crewAssistantScopes.includes(option.value) && isText(option.label) && typeof option.disabled === "boolean") &&
    Array.isArray(state.clearButtons) && state.clearButtons.every(isButton) && Array.isArray(state.turns) && state.turns.every(isTurn) ? state : null;
}
