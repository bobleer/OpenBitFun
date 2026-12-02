// The model editor's request-URL preview (asked of the host), remote `/models`
// discovery, transient config connection testing, and optional subscription
// account quota loading. The host derives request URLs and clamps output limits;
// nothing here keeps a copy of those rules.

import { Clipboard, openUrl, signal } from "nsh";
import { invokeCommand, invokeRawCommand } from "./bridge";
import { formatCount } from "./format";
import { modelErrorReasons } from "./reviewRecovery";
import { localizeHostError, tr, type MessageKey } from "./i18n";
import {
  modelCatalog,
  modelCatalogProvider,
  saveModelDraft,
  storedModels,
  parseDraftModelOptions,
  parseHeaderLines,
  saveProviderModels,
  modelEditorError,
  modelDraft,
  modelFormOpen,
  modelSettingsNotice,
  upsertModels,
  type ModelDraft,
  modelUnavailableReason,
  type StoredModel,
} from "./modelSettingsStore";
import { isMissingCommand } from "./settingsMutations";
import { errorMessageOf } from "./shared/errorUtils";
import { deviceContext, runStep } from "./state";

export interface RemoteModelRouting {
  format: string;
  base_url: string;
  request_url: string;
}

export interface RemoteModelOption {
  id: string;
  display_name?: string;
  name?: string;
  owned_by?: string;
  context_window?: number;
  max_tokens?: number;
  routing?: RemoteModelRouting;
}

export interface MergedDiscoveredModel {
  id: string;
  label: string;
  description?: string;
  source: "remote" | "catalog";
}

export interface ConnectionTestResult {
  success: boolean;
  response_time_ms?: number;
  responseTimeMs?: number;
  model_response?: string;
  message?: string;
  message_code?: string;
  error_category?: string;
  http_status?: number;
  error_details?: string;
  errorDetails?: string;
}

export interface ConnectionTestOutcome {
  status: "idle" | "testing" | "success" | "error";
  success?: boolean;
  message?: string;
  responseTimeMs?: number;
  errorDetails?: string;
}

export interface SubscriptionAccountSummary {
  provider: string;
  display_label: string;
  account?: string | null;
  connected: boolean;
  expires_at?: number | null;
  reauthentication_required?: boolean;
  vault_unavailable?: boolean;
  suggested_format?: string;
  /** Authorization methods the provider supports now (`browser`, `device`). */
  login_methods?: string[];
  /**
   * The host's account slot id (`<provider>` or `<provider>-account-<uuid>`),
   * the only id `get_subscription_account_quota` accepts. Filled from
   * `list_subscription_account_instances`; an older host without that command
   * has one slot per provider, whose id is the provider key.
   */
  account_id: string;
  is_default?: boolean;
  enabled?: boolean;
}

/** `SubscriptionQuotaWindow` / `SubscriptionQuotaMeter` (core-types `subscription.rs`). */
export interface SubscriptionQuotaMeter {
  id: string;
  display_name?: string | null;
  duration_seconds?: number | null;
  used?: number | null;
  limit?: number | null;
  remaining?: number | null;
  unit?: string | null;
  used_percent?: number | null;
  /** Unix seconds. */
  resets_at?: number | null;
  secondary?: boolean;
  unlimited?: boolean;
}

/** `SubscriptionQuotaSnapshot`: `windows` plus the optional `display.meters` view. */
export interface SubscriptionQuotaSummary {
  account_id: string;
  provider: string;
  state: string;
  plan?: string | null;
  allowed?: boolean | null;
  has_credits?: boolean | null;
  valid_until?: number | null;
  windows?: SubscriptionQuotaMeter[];
  details?: {
    version?: number;
    buckets?: Array<{ id: string; display_name?: string | null; windows?: SubscriptionQuotaMeter[] }>;
  } | null;
  display?: { version?: number; meters?: SubscriptionQuotaMeter[] } | null;
  error?: string | null;
  [key: string]: unknown;
}

/** One drawn meter: a label, the percent left (when the host reported usage) and the reset. */
export interface QuotaMeterRow {
  id: string;
  /** Vendor display name, or `""` when the row is named by its period alone. */
  name: string;
  durationSeconds?: number;
  remainingPercent: number | null;
  usedPercent: number | null;
  /** Unix seconds. */
  resetsAt: number | null;
  secondary: boolean;
  unlimited: boolean;
}

function finiteQuota(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * The meters the desktop's `quotaMeters` draws for one snapshot: the `display`
 * view when the host sent version 1 of it, otherwise `windows` plus the
 * per-bucket windows of `details` v1.
 */
export function quotaMeters(snapshot: SubscriptionQuotaSummary | null | undefined): QuotaMeterRow[] {
  if (!snapshot || snapshot.state === "unsupported") return [];
  const toRow = (meter: SubscriptionQuotaMeter, nameOverride?: string | null): QuotaMeterRow => {
    let used = finiteQuota(meter.used_percent);
    if (used === undefined) {
      const usedAmount = finiteQuota(meter.used);
      const limit = finiteQuota(meter.limit);
      if (usedAmount !== undefined && limit !== undefined && limit > 0) used = (usedAmount / limit) * 100;
    }
    const remaining = meter.unlimited || used === undefined ? null : Math.max(0, Math.min(100, 100 - used));
    return {
      id: meter.id,
      name: (nameOverride ?? meter.display_name ?? "").trim(),
      durationSeconds: finiteQuota(meter.duration_seconds),
      remainingPercent: remaining === null ? null : Math.round(remaining),
      usedPercent: used === undefined ? null : Math.round(used),
      resetsAt: finiteQuota(meter.resets_at) ?? null,
      secondary: Boolean(meter.secondary),
      unlimited: Boolean(meter.unlimited),
    };
  };
  if (snapshot.display && typeof snapshot.display === "object") {
    return snapshot.display.version === 1 && Array.isArray(snapshot.display.meters)
      ? snapshot.display.meters.map(meter => toRow(meter))
      : [];
  }
  const rows: QuotaMeterRow[] = Array.isArray(snapshot.windows)
    ? snapshot.windows.map(meter => toRow(meter))
    : [];
  if (snapshot.details?.version === 1) {
    for (const bucket of snapshot.details.buckets ?? []) {
      for (const window of bucket.windows ?? []) {
        rows.push(toRow({ ...window, id: `${bucket.id}:${window.id}` }, bucket.display_name ?? null));
      }
    }
  }
  return rows;
}

/**
 * Previews answered by the host's `resolve_ai_model_request_url`, by input. The
 * rule that turns a base URL and format into a request URL lives with the host
 * that stores it; this cache keeps the editor from asking twice for one input.
 */
const requestUrlPreviews = signal<Record<string, string>>({});
const pendingPreviews = new Set<string>();
const PREVIEW_CACHE_LIMIT = 64;

function rememberPreview(key: string, value: string): void {
  pendingPreviews.delete(key);
  requestUrlPreviews.update(current => {
    const keys = Object.keys(current);
    const next = keys.length >= PREVIEW_CACHE_LIMIT ? {} : { ...current };
    next[key] = value;
    return next;
  });
}

/**
 * Returns the cached preview or undefined while the host resolves this input.
 * An empty string is a settled result with no preview to show.
 */
export function previewRequestUrl(baseUrl: string, provider: string, modelName?: string): string | undefined {
  const base = baseUrl.trim();
  if (!base) return "";
  const key = JSON.stringify([base, provider.trim(), (modelName ?? "").trim()]);
  const known = requestUrlPreviews()[key];
  if (known !== undefined) return known;
  if (!pendingPreviews.has(key)) {
    pendingPreviews.add(key);
    void invokeCommand<{ previewUrl?: string }>("resolve_ai_model_request_url", {
      baseUrl: base,
      provider,
      modelName: modelName ?? "",
    })
      .then(answer => rememberPreview(key, typeof answer?.previewUrl === "string" ? answer.previewUrl : ""))
      .catch(error =>
        rememberPreview(
          key,
          isMissingCommand(error, "resolve_ai_model_request_url") ? tr("settings.models.previewUnavailable") : "",
        ),
      );
  }
  return undefined;
}

interface DiscoveryOperation {
  signature: string;
}

/** Discards stale discovery replies after base URL, format, or key changes. */
export class ModelDiscoveryCoordinator {
  private active: DiscoveryOperation | null = null;
  private completed: string | null = null;

  begin(signature: string, force = false): DiscoveryOperation | null {
    if (this.active?.signature === signature || (!force && this.completed === signature)) {
      return null;
    }
    const operation = { signature };
    this.active = operation;
    return operation;
  }

  isCurrent(operation: DiscoveryOperation): boolean {
    return this.active === operation;
  }

  complete(operation: DiscoveryOperation, succeeded: boolean): boolean {
    if (!this.isCurrent(operation)) return false;
    this.completed = succeeded ? operation.signature : null;
    this.active = null;
    return true;
  }

  reset(): void {
    this.active = null;
    this.completed = null;
  }
}

const discoveryCoordinator = new ModelDiscoveryCoordinator();

export const remoteDiscoveredModels = signal<RemoteModelOption[]>([]);
export const remoteDiscoveryLoading = signal(false);
export const remoteDiscoveryError = signal<string | null>(null);
export const remoteDiscoveryFetched = signal(false);
export const discoverySearchQuery = signal("");
export const selectedDiscoveredIds = signal<string[]>([]);

export const draftTestOutcome = signal<ConnectionTestOutcome>({ status: "idle" });
export const modelTestOutcomes = signal<Record<string, ConnectionTestOutcome>>({});

export const subscriptionAccounts = signal<SubscriptionAccountSummary[]>([]);
export const subscriptionQuotas = signal<Record<string, SubscriptionQuotaSummary>>({});
export const subscriptionsLoading = signal(false);
let subscriptionsLoadedOnce = false;

export function resetRemoteDiscovery(): void {
  discoveryCoordinator.reset();
  remoteDiscoveredModels.set([]);
  remoteDiscoveryLoading.set(false);
  remoteDiscoveryError.set(null);
  remoteDiscoveryFetched.set(false);
  draftTestOutcome.set({ status: "idle" });
  selectedDiscoveredIds.set([]);
  discoverySearchQuery.set("");
}

export function buildTransientModelConfig(
  draft: ModelDraft,
  modelNameOverride?: string,
): StoredModel | null {
  if (draft.action && draft.device !== deviceContext()) return null;
  const source = draft.sourceId ? storedModels().find(model => model.id === draft.sourceId) : undefined;
  if ((draft.sourceId && !source) || modelUnavailableReason(source)) return null;
  const provider = draft.provider.trim() || "openai";
  const baseUrl = draft.baseUrl.trim();
  if (!baseUrl) return null;
  const modelName = (modelNameOverride ?? draft.modelName).trim() || "probe";
  const name = draft.name.trim() || modelName;
  const parsedContext = Number(draft.contextWindow.trim());
  const parsedMaxTokens = Number(draft.maxTokens.trim());
  const headers = parseHeaderLines(draft.customHeaders);
  if (typeof headers === "string") return null;
  // A saved provider can override the derived URL. A new connection uses the host default.
  return {
    ...(draft.action === "editModel" ? source : {}),
    metadata: source?.metadata,
    custom_request_body: source?.custom_request_body,
    custom_request_body_mode: source?.custom_request_body_mode,
    responses_defaults: source?.responses_defaults,
    request_url: source?.request_url,
    custom_headers: headers,
    custom_headers_mode: draft.customHeadersMode,
    skip_ssl_verify: draft.skipSslVerify,
    id: `draft_${Date.now().toString(36)}`,
    name,
    provider,
    model_name: modelName,
    base_url: baseUrl,
    api_key: draft.apiKey.trim(),
    context_window: Number.isFinite(parsedContext) && parsedContext > 0 ? Math.trunc(parsedContext) : null,
    max_tokens: Number.isFinite(parsedMaxTokens) && parsedMaxTokens > 0 ? Math.trunc(parsedMaxTokens) : null,
    enabled: true,
    category: "general_chat",
    capabilities: ["text_chat"],
    recommended_for: [],
    auth: source?.auth ?? { type: "api_key" },
  };
}

function discoverySignature(config: StoredModel): string {
  return JSON.stringify({
    provider: config.provider,
    base_url: config.base_url,
    api_key: config.api_key,
  });
}

function draftProblem(draft: ModelDraft): string {
  if (!draft.baseUrl.trim()) return tr("settings.models.baseRequired");
  const headers = parseHeaderLines(draft.customHeaders);
  if (typeof headers === "string") return headers;
  const source = storedModels().find(model => model.id === draft.sourceId);
  return modelUnavailableReason(source) || tr("settings.models.configChanged");
}

export async function detectModelsForConfig(
  draft: ModelDraft,
  force = false,
): Promise<void> {
  const transient = buildTransientModelConfig(draft);
  if (!transient) {
    discoveryCoordinator.reset();
    remoteDiscoveryLoading.set(false);
    remoteDiscoveredModels.set([]);
    remoteDiscoveryError.set(draftProblem(draft));
    remoteDiscoveryFetched.set(true);
    return;
  }
  const operation = discoveryCoordinator.begin(discoverySignature(transient), force);
  if (!operation) return;

  remoteDiscoveryLoading.set(true);
  remoteDiscoveryError.set(null);
  remoteDiscoveryFetched.set(true);
  let succeeded = false;

  try {
    const raw = await invokeCommand<RemoteModelOption[]>("list_ai_models_by_config", {
      config: transient,
    });
    if (!discoveryCoordinator.isCurrent(operation)) return;
    if (!Array.isArray(raw)) throw new Error(tr("settings.models.discoveryInvalid"));
    const list = raw;
    const seen = new Set<string>();
    const deduped: RemoteModelOption[] = [];
    for (const item of list) {
      if (!item || typeof item !== "object" || typeof item.id !== "string" || !item.id.trim()) {
        continue;
      }
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      deduped.push(item);
    }
    if (list.length && !deduped.length) throw new Error(tr("settings.models.discoveryInvalid"));
    remoteDiscoveredModels.set(deduped);
    if (deduped.length === 0) {
      remoteDiscoveryError.set(tr("settings.models.discoveryEmpty"));
    } else {
      succeeded = true;
    }
  } catch (error) {
    if (!discoveryCoordinator.isCurrent(operation)) return;
    remoteDiscoveredModels.set([]);
    remoteDiscoveryError.set(
      localizeHostError(error, "model") || tr("settings.models.discoveryFailed"),
    );
  } finally {
    if (discoveryCoordinator.complete(operation, succeeded)) {
      remoteDiscoveryLoading.set(false);
    }
  }
}

/** Only show a positive advertised output limit in the discovery list. */
function advertisedMaxTokens(rawOutput?: number): number | undefined {
  return rawOutput && rawOutput > 0 ? rawOutput : undefined;
}

function findCatalogMetadata(
  modelId: string,
  baseUrl: string,
  providerFormat: string,
): { context?: number; output?: number; label?: string; providerName?: string } | null {
  const needle = modelId.trim().toLowerCase();
  if (!needle) return null;
  const normalizedBase = baseUrl.trim().replace(/\/+$/, "").toLowerCase();
  const providers = modelCatalog();

  // Prefer providers whose configured endpoint matches baseUrl/format.
  const ordered = [...providers].sort((a, b) => {
    const aMatch = a.endpoints.some(
      ep =>
        (normalizedBase && ep.baseUrl.replace(/\/+$/, "").toLowerCase() === normalizedBase) ||
        ep.format.toLowerCase() === providerFormat.toLowerCase(),
    );
    const bMatch = b.endpoints.some(
      ep =>
        (normalizedBase && ep.baseUrl.replace(/\/+$/, "").toLowerCase() === normalizedBase) ||
        ep.format.toLowerCase() === providerFormat.toLowerCase(),
    );
    return Number(bMatch) - Number(aMatch);
  });

  for (const prov of ordered) {
    const match = prov.models.find(m => m.id.trim().toLowerCase() === needle);
    if (match) {
      return {
        context: match.context,
        output: match.output,
        label: match.label,
        providerName: prov.name,
      };
    }
  }
  return null;
}

/** Merge remote `/models` discoveries with local models.dev catalog metadata. */
export function mergedDiscoveredOptions(draft: ModelDraft): MergedDiscoveredModel[] {
  const result: MergedDiscoveredModel[] = [];
  const seen = new Set<string>();
  const remotes = remoteDiscoveredModels();

  for (const remote of remotes) {
    const key = remote.id.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const catalogMeta = findCatalogMetadata(remote.id, draft.baseUrl, draft.provider);
    const ctx = remote.context_window ?? catalogMeta?.context;
    const out = advertisedMaxTokens(remote.max_tokens ?? catalogMeta?.output);
    const label = remote.display_name || remote.name || catalogMeta?.label || remote.id;
    const parts: string[] = [];
    if (remote.owned_by) parts.push(remote.owned_by);
    if (ctx) parts.push(`${Math.round(ctx / 1000)}K ctx`);
    if (out) parts.push(`${Math.round(out / 1000)}K out`);
    result.push({
      id: remote.id,
      label,
      description: parts.length > 0 ? parts.join(" · ") : remote.id,
      source: "remote",
    });
  }

  // The provider's catalog entries follow, so an endpoint without `/models` still offers its models.
  for (const provider of catalogProvidersFor(draft)) {
    for (const model of provider.models) {
      const key = model.id.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const out = advertisedMaxTokens(model.output);
      const parts: string[] = [];
      if (model.context) parts.push(`${Math.round(model.context / 1000)}K ctx`);
      if (out) parts.push(`${Math.round(out / 1000)}K out`);
      result.push({
        id: model.id,
        label: model.label || model.id,
        description: parts.length > 0 ? parts.join(" · ") : model.id,
        source: "catalog",
      });
    }
  }

  return result;
}

function endpointKey(url: string): string {
  return url.trim().replace(/#$/, "").replace(/\/+$/, "").replace(/^https?:\/\//i, "").toLowerCase();
}

/** The catalog provider the form chose, or the ones whose endpoint is the form's base URL. */
function catalogProvidersFor(draft: ModelDraft) {
  const chosen = modelCatalogProvider();
  const providers = modelCatalog();
  if (chosen) return providers.filter(provider => provider.id === chosen);
  const base = endpointKey(draft.baseUrl);
  if (!base) return [];
  return providers.filter(provider => provider.endpoints.some(endpoint => endpointKey(endpoint.baseUrl) === base));
}

export function toggleDiscoveredModel(modelId: string): void {
  const targetKey = modelId.trim().toLowerCase();
  selectedDiscoveredIds.update(current => {
    const exists = current.some(item => item.trim().toLowerCase() === targetKey);
    return exists
      ? current.filter(item => item.trim().toLowerCase() !== targetKey)
      : [...current, modelId];
  });
}

/** The models the form adds: the picked ones, then any typed by hand (comma or line separated). */
export function chosenModelIds(draft: ModelDraft): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...selectedDiscoveredIds(), ...draft.modelName.split(/[,\n]/)]) {
    const id = raw.trim();
    const key = id.toLowerCase();
    if (!id || seen.has(key)) continue;
    seen.add(key);
    ids.push(id);
  }
  return ids;
}

/**
 * Adds every chosen model in one write, each with the form's limits; the host
 * clamps the output limit.
 */
export async function addSelectedModels(draft: ModelDraft): Promise<boolean> {
  const chosenIds = chosenModelIds(draft);
  if (chosenIds.length === 0) return false;
  const modelOptions = parseDraftModelOptions(draft);
  if (!modelOptions) {
    modelEditorError.set(tr("settings.models.invalidLimit"));
    return false;
  }
  const options = mergedDiscoveredOptions(draft);
  if (draft.action === "create" || draft.action === "addModels") {
    return saveProviderModels(draft, chosenIds.map(modelName => ({ modelName, ...modelOptions })));
  }
  if (chosenIds.length === 1) {
    // An older host stores one entry with the whole connection, headers included.
    const match = options.find(opt => opt.id === chosenIds[0]);
    modelDraft.update(current => ({
      ...current,
      modelName: chosenIds[0],
      name: current.name.trim() || match?.label || chosenIds[0],
    }));
    await saveModelDraft();
    return !modelFormOpen();
  }
  const baseUrl = draft.baseUrl.trim();
  const provider = draft.provider.trim() || "openai";
  if (!baseUrl) {
    modelEditorError.set(tr("settings.models.batchBaseRequired"));
    return false;
  }

  // One batch intent: the host mints the ids, derives each request URL and
  // clamps each output limit to its window, in one write.
  const additions = chosenIds.map(id => {
    const match = options.find(opt => opt.id === id);
    return {
      name: match?.label || id,
      provider,
      modelName: id,
      baseUrl,
      apiKey: draft.apiKey.trim(),
      ...modelOptions,
    };
  });

  let added = false;
  await runStep(async () => {
    const result = await upsertModels(additions, saved => `Added ${saved.ids.length} models`);
    if (result) added = true;
    else modelEditorError.set(modelSettingsNotice());
  });
  return added;
}

const connectionTestMessages: Readonly<Record<string, MessageKey>> = {
  image_input_check_failed: "settings.models.imageCheckFailed",
  tls_or_certificate_issue: "settings.models.tlsIssue",
  proxy_issue: "settings.models.proxyIssue",
  network_issue: "error.networkError",
};

function outcomeFromResult(result: ConnectionTestResult | null | undefined): ConnectionTestOutcome {
  if (!result || typeof result.success !== "boolean") {
    return { status: "error", success: false, errorDetails: tr("settings.models.testEmpty") };
  }
  const timeMs = result.response_time_ms ?? result.responseTimeMs;
  if (result.success) {
    return {
      status: "success",
      success: true,
      responseTimeMs: timeMs,
      message: result.message_code === "tool_calls_not_detected" ? tr("settings.models.toolsUnverified")
        : timeMs !== undefined ? tr("settings.models.connectedMs", { time: formatCount(timeMs) }) : tr("common.connected"),
    };
  }
  const category = result.error_category;
  const detail = result.error_details || result.errorDetails || result.message;
  const status = result.http_status;
  let message: string;
  if (status === 407 || status === 404) message = localizeHostError(`HTTP ${status}`, "model");
  else if (status === 403 && category !== "provider_quota" && category !== "provider_billing") message = tr("review.recovery.permission");
  else if (category === "auth" || status === 401) message = tr("settings.models.providerAuthFailed");
  else if (category && !["invalid_request", "model_error", "network", "unknown"].includes(category) && modelErrorReasons[category]) message = tr(modelErrorReasons[category]);
  else if (result.message_code && connectionTestMessages[result.message_code]) message = tr(connectionTestMessages[result.message_code]);
  else message = localizeHostError(detail || (status ? `HTTP ${status}` : ""), "model") || tr("settings.models.testFailed");
  return { status: "error", success: false, responseTimeMs: timeMs, errorDetails: message };
}

export async function testDraftConnection(draft: ModelDraft): Promise<void> {
  const config = buildTransientModelConfig(draft);
  if (!config || !draft.modelName.trim()) {
    draftTestOutcome.set({
      status: "error",
      success: false,
      errorDetails: config ? tr("settings.models.testFields") : draftProblem(draft),
    });
    return;
  }
  const testing: ConnectionTestOutcome = { status: "testing" };
  const device = deviceContext();
  draftTestOutcome.set(testing);
  const current = () => draftTestOutcome() === testing && device === deviceContext();
  try {
    const result = await invokeCommand<ConnectionTestResult>("test_ai_config_connection", {
      config,
    });
    if (current()) draftTestOutcome.set(outcomeFromResult(result));
  } catch (error) {
    if (!current()) return;
    draftTestOutcome.set({
      status: "error",
      success: false,
      errorDetails: localizeHostError(error, "model") || tr("settings.models.testFailed"),
    });
  }
}

export async function testSavedModelConnection(model: StoredModel): Promise<void> {
  const key = JSON.stringify([deviceContext(), model.id]);
  const reason = modelUnavailableReason(model);
  if (reason) {
    modelTestOutcomes.update(current => ({ ...current, [key]: { status: "error", success: false, errorDetails: reason } }));
    return;
  }
  modelTestOutcomes.update(current => ({ ...current, [key]: { status: "testing" } }));
  try {
    const result = await invokeCommand<ConnectionTestResult>("test_ai_config_connection", {
      config: model,
    });
    const outcome = outcomeFromResult(result);
    modelTestOutcomes.update(current => ({ ...current, [key]: outcome }));
  } catch (error) {
    modelTestOutcomes.update(current => ({
      ...current,
      [key]: {
        status: "error",
        success: false,
        errorDetails: localizeHostError(error, "model") || tr("settings.models.testFailed"),
      },
    }));
  }
}

interface SubscriptionAccountInstance {
  account_id?: string;
  is_default?: boolean;
  enabled?: boolean;
  account?: Omit<SubscriptionAccountSummary, "account_id">;
}

/** Reads provider status without fetching quota or starting an authorization flow. */
export async function readSubscriptionProviders(): Promise<Array<Omit<SubscriptionAccountSummary, "account_id">>> {
  const response = await invokeRawCommand<Array<Omit<SubscriptionAccountSummary, "account_id">>>("list_subscription_accounts", {});
  if (!Array.isArray(response)) throw new Error("invalid_response");
  return response;
}

/**
 * Reads the subscription providers and accounts, and each connected one's quota.
 * `list_subscription_accounts` names every provider the host supports (signed in
 * or not), which is what a sign-in starts from; `list_subscription_account_instances`
 * adds the account slots, named by the id the quota command takes. A host without
 * the instances command (older build) has one slot per provider, whose id is the
 * provider key. The quota is never asked for by the account's email.
 */
export async function loadSubscriptions(force = false): Promise<void> {
  if (subscriptionsLoadedOnce && !force) return;
  subscriptionsLoadedOnce = true;
  subscriptionsLoading.set(true);
  try {
    const providers = await readSubscriptionProviders().catch(() => []);
    let instances: SubscriptionAccountInstance[] | null = null;
    try {
      const raw = await invokeRawCommand<SubscriptionAccountInstance[]>("list_subscription_account_instances", {});
      instances = Array.isArray(raw) ? raw : null;
    } catch {
      instances = null;
    }
    const list: SubscriptionAccountSummary[] = [];
    for (const item of instances ?? []) {
      if (!item || !item.account || !item.account.provider) continue;
      list.push({
        ...(item.account as Omit<SubscriptionAccountSummary, "account_id">),
        account_id: String(item.account_id || item.account.provider),
        is_default: item.is_default,
        enabled: item.enabled !== false,
      });
    }
    for (const item of Array.isArray(providers) ? providers : []) {
      if (!item || !item.provider) continue;
      // A provider with a slot is already listed; one without is offered for sign-in.
      if (list.some(entry => entry.provider === item.provider)) continue;
      list.push({ ...item, account_id: item.provider });
    }
    subscriptionAccounts.set(list);
    await Promise.all(
      list
        .filter(item => item.connected && item.account_id)
        .map(async item => {
          const quota = await invokeCommand<SubscriptionQuotaSummary | null>(
            "get_subscription_account_quota",
            {
              provider: item.provider,
              accountId: item.account_id,
              forceRefresh: force,
            },
          ).catch(() => null);
          if (quota && typeof quota === "object") {
            subscriptionQuotas.update(current => ({
              ...current,
              [item.account_id]: quota,
            }));
          }
        }),
    );
  } finally {
    subscriptionsLoading.set(false);
  }
}

/** A subscription sign-in in progress, as `get_subscription_login_status` reports it. */
export interface SubscriptionLoginState {
  provider: string;
  accountId: string;
  sessionId: string;
  status: "starting" | "pending" | "authorized" | "failed" | "cancelled";
  method?: string;
  authorizationUrl?: string;
  userCode?: string;
  instructions?: string;
  error?: string;
  /** The address could not be opened in a browser here; the panel shows it instead. */
  urlUnopened?: boolean;
}

export const subscriptionLogin = signal<SubscriptionLoginState | null>(null);
export const subscriptionSigningOut = signal<string | null>(null);
let loginPoll: ReturnType<typeof setTimeout> | null = null;
const LOGIN_POLL_MS = 1500;
const LOGIN_DEADLINE_MS = 10 * 60_000;

function newSubscriptionLoginSessionId(): string {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }

  const bytes = new Uint8Array(16);
  if (typeof cryptoApi?.getRandomValues === "function") {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function stopLoginPoll(): void {
  if (loginPoll !== null) {
    clearTimeout(loginPoll);
    loginPoll = null;
  }
}

/**
 * Starts the provider's sign-in the way the desktop does: `start_subscription_login`
 * with a session id this surface mints, the authorization address opened in the
 * browser, then `get_subscription_login_status` polled until it settles. While
 * another device is driven the sign-in runs there, so only the device-code method
 * (which needs no browser on that machine) is used; a provider without it says so.
 */
export async function startSubscriptionSignIn(
  provider: string,
  remote: boolean,
  methods: string[] = [],
  accountId: string = provider,
): Promise<void> {
  stopLoginPoll();
  const slotId = accountId || provider;
  const method = remote ? "device" : methods.includes("browser") || methods.length === 0 ? undefined : methods[0];
  if (remote && methods.length > 0 && !methods.includes("device")) {
    subscriptionLogin.set({
      provider,
      accountId: slotId,
      sessionId: "",
      status: "failed",
      error: "This provider signs in through a browser on the machine being driven; sign in there.",
    });
    return;
  }
  const sessionId = newSubscriptionLoginSessionId();
  subscriptionLogin.set({ provider, accountId: slotId, sessionId, status: "starting" });
  const isCurrent = () => subscriptionLogin()?.sessionId === sessionId;
  try {
    const started = await invokeCommand<{
      authorization_url?: string;
      user_code?: string | null;
      instructions?: string;
      method?: string;
    }>("start_subscription_login", { provider, sessionId, ...(method ? { method } : {}) });
    if (!isCurrent()) return;
    const url = started?.authorization_url ?? "";
    let urlUnopened = false;
    if (url) {
      try {
        await openUrl(url);
      } catch {
        urlUnopened = true;
      }
    }
    if (!isCurrent()) return;
    subscriptionLogin.set({
      provider,
      accountId: slotId,
      sessionId,
      status: "pending",
      method: started?.method,
      authorizationUrl: url,
      userCode: started?.user_code ?? undefined,
      instructions: started?.instructions,
      urlUnopened,
    });
    const deadline = Date.now() + LOGIN_DEADLINE_MS;
    const poll = async (): Promise<void> => {
      loginPoll = null;
      const current = subscriptionLogin();
      if (!current || current.sessionId !== sessionId || current.status !== "pending") return;
      try {
        const snapshot = await invokeCommand<{ status?: string; error?: string | null; session_id?: string }>(
          "get_subscription_login_status",
          { provider, sessionId },
        );
        if (!isCurrent()) return;
        const status = snapshot?.status;
        if (status === "authorized") {
          subscriptionLogin.set({ ...current, status: "authorized" });
          await loadSubscriptions(true);
          return;
        }
        if (status === "failed" || status === "cancelled") {
          subscriptionLogin.set({ ...current, status, error: snapshot?.error ?? undefined });
          void loadSubscriptions(true);
          return;
        }
      } catch (error) {
        if (!isCurrent()) return;
        subscriptionLogin.set({ ...current, status: "failed", error: errorMessageOf(error) });
        void loadSubscriptions(true);
        return;
      }
      if (Date.now() > deadline) {
        subscriptionLogin.set({ ...current, status: "failed", error: "The sign-in timed out" });
        void loadSubscriptions(true);
        return;
      }
      loginPoll = setTimeout(() => void poll(), LOGIN_POLL_MS);
    };
    loginPoll = setTimeout(() => void poll(), LOGIN_POLL_MS);
  } catch (error) {
    if (!isCurrent()) return;
    subscriptionLogin.set({
      provider,
      accountId: slotId,
      sessionId,
      status: "failed",
      error: errorMessageOf(error),
    });
    void loadSubscriptions(true);
  }
}

export async function cancelSubscriptionSignIn(): Promise<void> {
  const current = subscriptionLogin();
  stopLoginPoll();
  subscriptionLogin.set(null);
  if (current && current.sessionId && (current.status === "pending" || current.status === "starting")) {
    await invokeCommand("cancel_subscription_login", { provider: current.provider, sessionId: current.sessionId }).catch(
      () => null,
    );
    void loadSubscriptions(true);
  }
}

/** Signs out / forgets one subscription account slot. */
export async function signOutSubscriptionAccount(provider: string, accountId?: string): Promise<void> {
  const slotId = accountId || provider;
  if (!provider || subscriptionSigningOut() === slotId) return;
  subscriptionSigningOut.set(slotId);
  try {
    if (accountId) {
      await invokeCommand("logout_subscription_account_instance", { provider, accountId });
    } else {
      await invokeCommand("logout_subscription_account", { provider });
    }
    if (subscriptionLogin()?.accountId === slotId) {
      stopLoginPoll();
      subscriptionLogin.set(null);
    }
    subscriptionQuotas.update(current => {
      if (!(slotId in current)) return current;
      const next = { ...current };
      delete next[slotId];
      return next;
    });
    await loadSubscriptions(true);
  } catch (error) {
    modelSettingsNotice.set(errorMessageOf(error));
  } finally {
    if (subscriptionSigningOut() === slotId) {
      subscriptionSigningOut.set(null);
    }
  }
}

export function copySubscriptionLoginUrl(): void {
  const url = subscriptionLogin()?.authorizationUrl;
  if (url) void Clipboard.writeText(url).catch(() => undefined);
}
