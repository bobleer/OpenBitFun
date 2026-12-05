// Per-session state for external ACP sessions: model options, dynamic config
// options, advertised slash commands, execution plans, and degraded resume
// notices. Passive views always call `observeOnly: true` so opening a session
// never spawns an external CLI process.

import { signal } from "nsh";
import {
  getAcpSessionOptions,
  setAcpSessionConfigOption,
  setAcpSessionModel,
  type AcpAvailableCommand,
  type AcpPlanEntry,
  type AcpSessionConfigOption,
  type AcpSessionOptions,
} from "./api";
import { acpClientIdOf } from "./agentModeStore";
import { fleetActive, listenEvent } from "./bridge";
import { errorMessageOf } from "./shared/errorUtils";
import {
  activeSessionDevice,
  activeSessionId,
  activeWorkspaceId,
  agentTypeOf,
  sessionKey,
  sessions,
} from "./state";

const MAX_CACHED_ACP_SESSIONS = 64;

function setBounded<T>(current: Record<string, T>, key: string, value: T): Record<string, T> {
  if (current[key] === value) return current;
  const keys = Object.keys(current);
  if (keys.length >= MAX_CACHED_ACP_SESSIONS && !(key in current)) {
    const trimmed = Object.fromEntries(keys.slice(keys.length - MAX_CACHED_ACP_SESSIONS + 1).map(k => [k, current[k]!]));
    return { ...trimmed, [key]: value };
  }
  return { ...current, [key]: value };
}

type CachedAcpOptions = { clientId: string; options: AcpSessionOptions };

export const acpSessionOptionsByKey = signal<Record<string, CachedAcpOptions>>({});
export const acpSessionCommandsByKey = signal<Record<string, AcpAvailableCommand[]>>({});
export const acpSessionPlanByKey = signal<Record<string, AcpPlanEntry[]>>({});
export const acpSessionLoadingKey = signal<string | null>(null);
export const acpSessionError = signal("");

const inFlightObserve = new Map<string, Promise<AcpSessionOptions | null>>();
let subscribed = false;

function routeFor(deviceId: string) {
  return fleetActive() && deviceId ? { target: deviceId } : undefined;
}

function storeOptions(key: string, clientId: string, options: AcpSessionOptions): void {
  acpSessionOptionsByKey.update(current => setBounded(current, key, { clientId, options }));
  if (Array.isArray(options.availableCommands)) {
    acpSessionCommandsByKey.update(current => setBounded(current, key, options.availableCommands!));
  }
}

export function subscribeAcpSessionEvents(): void {
  if (subscribed) return;
  subscribed = true;
  listenEvent<Record<string, unknown>>("agentic://acp-available-commands-updated", (payload, meta) => {
    const sessionId = typeof payload?.sessionId === "string" ? payload.sessionId : "";
    const commands = Array.isArray(payload?.commands) ? (payload.commands as AcpAvailableCommand[]) : null;
    if (!sessionId || !commands) return;
    const key = sessionKey(sessionId, meta.origin);
    acpSessionCommandsByKey.update(current => setBounded(current, key, commands));
  });
  listenEvent<Record<string, unknown>>("agentic://acp-plan-updated", (payload, meta) => {
    const sessionId = typeof payload?.sessionId === "string" ? payload.sessionId : "";
    const entries = Array.isArray(payload?.entries) ? (payload.entries as AcpPlanEntry[]) : null;
    if (!sessionId || !entries) return;
    const key = sessionKey(sessionId, meta.origin);
    acpSessionPlanByKey.update(current => setBounded(current, key, entries));
  });
  listenEvent<Record<string, unknown>>("agentic://acp-session-options-changed", (payload, meta) => {
    const sessionId = typeof payload?.sessionId === "string" ? payload.sessionId : "";
    const clientId = typeof payload?.clientId === "string" ? payload.clientId : "";
    if (!sessionId || !clientId) return;
    const device = meta.origin || "";
    const row = sessions().find(item => item.sessionId === sessionId);
    const workspaceId = row?.workspaceId || (sessionId === activeSessionId() ? activeWorkspaceId() : null);
    void observeAcpSessionOptions(sessionId, `acp:${clientId}`, workspaceId, device, true);
  });
}

export function acpOptionsForSession(sessionId: string | null, deviceId = activeSessionDevice()): AcpSessionOptions | null {
  if (!sessionId) return null;
  const entry = acpSessionOptionsByKey()[sessionKey(sessionId, deviceId)];
  if (!entry) return null;
  const currentClientId = acpClientIdOf(agentTypeOf(sessionId, deviceId));
  if (currentClientId && entry.clientId !== currentClientId) return null;
  return entry.options;
}

export function acpCommandsForSession(sessionId: string | null, deviceId = activeSessionDevice()): AcpAvailableCommand[] {
  if (!sessionId) return [];
  const key = sessionKey(sessionId, deviceId);
  return acpSessionCommandsByKey()[key] ?? acpOptionsForSession(sessionId, deviceId)?.availableCommands ?? [];
}

export function acpPlanForSession(sessionId: string | null, deviceId = activeSessionDevice()): AcpPlanEntry[] {
  if (!sessionId) return [];
  return acpSessionPlanByKey()[sessionKey(sessionId, deviceId)] ?? [];
}

/** Reads `customMetadata.acpLastResumeError` reported by the host on degraded history resume. */
export function acpResumeErrorForSession(sessionId: string | null): string {
  if (!sessionId) return "";
  const row = sessions().find(item => item.sessionId === sessionId);
  const raw = (row?.customMetadata as Record<string, unknown> | undefined)?.acpLastResumeError;
  return typeof raw === "string" ? raw.trim() : "";
}

/**
 * Passively reads persisted/cached ACP options (`observeOnly: true`) so opening
 * or viewing an ACP session never spawns a subprocess.
 */
export async function observeAcpSessionOptions(
  sessionId: string | null,
  agentType: string,
  workspaceId: string | null,
  deviceId = activeSessionDevice(),
  force = false,
): Promise<AcpSessionOptions | null> {
  const clientId = acpClientIdOf(agentType);
  if (!sessionId || !clientId) return null;
  subscribeAcpSessionEvents();
  const key = sessionKey(sessionId, deviceId);
  const cached = acpSessionOptionsByKey()[key];
  if (!force && cached && cached.clientId === clientId) {
    return cached.options;
  }
  const flightKey = `${key}\u0000${clientId}`;
  const existing = inFlightObserve.get(flightKey);
  if (existing && !force) return existing;
  const promise = (async () => {
    try {
      const options = await getAcpSessionOptions(
        {
          sessionId,
          clientId,
          observeOnly: true,
          ...(workspaceId ? { workspaceId } : {}),
        },
        routeFor(deviceId),
      );
      storeOptions(key, clientId, options);
      return options;
    } catch {
      return null;
    }
  })();
  inFlightObserve.set(flightKey, promise);
  void promise.finally(() => {
    if (inFlightObserve.get(flightKey) === promise) inFlightObserve.delete(flightKey);
  });
  return promise;
}

/**
 * Explicitly connects an ACP session on user request (`observeOnly: false`) to
 * retrieve live model and config options declared by the external agent.
 */
export async function connectAcpSessionOptions(
  sessionId: string | null,
  agentType: string,
  workspaceId: string | null,
  deviceId = activeSessionDevice(),
): Promise<AcpSessionOptions | null> {
  const clientId = acpClientIdOf(agentType);
  if (!sessionId || !clientId) return null;
  subscribeAcpSessionEvents();
  const key = sessionKey(sessionId, deviceId);
  acpSessionLoadingKey.set(key);
  acpSessionError.set("");
  try {
    const options = await getAcpSessionOptions(
      {
        sessionId,
        clientId,
        observeOnly: false,
        ...(workspaceId ? { workspaceId } : {}),
      },
      routeFor(deviceId),
    );
    storeOptions(key, clientId, options);
    return options;
  } catch (error) {
    acpSessionError.set(errorMessageOf(error));
    return null;
  } finally {
    if (acpSessionLoadingKey() === key) acpSessionLoadingKey.set(null);
  }
}

export async function selectAcpSessionModel(
  sessionId: string | null,
  agentType: string,
  modelId: string,
  workspaceId: string | null,
  deviceId = activeSessionDevice(),
): Promise<boolean> {
  const clientId = acpClientIdOf(agentType);
  if (!sessionId || !clientId || !modelId) return false;
  const key = sessionKey(sessionId, deviceId);
  acpSessionLoadingKey.set(key);
  acpSessionError.set("");
  try {
    const options = await setAcpSessionModel(
      {
        sessionId,
        clientId,
        modelId,
        ...(workspaceId ? { workspaceId } : {}),
      },
      routeFor(deviceId),
    );
    storeOptions(key, clientId, options);
    return true;
  } catch (error) {
    acpSessionError.set(errorMessageOf(error));
    return false;
  } finally {
    if (acpSessionLoadingKey() === key) acpSessionLoadingKey.set(null);
  }
}

export async function updateAcpSessionConfig(
  sessionId: string | null,
  agentType: string,
  configId: string,
  value: { type: "select"; value: string } | { type: "boolean"; value: boolean },
  workspaceId: string | null,
  deviceId = activeSessionDevice(),
): Promise<boolean> {
  const clientId = acpClientIdOf(agentType);
  if (!sessionId || !clientId || !configId) return false;
  const key = sessionKey(sessionId, deviceId);
  acpSessionLoadingKey.set(key);
  acpSessionError.set("");
  try {
    const options = await setAcpSessionConfigOption(
      {
        sessionId,
        clientId,
        configId,
        value,
        ...(workspaceId ? { workspaceId } : {}),
      },
      routeFor(deviceId),
    );
    storeOptions(key, clientId, options);
    return true;
  } catch (error) {
    acpSessionError.set(errorMessageOf(error));
    return false;
  } finally {
    if (acpSessionLoadingKey() === key) acpSessionLoadingKey.set(null);
  }
}

/** Display label for the model capsule when a session runs on an external ACP agent. */
export function acpModelLabelForSession(
  sessionId: string | null,
  agentLabelText: string,
  deviceId = activeSessionDevice(),
): string {
  const options = acpOptionsForSession(sessionId, deviceId);
  if (options?.currentModelId) {
    const found = options.availableModels.find(m => m.id === options.currentModelId);
    return found?.name || options.currentModelId;
  }
  return agentLabelText;
}

/** Non-model config options declared by the ACP agent (model selector is rendered separately). */
export function acpExtraConfigOptions(options: AcpSessionOptions | null): AcpSessionConfigOption[] {
  if (!options) return [];
  const modelConfigId = options.modelConfigId;
  return options.configOptions.filter(opt => opt.id !== modelConfigId && opt.category !== "model");
}

/** Passive sync helper for the active session whenever its agentType is `acp:*`. */
export function syncActiveAcpSessionOptions(): void {
  const sessionId = activeSessionId();
  const deviceId = activeSessionDevice();
  const agent = agentTypeOf(sessionId, deviceId);
  if (!sessionId || !acpClientIdOf(agent)) return;
  const row = sessions().find(item => item.sessionId === sessionId);
  const workspaceId = row?.workspaceId || activeWorkspaceId();
  void observeAcpSessionOptions(sessionId, agent, workspaceId, deviceId);
}
