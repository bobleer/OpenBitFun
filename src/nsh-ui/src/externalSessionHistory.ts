import { computed, signal } from "nsh";
import type { ExternalTranscriptHistory } from "./api";
import type { ComposerDraft } from "./composerDraftStore";
import { backendConnection } from "./bridge";
import { activeSessionKey, secondarySessionKey } from "./sessionIdentity";

export const EXTERNAL_SESSION_NAMES: Readonly<Record<string, string>> = {
  codex: "Codex",
  cursor: "Cursor",
  zcode: "Zcode",
  "claude-code": "Claude Code",
  opencode: "OpenCode",
  pi: "Pi",
  "deepseek-harness": "DeepSeek Harness",
};

function historyFor(sessionKey: () => string | null) {
  const entry = signal<{
    key: string;
    connection: ReturnType<typeof backendConnection>;
    history: ExternalTranscriptHistory;
  } | null>(null);
  const creating = signal<string | null>(null);
  const history = computed(() => {
    const current = entry();
    return current && current.key === sessionKey() && current.connection === backendConnection()
      ? current.history
      : null;
  });
  return {
    history,
    creating,
    update: (key: string, data?: ExternalTranscriptHistory) =>
      entry.set(data ? { key, connection: backendConnection(), history: data } : null),
    clear: () => entry.set(null),
  };
}

export const primaryExternalHistory = historyFor(activeSessionKey);
export const secondaryExternalHistory = historyFor(secondarySessionKey);

// An RPC can fail after the owner creates the branch. Keep the submission ID
// for the same recovered draft and viewed turn so Retry reuses that branch.
const attempts = new WeakMap<ComposerDraft, { turn: string; id: string }>();

export function externalSubmissionId(draft: ComposerDraft, turn: string, createId: () => string): string {
  const previous = attempts.get(draft);
  if (previous?.turn === turn) return previous.id;
  const id = createId();
  attempts.set(draft, { turn, id });
  return id;
}

export const externalSessionPreferencesChanged = signal<{ deviceId: string; revision: number } | null>(null);
export function notifyExternalSessionPreferencesChanged(deviceId: string | null): void {
  externalSessionPreferencesChanged.update(previous => ({ deviceId: deviceId ?? "", revision: (previous?.revision ?? 0) + 1 }));
}
