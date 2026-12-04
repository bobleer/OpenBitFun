import { Buffer } from "buffer";
import { createWorkspaceDirectory, type WorkspaceRecord } from "./api";
import type { BackendConnection } from "./backendConnection";
import { BoundedLruCache } from "./boundedCache";
import { backendConnection, entryDeviceId, fleetActive, invokeCommand } from "./bridge";
import { primaryComposerDraft, type ComposerDraftTarget } from "./composerDraftStore";
import { controllerPort } from "./controller/controllerPort";
import { fleetDeviceById } from "./fleetStore";
import { basename } from "./format";
import { tr } from "./i18n";
import { MEDIA_PREVIEW_LIMIT_BYTES, mediaMimeOf } from "./mediaFormats";
import { promptReferenceParts } from "./promptReferences";
import { activeSessionDevice, activeSessionId, activeWorkspace, activeWorkspaceId, activeWorkspaceRoot, deviceContext } from "./state";
import { mergeSessionReferences, messageWithSessionReferences, sessionReferenceKey, type SessionReferenceCandidate } from "./sessionReferences";
import { isRemoteWorkspace } from "./shared/workspaceUtils";
import { resolveOpenBitFunFileUri } from "./ui/markdown";
import { Clipboard, Picker, signal, untracked } from "nsh";

/**
 * Whether the active session runs on this machine with a local workspace, so
 * controller-side `imagePath` files can be read directly by the backend.
 * Remote peers, remote SSH/Docker/WSL workspaces, and browser/phone controllers
 * MUST send image bytes (`dataUrl`) and never controller-local paths.
 */
export interface AttachmentOwner {
  deviceId: string;
  workspace: WorkspaceRecord | null;
}

export function isLocalAttachmentPathAllowed(owner?: AttachmentOwner): boolean {
  if (controllerPort()) return false;
  if (fleetActive()) {
    const targetDevice = owner ? owner.deviceId : activeSessionDevice() || deviceContext();
    if (
      targetDevice &&
      targetDevice !== entryDeviceId() &&
      fleetDeviceById(targetDevice)?.isClientDevice !== true
    ) {
      return false;
    }
  }
  if (isRemoteWorkspace(owner ? owner.workspace : activeWorkspace())) {
    return false;
  }
  return true;
}

/**
 * An image the composer carries into the next turn. The React surface sends the
 * same shape (`ImageContextData`) to `start_dialog_turn`, so an attachment that
 * arrives here reaches the model exactly as it does there: by `image_path` when
 * the bytes already sit on this machine, by `data_url` when they only exist in
 * the clipboard.
 */
export interface ImageAttachment {
  id: string;
  name: string;
  mimeType: string;
  fileSize: number;
  width?: number;
  height?: number;
  imagePath?: string;
  dataUrl?: string;
}

type BoardTurnMetadata = (pane: 0 | 1, sessionKey: string, metadata?: Record<string, unknown>) =>
  Promise<Record<string, unknown> | undefined>;

/** The mounted app supplies its board binding to both composers. */
export const boardTurnMetadata = signal<BoardTurnMetadata | null>(null);

export interface WhiteboardContext {
  reviewFormats?: string[];
  sessionId: string;
  workspaceId: string;
  scope: "board" | "selection";
  snapshotId: string;
  digest: string;
}

export interface FileAttachment {
  whiteboardContext?: WhiteboardContext;
  id: string;
  name: string;
  /** Full path on the workspace host (or relative path when root is unknown). */
  path: string;
  /** Workspace-relative POSIX path when inside the active workspace root. */
  relativePath?: string;
  isDirectory?: boolean;
  source: "file" | "folder" | "pasted-text";
  lineCount?: number;
  charCount?: number;
}

export const LONG_PASTE_MAX_LINES = 50;
export const LONG_PASTE_MAX_CHARS = 1000;

export const imageAttachments = primaryComposerDraft.images;
export const fileAttachments = primaryComposerDraft.files;
export const sessionReferenceAttachments = primaryComposerDraft.references;
export const attachmentNotice = signal<string>("");

let nextId = 0;

export function countTextLines(text: string): number {
  if (!text) return 0;
  return text.split(/\r\n|\r|\n/).length;
}

export function isLongTextPaste(text: string): boolean {
  if (!text) return false;
  return text.length > LONG_PASTE_MAX_CHARS || countTextLines(text) > LONG_PASTE_MAX_LINES;
}

export function toRelativeWorkspacePath(filePath: string, root: string): string | undefined {
  if (!filePath || !root) return undefined;
  const normRoot = root.replace(/\\/g, "/").replace(/\/+$/, "");
  const normPath = filePath.replace(/\\/g, "/");
  if (!normRoot) return undefined;
  if (normPath === normRoot) return ".";
  if (normPath.startsWith(`${normRoot}/`)) {
    return normPath.slice(normRoot.length + 1);
  }
  return undefined;
}

export function addFileAttachment(input: Omit<FileAttachment, "id">): FileAttachment {
  const existing = fileAttachments().find(item => item.path === input.path && item.isDirectory === input.isDirectory);
  if (existing) return existing;
  const entry: FileAttachment = {
    id: `file-attachment-${++nextId}`,
    ...input,
  };
  fileAttachments.update(list => [...list, entry]);
  attachmentNotice.set("");
  return entry;
}

export function attachFileToDraft(target: ComposerDraftTarget, entry: FileAttachment): void {
  target.update(draft => draft.files.some(item => item.path === entry.path && item.isDirectory === entry.isDirectory)
    ? draft : { ...draft, files: [...draft.files, entry] });
}

export function attachImageToDraft(target: ComposerDraftTarget, entry: ImageAttachment): void {
  target.update(draft => ({ ...draft, images: [...draft.images, entry] }));
}

export function removeFileAttachment(id: string): void {
  fileAttachments.update(list => list.filter(entry => entry.id !== id));
}

export function clearFileAttachments(): void {
  fileAttachments.set([]);
}

export interface ParsedUserFileTag {
  key: string;
  kind: "file" | "dir";
  ref: string;
  name: string;
}

const USER_FILE_TAG_PATTERN = /(^|\s)#(file|dir):("(?:[^"\\\r\n]|\\[^\r\n])*"|\S+)/g;

export function formatFileAttachmentTag(entry: Pick<FileAttachment, "path" | "relativePath" | "name" | "isDirectory">): string {
  const ref = (entry.relativePath || entry.path || entry.name).trim();
  const encoded = /[\s"]/.test(ref) ? JSON.stringify(ref) : ref;
  return entry.isDirectory ? `#dir:${encoded}` : `#file:${encoded}`;
}

function decodeFileTagRef(rawRef: string): string {
  if (rawRef.startsWith('"') && rawRef.endsWith('"') && rawRef.length >= 2) {
    try {
      const parsed = JSON.parse(rawRef);
      if (typeof parsed === "string") return parsed;
    } catch {
      return rawRef.slice(1, -1);
    }
  }
  return rawRef;
}

export function extractUserMessageFileTags(raw: string): { files: ParsedUserFileTag[]; text: string } {
  const files: ParsedUserFileTag[] = [];
  const seen = new Set<string>();
  const stripped = promptReferenceParts(raw).map(part => {
    if (part.kind !== "text") return part.token;
    return part.text.replace(USER_FILE_TAG_PATTERN, (match, lead: string, kind: "file" | "dir", rawRef: string) => {
      const ref = decodeFileTagRef(rawRef).trim();
      if (!ref) return match;
      const key = `${kind}:${ref}`;
      if (!seen.has(key)) {
        seen.add(key);
        files.push({ key, kind, ref, name: basename(ref) || ref });
      }
      return lead === "\n" || lead === "\r" ? lead : lead ? " " : "";
    }).replace(/[ \t]{2,}/g, " ");
  }).join("");
  return {
    files,
    text: stripped.trim(),
  };
}

export function composeMessageWithFileAttachments(
  text: string,
  files: ReadonlyArray<Pick<FileAttachment, "path" | "relativePath" | "name" | "isDirectory">>,
): string {
  const trimmed = text.trim();
  if (files.length === 0) return trimmed;
  const tags: string[] = [];
  for (const file of files) {
    const tag = formatFileAttachmentTag(file);
    if (!trimmed.includes(tag)) tags.push(tag);
  }
  if (tags.length === 0) return trimmed;
  return trimmed ? `${trimmed} ${tags.join(" ")}` : tags.join(" ");
}

/** Send the expansion to the host while keeping the original slash invocation in the transcript. */
export function composerMessage(
  text: string,
  files: readonly FileAttachment[],
  references: readonly SessionReferenceCandidate[],
  invocation?: string,
) {
  const body = composeMessageWithFileAttachments(text, files);
  const payload = messageWithSessionReferences(body, references);
  const displayBody = invocation === undefined ? body : composeMessageWithFileAttachments(invocation, files);
  const message = invocation === undefined ? payload : { ...messageWithSessionReferences(displayBody, references), text: payload.text };
  const whiteboardContext = files.find(file => file.whiteboardContext)?.whiteboardContext;
  if (!whiteboardContext) return { message, displayBody };
  return { displayBody, message: { ...message, userMessageMetadata: { ...message.userMessageMetadata, whiteboardContext } } };
}

function isRemoteWorkspaceObj(ws: unknown): boolean {
  if (!ws || typeof ws !== "object") return false;
  return isRemoteWorkspace(ws as Parameters<typeof isRemoteWorkspace>[0]);
}

function formatPastedFileName(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const suffix = Math.floor(Math.random() * 0xffff)
    .toString(16)
    .padStart(4, "0");
  return `pasted-${stamp}-${suffix}.txt`;
}

/**
 * Saves long pasted text (>50 lines or >1000 chars) into `<workspace>/.openbitfun/pasted/`
 * through `create_directory` + `write_file_content` (Routed / Proxied / HANDLED on local,
 * remote SSH/Docker, and CLI peer workspaces) and attaches it as a styled `FileAttachment`.
 */
export async function saveLongTextPasteToWorkspace(
  text: string,
  options?: {
    workspaceId?: string;
    workspaceRoot?: string;
    deviceId?: string;
    connection?: BackendConnection;
    isRemote?: boolean;
    fileName?: string;
  },
): Promise<FileAttachment | null> {
  const connection = options?.connection ?? backendConnection();
  if (backendConnection() !== connection) return null;
  const workspaceId = options?.workspaceId ?? activeWorkspaceId();
  const root = (options?.workspaceRoot ?? activeWorkspaceRoot() ?? "").trim();
  if (!workspaceId || !root) return null;
  const isRemote = options?.isRemote ?? isRemoteWorkspaceObj(activeWorkspace());
  const deviceId = options?.deviceId ?? (activeSessionDevice() || deviceContext());
  const route = fleetActive() && deviceId ? { target: deviceId } : undefined;
  // Remote workspaces always use POSIX paths; Windows local roots keep backslash.
  const sep = !isRemote && /^[A-Za-z]:\\/.test(root) ? "\\" : "/";
  const trimmedRoot = root.replace(/[\\/]+$/, "");
  const pastedDir = `${trimmedRoot}${sep}.openbitfun${sep}pasted`;
  // The provided name labels the chip. Each paste owns a different stored file.
  const fileName = formatPastedFileName();
  const filePath = `${pastedDir}${sep}${fileName}`;
  const relativePath = `.openbitfun/pasted/${fileName}`;

  try {
    try {
      await createWorkspaceDirectory(workspaceId, pastedDir, route);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (!/exist/i.test(msg)) {
        // Proceed to write attempt; write_file_content will surface any real permission/path failure.
      }
    }
    if (backendConnection() !== connection) return null;
    await invokeCommand<unknown>("write_file_content", {
      workspaceId,
      workspacePath: root,
      filePath,
      content: text,
    }, route);
    return {
      id: `file-attachment-${++nextId}`,
      name: options?.fileName || fileName,
      path: filePath,
      relativePath,
      isDirectory: false,
      source: "pasted-text" as const,
      lineCount: countTextLines(text),
      charCount: text.length,
    };
  } catch {
    return null;
  }
}

/**
 * Reads the clipboard's image. A `file:` URL is a path the host can open itself,
 * so the bytes stay out of the app; anything else is fetched and carried as a
 * data URL. A clipboard without an image says so instead of failing the send.
 */
export async function attachImageFromClipboard(): Promise<void> {
  const target = primaryComposerDraft.capture();
  const allowLocalPath = isLocalAttachmentPathAllowed();
  const add = (item: ImageAttachment) => attachImageToDraft(target, item);
  const report = (message: string) => { if (target.isVisible()) attachmentNotice.set(message); };
  attachmentNotice.set("");
  let image: { url: string; size: { width: number; height: number } } | null = null;
  try {
    image = await Clipboard.readImage();
  } catch (error) {
    report(error instanceof Error ? error.message : String(error));
    return;
  }
  if (!image) {
    report(tr("chat.attach.noClipboardImage"));
    return;
  }

  const { width, height } = image.size;
  if (image.url.startsWith("file://") && allowLocalPath) {
    add({
      id: `attachment-${++nextId}`,
      name: nameOfPath(image.url),
      mimeType: mimeOfPath(image.url),
      fileSize: 0,
      width,
      height,
      imagePath: pathOfFileUrl(image.url),
    });
    return;
  }

  try {
    const response = await fetch(image.url);
    if (!response.ok) {
      throw new Error(tr("error.unsupported"));
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    const contentType =
      response.headers.get("content-type") ??
      (image.url.startsWith("file://") ? mimeOfPath(image.url) : "image/png");
    add({
      id: `attachment-${++nextId}`,
      name: image.url.startsWith("file://") ? nameOfPath(image.url) : `clipboard-${nextId}.${extensionOf(contentType)}`,
      mimeType: contentType,
      fileSize: bytes.byteLength,
      width,
      height,
      dataUrl: `data:${contentType};base64,${Buffer.from(bytes).toString("base64")}`,
    });
  } catch (error) {
    report(
      image.url.startsWith("file://")
        ? tr("error.unsupported")
        : error instanceof Error
          ? error.message
          : String(error),
    );
  }
}

/**
 * Lets the user pick image files with the system picker. The bytes travel as a
 * data URL, the same field a clipboard image uses, so the host needs no access
 * to this machine's file system (a remote or Peer host could not open a local
 * path anyway). A runtime without the `picker` capability says so.
 */
export async function attachImagesFromPicker(
  onAdd?: (attachment: ImageAttachment) => void,
  isVisible?: () => boolean,
): Promise<number> {
  const target = primaryComposerDraft.capture();
  const report = (message: string) => { if ((isVisible ?? target.isVisible)()) attachmentNotice.set(message); };
  attachmentNotice.set("");
  let picked: Array<{ file: File; size: { width: number; height: number } }> = [];
  try {
    picked = await Picker.pickImages({ multiple: true, limit: 8, maxDimension: 2048 });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    report(
      message.includes("ERR_ACCESS_DENIED") ? tr("chat.attach.pickerUnavailable") : message,
    );
    return 0;
  }
  const addTarget = onAdd ?? (item => attachImageToDraft(target, item));
  let added = 0;
  for (const image of picked) {
    try {
      const bytes = new Uint8Array(await image.file.arrayBuffer());
      const mimeType = image.file.type || "image/png";
      addTarget({
        id: `attachment-${++nextId}`,
        name: image.file.name || `image-${nextId}.${extensionOf(mimeType)}`,
        mimeType,
        fileSize: bytes.byteLength,
        width: image.size.width,
        height: image.size.height,
        dataUrl: `data:${mimeType};base64,${Buffer.from(bytes).toString("base64")}`,
      });
      added += 1;
    } catch (error) {
      report(error instanceof Error ? error.message : String(error));
    }
  }
  return added;
}

/** Drops an attachment from the next turn; the array is replaced so `<Each>` re-renders. */
export function removeAttachment(id: string): void {
  imageAttachments.update(list => list.filter(entry => entry.id !== id));
}

export function addSessionReference(reference: SessionReferenceCandidate): void {
  sessionReferenceAttachments.update(current => mergeSessionReferences(current, [reference]));
}

export function removeSessionReference(key: string): void {
  sessionReferenceAttachments.update(current => current.filter(reference => sessionReferenceKey(reference) !== key));
}

/** Serializes a list of image attachments into the wire shape `submit_user_message` / `start_dialog_turn` expects. */
export function buildAttachmentContexts(list: ReadonlyArray<ImageAttachment>, owner?: AttachmentOwner) {
  const allowLocalPath = isLocalAttachmentPathAllowed(owner);
  return list
    .filter(entry => Boolean(entry.dataUrl) || (allowLocalPath && Boolean(entry.imagePath)))
    .map(entry => ({
      id: entry.id,
      mime_type: entry.mimeType,
      image_name: entry.name,
      file_size: entry.fileSize,
      source: "clipboard" as const,
      ...(allowLocalPath && entry.imagePath ? { image_path: entry.imagePath } : {}),
      ...(entry.dataUrl ? { data_url: entry.dataUrl } : {}),
      ...(entry.width ? { width: entry.width } : {}),
      ...(entry.height ? { height: entry.height } : {}),
    }));
}

/** The request field `start_dialog_turn` takes, empty when nothing is attached. */
export function attachmentContexts() {
  return buildAttachmentContexts(imageAttachments());
}

export interface AttachmentPreviewOwner {
  workspaceId?: string | null;
  deviceId?: string | null;
  sessionId?: string | null;
  workspace?: WorkspaceRecord | null;
}

type AttachmentPreviewCacheEntry =
  | { status: "ready"; dataUrl: string }
  | { status: "error" };

const ATTACHMENT_PREVIEW_CACHE_MAX_ENTRIES = 64;
const ATTACHMENT_PREVIEW_CACHE_MAX_BYTES = 48 * 1024 * 1024;
const attachmentPreviewCache = signal<Record<string, AttachmentPreviewCacheEntry>>({});
const attachmentPreviewLru = new BoundedLruCache<string, AttachmentPreviewCacheEntry>({
  maxEntries: ATTACHMENT_PREVIEW_CACHE_MAX_ENTRIES,
  maxBytes: ATTACHMENT_PREVIEW_CACHE_MAX_BYTES,
  sizeOf: entry => (entry.status === "ready" ? entry.dataUrl.length : 64),
});
const attachmentPreviewPending = new Set<string>();
const attachmentPreviewConnectionIds = new WeakMap<BackendConnection, number>();
let nextAttachmentPreviewConnectionId = 1;

function attachmentPreviewConnectionTag(): number {
  const conn = backendConnection();
  if (!conn) return 0;
  let id = attachmentPreviewConnectionIds.get(conn);
  if (!id) {
    id = nextAttachmentPreviewConnectionId++;
    attachmentPreviewConnectionIds.set(conn, id);
  }
  return id;
}

function setAttachmentPreviewCacheEntry(key: string, entry: AttachmentPreviewCacheEntry): void {
  const evicted = attachmentPreviewLru.set(key, entry);
  attachmentPreviewCache.update(current => {
    const next: Record<string, AttachmentPreviewCacheEntry> = { ...current, [key]: entry };
    for (const stale of evicted) delete next[stale];
    return next;
  });
}

function sniffBase64ImageMime(encoded: string, fallbackPath?: string, fallbackMime?: string): string {
  const head = encoded.trimStart().slice(0, 16);
  if (head.startsWith("iVBORw0KGgo")) return "image/png";
  if (head.startsWith("/9j/")) return "image/jpeg";
  if (head.startsWith("R0lGOD")) return "image/gif";
  if (head.startsWith("UklGR")) return "image/webp";
  if (head.startsWith("Qk")) return "image/bmp";
  if (head.startsWith("PHN2Zy") || head.startsWith("PD94bW")) return "image/svg+xml";
  if (fallbackMime && fallbackMime.toLowerCase().startsWith("image/")) return fallbackMime;
  if (fallbackPath) {
    const byExt = mediaMimeOf(fallbackPath, "");
    if (byExt.startsWith("image/")) return byExt;
  }
  return "image/png";
}

function resolveAttachmentImageReadPath(
  rawPath: string,
  workspaceId: string,
  sessionId: string,
): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return "";
  if (/^openbitfun:\/\//i.test(trimmed)) {
    return resolveOpenBitFunFileUri(trimmed, { workspaceId, sessionId })?.path ?? "";
  }
  if (/^file:\/\//i.test(trimmed)) {
    return pathOfFileUrl(trimmed);
  }
  return trimmed;
}

function ensureAttachmentImageLoaded(
  key: string,
  filePath: string,
  workspaceId: string,
  deviceId: string,
  mimeHint?: string,
): void {
  if (!filePath || attachmentPreviewPending.has(key) || key in untracked(() => attachmentPreviewCache())) {
    return;
  }
  const route = fleetActive() && deviceId ? { target: deviceId } : undefined;
  attachmentPreviewPending.add(key);
  void (async () => {
    try {
      try {
        const meta = await invokeCommand<{ size?: number } | null>("get_file_metadata", {
          ...(workspaceId ? { workspaceId } : {}),
          path: filePath,
        }, route);
        const size = Number(meta?.size ?? Number.NaN);
        if (Number.isFinite(size) && size > MEDIA_PREVIEW_LIMIT_BYTES) {
          setAttachmentPreviewCacheEntry(key, { status: "error" });
          return;
        }
      } catch {
        // Metadata check is best-effort; proceed to read_file_content.
      }
      const encoded = await invokeCommand<string>("read_file_content", {
        ...(workspaceId ? { workspaceId } : {}),
        filePath,
        encoding: "base64",
      }, route);
      if (!encoded) {
        setAttachmentPreviewCacheEntry(key, { status: "error" });
        return;
      }
      const mime = sniffBase64ImageMime(encoded, filePath, mimeHint);
      setAttachmentPreviewCacheEntry(key, {
        status: "ready",
        dataUrl: `data:${mime};base64,${encoded}`,
      });
    } catch {
      setAttachmentPreviewCacheEntry(key, { status: "error" });
    } finally {
      attachmentPreviewPending.delete(key);
    }
  })();
}

/**
 * Resolves a displayable preview `src` for an image attachment or persisted
 * `UserImage` across composer chips, rerun chips, and transcript bubbles.
 *
 * NSH's `<Image>` refuses `file://` URLs (`access.allows_media`), so path-only
 * attachments (pasted local files, persisted runtime snapshots, and
 * `openbitfun://runtime/...` URIs across local, remote, and peer hosts) are
 * hydrated into `data:` URLs via `read_file_content(..., "base64")`.
 */
export function attachmentPreviewSrc(
  entry: { dataUrl?: string; imagePath?: string; mimeType?: string },
  owner?: AttachmentPreviewOwner,
): string {
  if (entry.dataUrl) return entry.dataUrl;
  const rawPath = entry.imagePath?.trim();
  if (!rawPath) return "";

  const workspaceId = (owner?.workspaceId ?? activeWorkspaceId() ?? "").trim();
  const deviceId = (owner?.deviceId ?? (activeSessionDevice() || deviceContext()) ?? "").trim();
  const sessionId = (owner?.sessionId ?? activeSessionId() ?? "").trim();
  const resolvedPath = resolveAttachmentImageReadPath(rawPath, workspaceId, sessionId);
  if (!resolvedPath) return "";

  const key = `${attachmentPreviewConnectionTag()}|${deviceId}|${workspaceId}|${resolvedPath}`;
  const cached = attachmentPreviewCache()[key];
  if (cached?.status === "ready") {
    return cached.dataUrl;
  }
  if (!cached) {
    ensureAttachmentImageLoaded(key, resolvedPath, workspaceId, deviceId, entry.mimeType);
    // Wait for base64 hydration instead of flashing a blocked `file://` URL into NSH `<Image>`.
    return "";
  }

  const allowOwner: AttachmentOwner | undefined = owner
    ? { deviceId, workspace: owner.workspace ?? activeWorkspace() }
    : undefined;
  if (!/^openbitfun:\/\//i.test(resolvedPath) && isLocalAttachmentPathAllowed(allowOwner)) {
    return fileUrlOfPath(resolvedPath);
  }
  return "";
}

/**
 * A local path as a `file:` URL on every OS. `file://` + a Windows path reads
 * its drive as a host (`file://C:/x`), so a drive path gets the empty host
 * (`file:///C:/x`) and a UNC path its server (`\\srv\share` -> `file://srv/share`).
 * POSIX paths are left as they are (a backslash is a character there).
 */
export function fileUrlOfPath(path: string): string {
  if (path.startsWith("file://")) return path;
  if (/^[A-Za-z]:[\\/]/.test(path)) return `file:///${path.replace(/\\/g, "/")}`;
  if (path.startsWith("\\\\")) return `file:${path.replace(/\\/g, "/")}`;
  return `file://${path.startsWith("/") ? "" : "/"}${path}`;
}

export function pathOfFileUrl(url: string): string {
  let withoutScheme = url.startsWith("file://") ? url.slice("file://".length) : url;
  if (/^localhost\//i.test(withoutScheme)) {
    withoutScheme = withoutScheme.slice("localhost".length);
  }
  if (/^\/+[A-Za-z]:[\\/]/.test(withoutScheme)) {
    withoutScheme = withoutScheme.replace(/^\/+/, "");
  } else if (url.startsWith("file://") && withoutScheme && !withoutScheme.startsWith("/")) {
    // `file://srv/share/x` names a UNC path: keep its server.
    withoutScheme = `//${withoutScheme}`;
  }
  try {
    return decodeURIComponent(withoutScheme);
  } catch {
    return withoutScheme;
  }
}

function nameOfPath(url: string): string {
  const path = pathOfFileUrl(url);
  const name = path.split(/[\\/]/).filter(Boolean).pop();
  return name ?? "image.png";
}

function mimeOfPath(url: string): string {
  const extension = nameOfPath(url).split(".").pop()?.toLowerCase() ?? "";
  switch (extension) {
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    default:
      return "image/png";
  }
}

function extensionOf(contentType: string): string {
  switch (contentType.toLowerCase()) {
    case "image/jpeg":
      return "jpg";
    case "image/gif":
      return "gif";
    case "image/webp":
      return "webp";
    default:
      return "png";
  }
}
