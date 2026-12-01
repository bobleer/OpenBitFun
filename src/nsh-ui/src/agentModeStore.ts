// The agent a session runs as: one of the four built-in execution profiles, or an
// agent the host configured itself, external ACP agents included.
//
// The host owns all of it. `get_session_mode_catalog` answers the entries in the
// order every composer draws them (profiles first, retired and assistant-only ids
// left out, aliases resolved), which of them the session may switch to — a
// session that already ran a turn keeps its agent — and the default a new session
// starts as, resolved from the `app.flow_chat` preference. `update_session_mode`
// refuses to rebind a started session (`session_mode_locked`) and records the pick
// as `last_mode_id`. This store only mirrors the answer for the composer.

import { computed, signal } from "nsh";
import {
  getSessionModeCatalog,
  updateSessionMode,
  type SessionModeCatalogEntry,
} from "./api";
import { currentLocale, tr } from "./i18n";
import {
  DEFAULT_AGENT_TYPE,
  activeSessionId,
  activeWorkspaceId,
  activeWorkspaceRoot,
  agentTypeOf,
  chosenAgentType,
  createSessionInWorkspace,
  onSessionSwitch,
  onWorkspaceChanged,
  runStep,
  sessionAgentTypes,
  sessionKey,
  sessionStarted,
  sessions,
  workspaces,
} from "./state";

export interface AgentChoice {
  id: string;
  label: string;
  description: string;
  /** One of the four built-in profiles rather than a configured or external agent. */
  profile: boolean;
  /** Whether the open session can be bound to this agent now (host decision). */
  switchable: boolean;
}

export const agentChoices = signal<AgentChoice[]>([]);
/** Whether the host answered the catalogue; a host without the command keeps this false. */
export const agentCatalogAnswered = signal(false);
export const agentCatalogNotice = signal("");
export const agentPickerOpen = signal(false);
/** A mode whose press needs a new session, because this one already started. */
export const pendingAgentSession = signal<string | null>(null);
export const agentNotice = signal("");
/** Whether the host said the open session already started (its agent is fixed). */
export const catalogSessionStarted = signal<boolean | null>(null);

export const agentProfiles = computed<AgentChoice[]>(() =>
  agentChoices().filter(choice => choice.profile));
export const agentAgents = computed<AgentChoice[]>(() =>
  agentChoices().filter(choice => !choice.profile));

/** Whether the open session's agent is fixed: the host's word, else the row's turn count. */
export const activeSessionStarted = computed(() => {
  const fromHost = catalogSessionStarted();
  return fromHost ?? sessionStarted(activeSessionId());
});

/**
 * Whether this workspace offers only one agent (e.g. an Assistant workspace
 * locked to Claw) and the open session or draft already uses it.
 */
export const agentModeLockedToSingle = computed(() => {
  if (!agentCatalogAnswered()) return false;
  const choices = agentChoices();
  if (choices.length !== 1) return false;
  return agentIdsMatch(agentTypeOf(activeSessionId()), choices[0].id);
});

/** Two agent ids name the same agent when they differ only by case or spacing. */
export function agentIdsMatch(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

// Older hosts can still report these profile aliases on a persisted session.
function builtinMode(id: string) {
  switch (id.trim().toLowerCase()) {
    case "minimal": return "Minimal";
    case "agentic":
    case "balanced":
    case "standard": return "Standard";
    case "ultra":
    case "ultimate": return "Ultimate";
    case "creative": return "Creative";
    case "deepresearch": return "DeepResearch";
    case "paperwriting": return "PaperWriting";
  }
}

export function agentLabel(agentType: string, hostLabel?: string): string {
  const id = (agentType ?? "").trim() || DEFAULT_AGENT_TYPE;
  const mode = builtinMode(id);
  if (mode && currentLocale() !== "en-US") return tr(`agents.mode${mode}`);
  return hostLabel || agentChoices().find(choice => agentIdsMatch(choice.id, id))?.label ||
    (mode ? tr(`agents.mode${mode}`) : id);
}

export function agentDescription(choice: AgentChoice): string {
  const mode = builtinMode(choice.id);
  return mode && (currentLocale() !== "en-US" || !choice.description)
    ? tr(`agents.mode${mode}Desc`)
    : choice.description;
}

function choiceOf(entry: SessionModeCatalogEntry): AgentChoice {
  return {
    id: entry.id,
    label: entry.label || entry.id,
    description: entry.description ?? "",
    profile: entry.profile === true,
    switchable: entry.switchable !== false,
  };
}

/** The catalogue key the last read answered: workspace and open session. */
let catalogueKey: string | null = null;
let loadingKey: string | null = null;
let inFlightLoad: { key: string; promise: Promise<string | null> } | null = null;
/** The workspace and default mode id answered by the host's last catalogue read. */
let loadedDefaultWorkspaceId: string | null = null;
let loadedDefaultModeId: string | null = null;
/** An explicit pick made with no session open, recorded once a session takes it. */
let pendingModeRecord: string | null = null;

function keyOf(workspaceId: string, sessionId: string | null): string {
  return `${workspaceId}\u0000${sessionId ?? ""}`;
}

/** Returns the active session only when it belongs to `workspaceId`. */
function sessionIdForWorkspace(workspaceId: string): string | null {
  if (activeWorkspaceId() !== workspaceId) return null;
  const sid = activeSessionId();
  if (!sid) return null;
  const row = sessions().find(item => item.sessionId === sid);
  if (row?.workspaceId && row.workspaceId !== workspaceId) return null;
  return sid;
}

/**
 * Reads the catalogue for the open workspace and session. The composer asks on
 * mount and whenever either changes; a repeated call for the same pair is free.
 */
export function ensureAgentModes(): void {
  const workspaceId = activeWorkspaceId();
  if (!workspaceId) return;
  const key = keyOf(workspaceId, sessionIdForWorkspace(workspaceId));
  if (key === catalogueKey || key === loadingKey) return;
  void loadAgentModes(workspaceId);
}

/** Re-reads the catalogue, for a host that failed the first time or just changed. */
export function reloadAgentModes(): void {
  catalogueKey = null;
  inFlightLoad = null;
  loadedDefaultWorkspaceId = null;
  loadedDefaultModeId = null;
  agentCatalogNotice.set("");
  ensureAgentModes();
}

/**
 * Returns the host's default agent mode for `workspaceId`, reusing the
 * already-loaded catalogue answer when `workspaceId` is the active workspace
 * and no mode update or reload has invalidated it.
 */
export async function resolveDefaultAgentMode(workspaceId: string): Promise<string | null> {
  if (
    agentCatalogAnswered() &&
    activeWorkspaceId() === workspaceId &&
    loadedDefaultWorkspaceId === workspaceId &&
    loadedDefaultModeId !== null
  ) {
    return loadedDefaultModeId;
  }
  return loadAgentModes(workspaceId);
}

export async function loadAgentModes(workspaceId: string): Promise<string | null> {
  const sessionId = sessionIdForWorkspace(workspaceId);
  const key = keyOf(workspaceId, sessionId);
  if (inFlightLoad && inFlightLoad.key === key) {
    return inFlightLoad.promise;
  }
  loadingKey = key;
  const root = workspaces().find(item => item.id === workspaceId)?.rootPath || activeWorkspaceRoot();
  const promise = (async (): Promise<string | null> => {
    try {
      const catalog = await getSessionModeCatalog({
        workspaceId,
        ...(root ? { workspacePath: root } : {}),
        ...(sessionId ? { sessionId } : {}),
      });
      // A read for a workspace the user already left must not publish.
      if (activeWorkspaceId() !== workspaceId) return null;
      const sameSession = sessionIdForWorkspace(workspaceId) === sessionId;
      if (sameSession) {
        catalogueKey = key;
        catalogSessionStarted.set(sessionId ? catalog.sessionStarted === true : null);
      }
      loadedDefaultWorkspaceId = workspaceId;
      loadedDefaultModeId = catalog.defaultModeId ?? null;
      const entries = (catalog.entries ?? []).map(choiceOf);
      agentChoices.set(entries);
      if (
        pendingModeRecord !== null &&
        !entries.some(entry => agentIdsMatch(entry.id, pendingModeRecord!))
      ) {
        pendingModeRecord = null;
      }
      const pendingSwitch = pendingAgentSession();
      if (pendingSwitch && !entries.some(entry => agentIdsMatch(entry.id, pendingSwitch))) {
        pendingAgentSession.set(null);
      }
      // Sync the default whenever no session is open without a valid draft pick,
      // or whenever the previously chosen agent is not in this workspace's catalog
      // (for example switching between a project workspace and an Assistant workspace).
      if (catalog.defaultModeId) {
        const chosenInCatalog = entries.some(entry => agentIdsMatch(entry.id, chosenAgentType()));
        if ((!sessionId && pendingModeRecord === null) || (entries.length > 0 && !chosenInCatalog)) {
          chosenAgentType.set(catalog.defaultModeId);
        }
      }
      agentCatalogAnswered.set(true);
      agentCatalogNotice.set("");
      if (agentModeLockedToSingle()) {
        agentPickerOpen.set(false);
      }
      return catalog.defaultModeId ?? null;
    } catch (error) {
      if (activeWorkspaceId() !== workspaceId) return null;
      if (sessionIdForWorkspace(workspaceId) === sessionId) {
        catalogueKey = key;
      }
      loadedDefaultWorkspaceId = null;
      loadedDefaultModeId = null;
      agentChoices.set([]);
      catalogSessionStarted.set(null);
      agentCatalogAnswered.set(false);
      agentCatalogNotice.set(
        tr("sessions.agentCatalogUnavailable", { error: error instanceof Error ? error.message : String(error) }),
      );
      return null;
    } finally {
      if (loadingKey === key) loadingKey = null;
      if (inFlightLoad?.key === key) inFlightLoad = null;
    }
  })();
  inFlightLoad = { key, promise };
  return promise;
}

/** Kept for callers that read the preference; the catalogue now carries the default. */
export async function loadAgentPreference(): Promise<void> {
  reloadAgentModes();
}

/**
 * The press behind one agent row. A session the host reports as switchable to
 * that agent takes it outright; otherwise the press asks for a new session, since
 * the host refuses to rebind a transcript produced under another agent.
 */
export async function chooseAgentMode(modeId: string): Promise<void> {
  const id = modeId.trim();
  if (!id) return;
  agentPickerOpen.set(false);
  agentNotice.set("");
  const sessionId = activeSessionId();
  if (!sessionId) {
    // A draft choice; the host records it when a session is created with it.
    chosenAgentType.set(id);
    pendingModeRecord = id;
    return;
  }
  if (agentIdsMatch(agentTypeOf(sessionId), id)) return;
  const choice = agentChoices().find(entry => agentIdsMatch(entry.id, id));
  if (choice ? !choice.switchable : activeSessionStarted()) {
    pendingAgentSession.set(id);
    return;
  }
  await bindSessionAgent(sessionId, id);
}

async function bindSessionAgent(sessionId: string, modeId: string): Promise<boolean> {
  const workspaceId = sessions().find(row => row.sessionId === sessionId)?.workspaceId || activeWorkspaceId();
  let bound = false;
  await runStep(async () => {
    try {
      await updateSessionMode({
        sessionId,
        modeId,
        ...(workspaceId ? { workspaceId } : {}),
        includeInternal: false,
      });
      sessionAgentTypes.update(current => ({ ...current, [sessionKey(sessionId)]: modeId }));
      sessions.update(current =>
        current.map(row => (row.sessionId === sessionId ? { ...row, agentType: modeId } : row)));
      chosenAgentType.set(modeId);
      // Updating a session's mode can advance `app.flow_chat.last_mode_id` on
      // the host depending on `default_mode_strategy`, so ask the host fresh.
      loadedDefaultWorkspaceId = null;
      loadedDefaultModeId = null;
      bound = true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("session_mode_locked")) {
        // Another client started the session meanwhile; offer a new one instead.
        pendingAgentSession.set(modeId);
        reloadAgentModes();
        return;
      }
      agentNotice.set(message);
    }
  });
  return bound;
}

/** Confirms the press a started session cannot honour: a new session in that agent. */
export async function startSessionAs(modeId: string): Promise<void> {
  const id = modeId.trim();
  pendingAgentSession.set(null);
  if (!id) return;
  chosenAgentType.set(id);
  pendingModeRecord = id;
  await createSessionInWorkspace(tr("sessions.namedAgentSession", { agent: agentLabel(id) }), id);
}

// A session created from an explicit pick binds that agent through the host,
// which records it as the next default (`last_mode_id`) for every client.
onSessionSwitch((phase, sessionId) => {
  if (phase !== "enter" || !sessionId || !pendingModeRecord) return;
  const id = pendingModeRecord;
  if (!agentIdsMatch(agentTypeOf(sessionId), id) || sessionStarted(sessionId)) return;
  pendingModeRecord = null;
  void bindSessionAgent(sessionId, id);
});

// Clear the previous workspace's mode catalogue immediately on workspace/device
// switch so project modes never linger or open while an Assistant (or remote
// device) catalogue is still loading.
onWorkspaceChanged(() => {
  catalogueKey = null;
  inFlightLoad = null;
  loadedDefaultWorkspaceId = null;
  loadedDefaultModeId = null;
  pendingModeRecord = null;
  agentChoices.set([]);
  agentCatalogAnswered.set(false);
  agentCatalogNotice.set("");
  agentPickerOpen.set(false);
  pendingAgentSession.set(null);
  agentNotice.set("");
  catalogSessionStarted.set(null);
});
