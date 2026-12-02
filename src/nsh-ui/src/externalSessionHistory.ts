import { batch, computed, signal, untracked } from "nsh";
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

type HistoryEntry = {
  key: string;
  connection: ReturnType<typeof backendConnection>;
  history: ExternalTranscriptHistory;
} | null;

function historyFor(sessionKey: () => string | null) {
  const entry = signal<HistoryEntry>(null);
  const creating = signal<string | null>(null);
  const history = computed(() => {
    const current = entry();
    return current && current.key === sessionKey() && current.connection === backendConnection()
      ? current.history
      : null;
  });
  return {
    entry,
    publicApi: {
      history,
      creating,
      update: (key: string, data?: ExternalTranscriptHistory) =>
        entry.set(data ? { key, connection: backendConnection(), history: data } : null),
      clear: () => entry.set(null),
    },
  };
}

const primaryHistorySlot = historyFor(activeSessionKey);
const secondaryHistorySlot = historyFor(secondarySessionKey);

export const primaryExternalHistory = primaryHistorySlot.publicApi;
export const secondaryExternalHistory = secondaryHistorySlot.publicApi;

/** Exchanges primary and secondary external-history banners in place on split swap. */
export function swapExternalHistory(): void {
  batch(() => {
    const pEntry = untracked(primaryHistorySlot.entry);
    const sEntry = untracked(secondaryHistorySlot.entry);
    const pCreating = untracked(primaryHistorySlot.publicApi.creating);
    const sCreating = untracked(secondaryHistorySlot.publicApi.creating);
    primaryHistorySlot.entry.set(sEntry);
    secondaryHistorySlot.entry.set(pEntry);
    primaryHistorySlot.publicApi.creating.set(sCreating);
    secondaryHistorySlot.publicApi.creating.set(pCreating);
  });
}

/** Moves the secondary pane's external-history banner into the primary pane on Pane 0 close. */
export function promoteSecondaryExternalHistory(): void {
  batch(() => {
    const sEntry = untracked(secondaryHistorySlot.entry);
    const sCreating = untracked(secondaryHistorySlot.publicApi.creating);
    primaryHistorySlot.entry.set(sEntry);
    primaryHistorySlot.publicApi.creating.set(sCreating);
    secondaryHistorySlot.entry.set(null);
    secondaryHistorySlot.publicApi.creating.set(null);
  });
}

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
