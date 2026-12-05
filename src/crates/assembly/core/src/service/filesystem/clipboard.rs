//! Controller-side file import from the native clipboard or a file-manager drop.
//! The workspace owner receives destination paths and bytes.
use super::upload::{self, PasteOperation, PasteTargetRequest, WorkspaceUploadRequest};
use crate::service::fleet::FleetControlHost;
use crate::service_agent_runtime::CoreServiceAgentRuntime;
use anyhow::{bail, Context, Result};
use base64::Engine;
use openbitfun_services_core::workspace_transfer::UploadStatus;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use tokio::{
    fs,
    io::{AsyncReadExt, AsyncSeekExt},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ControllerPasteRequest {
    pub source_paths: Vec<PathBuf>,
    pub workspace_id: String,
    pub target_directory: String,
    /// None addresses a workspace hosted by the native controller itself.
    pub target_device_id: Option<String>,
    /// Controller-only progress correlation. Older callers omit it.
    pub transfer_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PasteFilesResponse {
    pub success_count: usize,
    pub failed_files: Vec<FailedFile>,
    pub directory_count: usize,
}

#[derive(Debug, Serialize)]
pub struct FailedFile {
    pub path: String,
    pub error: String,
}

struct Destination<'a> {
    host: &'a dyn FleetControlHost,
    workspace: &'a str,
    peer: Option<&'a str>,
    local_directory: Option<PathBuf>,
}

impl Destination<'_> {
    async fn target(&self, parent: &str, operation: PasteOperation) -> Result<String> {
        let request = PasteTargetRequest {
            workspace_id: self.workspace.into(),
            parent: parent.into(),
            operation,
        };
        if let Some(peer) = self.peer {
            let result = self
                .host
                .fleet_call(
                    peer,
                    "workspace_paste_target",
                    json!({ "request": request }),
                )
                .await?;
            return Ok(serde_json::from_value(result)?);
        }
        upload::workspace_paste_target(request)
            .await
            .map_err(anyhow::Error::msg)
    }

    async fn upload(
        &self,
        path: &str,
        transfer_id: &str,
        mut action: Value,
    ) -> Result<UploadStatus> {
        action["workspaceId"] = self.workspace.into();
        action["path"] = path.into();
        action["transferId"] = transfer_id.into();
        if let Some(peer) = self.peer {
            let result = self
                .host
                .fleet_call(peer, "workspace_file_upload", json!({ "request": action }))
                .await?;
            return Ok(serde_json::from_value(result)?);
        }
        // This direct, controller-local operation also serves signed-out SSH and
        // Docker workspaces. Network callers retain the authenticated account scope.
        let request: WorkspaceUploadRequest = serde_json::from_value(action)?;
        upload::workspace_file_upload("desktop-local-clipboard".into(), request)
            .await
            .map_err(anyhow::Error::msg)
    }

    async fn send_file(
        &self,
        mut file: fs::File,
        destination: &str,
        expected_bytes: u64,
        mut acknowledge: impl FnMut(u64) + Send,
    ) -> Result<()> {
        let mut buffer = vec![0; 768 * 1024];
        let mut digest = Sha256::new();
        let mut total = 0u64;
        loop {
            let n = file.read(&mut buffer).await?;
            if n == 0 {
                break;
            }
            digest.update(&buffer[..n]);
            total += n as u64;
        }
        if total != expected_bytes {
            bail!("Source file size changed during transfer");
        }
        file.rewind().await?;
        let id = transfer_id();
        let result: Result<()> = async {
            let begin = json!({
                "action": "begin",
                "totalBytes": total,
                "sha256": format!("{:x}", digest.finalize()),
                "expectedHash": "",
            });
            let mut status = match self.upload(destination, &id, begin).await {
                Ok(status) => status,
                Err(error) => self
                    .upload(destination, &id, json!({"action": "status"}))
                    .await
                    .map_err(|_| error)?,
            };
            let mut offset = 0;
            loop {
                if status.transfer_id != id
                    || status.total_bytes != total
                    || status.next_offset != offset
                {
                    bail!("Unexpected workspace upload cursor");
                }
                if offset > 0 {
                    acknowledge(offset);
                }
                if offset == total {
                    break;
                }
                let n = file.read(&mut buffer).await?;
                if n == 0 || n as u64 > total - offset {
                    bail!("Clipboard source changed during transfer");
                }
                let append = json!({
                    "action": "append",
                    "offset": offset,
                    "contentBase64": base64::engine::general_purpose::STANDARD.encode(&buffer[..n]),
                });
                status = match self.upload(destination, &id, append).await {
                    Ok(next) => next,
                    Err(error) => {
                        let observed = self
                            .upload(destination, &id, json!({"action": "status"}))
                            .await?;
                        if observed.next_offset == offset {
                            return Err(error);
                        }
                        observed
                    }
                };
                offset += n as u64;
            }
            let finished = match self
                .upload(destination, &id, json!({"action": "finish"}))
                .await
            {
                Ok(done) => done,
                Err(error) => {
                    let observed = self
                        .upload(destination, &id, json!({"action": "status"}))
                        .await?;
                    if !observed.completed {
                        return Err(error);
                    }
                    observed
                }
            };
            if finished.transfer_id != id
                || !finished.completed
                || finished.next_offset != total
                || finished.total_bytes != total
            {
                bail!("Workspace upload did not finish");
            }
            Ok(())
        }
        .await;
        // Cancel releases the cursor after a confirmed finish and removes the
        // unpublished staging file on failure.
        let _ = self
            .upload(destination, &id, json!({"action":"cancel"}))
            .await;
        result
    }

    async fn copy_item(
        &self,
        source: &Path,
        parent: &str,
        mut progress: impl FnMut(u64, u64) + Send,
    ) -> Result<bool> {
        let path = source.to_owned();
        let local_directory = self.local_directory.clone();
        let selection = tokio::task::spawn_blocking(move || {
            openbitfun_services_core::workspace_reader::ClipboardSource::inspect(
                &path,
                local_directory.as_deref(),
            )
        })
        .await??;
        let total = selection
            .entries
            .iter()
            .try_fold(0u64, |sum, entry| sum.checked_add(entry.bytes))
            .context("Source directory exceeds the supported transfer size")?;
        let mut done = 0;
        progress(0, total);
        let transfer_id = transfer_id();
        let stage = self
            .target(
                parent,
                PasteOperation::Begin {
                    transfer_id: transfer_id.clone(),
                },
            )
            .await?;
        let result: Result<()> = async {
            let mut destinations = Vec::<String>::with_capacity(selection.entries.len());
            for entry in &selection.entries {
                let (entry_parent, name) = match entry.parent {
                    None => (stage.as_str(), "item"),
                    Some(index) => (
                        destinations[index].as_str(),
                        entry
                            .relative
                            .file_name()
                            .and_then(|n| n.to_str())
                            .context("Invalid clipboard file name")?,
                    ),
                };
                let target = self
                    .target(
                        entry_parent,
                        PasteOperation::Entry {
                            name: name.into(),
                            directory: entry.directory,
                        },
                    )
                    .await?;
                if !entry.directory {
                    let file = selection.open_file(&entry.relative).await?;
                    self.send_file(file, &target, entry.bytes, |offset| {
                        progress(done + offset, total)
                    })
                    .await?;
                    done += entry.bytes;
                }
                destinations.push(target);
            }
            self.target(
                parent,
                PasteOperation::Publish {
                    transfer_id: transfer_id.clone(),
                    name: selection.name.clone(),
                },
            )
            .await?;
            Ok(())
        }
        .await;
        // Always dispose only this transfer's private stage. An interrupted file
        // or folder never becomes a partially populated visible destination.
        if let Err(error) = self
            .target(parent, PasteOperation::Discard { transfer_id })
            .await
        {
            log::warn!("Clipboard transfer staging cleanup failed: {error}");
        }
        result?;
        Ok(selection.entries[0].directory)
    }
}

fn transfer_id() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

pub async fn paste(
    host: &dyn FleetControlHost,
    request: ControllerPasteRequest,
    mut progress: impl FnMut(usize, u64, u64) + Send,
) -> Result<PasteFilesResponse, String> {
    if request.workspace_id.trim().is_empty() || request.target_directory.is_empty() {
        return Err("A workspace and destination directory are required".into());
    }
    let local_directory = if let Some(peer) = &request.target_device_id {
        let nav = host.navigator().await.map_err(|e| e.to_string())?;
        let row = nav
            .devices
            .iter()
            .find(|row| row.device_id == *peer)
            .ok_or("Target device is unavailable")?;
        if !row
            .host_capabilities
            .iter()
            .any(|c| c == "workspace_clipboard_paste_v1")
        {
            return Err("Update OpenBitFun on the target device to paste clipboard files".into());
        }
        None
    } else {
        let (target, _) = CoreServiceAgentRuntime::scoped_remote_file_target_with_identity(
            &request.target_directory,
            None,
            Some(&request.workspace_id),
            None,
            None,
        )
        .await?;
        if target.remote {
            None
        } else {
            Some(PathBuf::from(target.checked_workspace_directory().await?))
        }
    };
    let destination = Destination {
        host,
        workspace: &request.workspace_id,
        peer: request.target_device_id.as_deref(),
        local_directory,
    };
    let mut result = PasteFilesResponse {
        success_count: 0,
        failed_files: Vec::new(),
        directory_count: 0,
    };
    for (index, source) in request.source_paths.iter().enumerate() {
        progress(index, 0, 0);
        match destination
            .copy_item(source, &request.target_directory, |done, total| {
                progress(index, done, total)
            })
            .await
        {
            Ok(directory) => {
                result.success_count += 1;
                result.directory_count += usize::from(directory);
            }
            Err(error) => result.failed_files.push(FailedFile {
                path: source.display().to_string(),
                error: error.to_string(),
            }),
        }
    }
    Ok(result)
}

/// Bounded attachment size so an accidental large drop cannot stall the relay or host.
pub const MAX_CONTROLLER_ATTACHMENT_BYTES: u64 = 32 * 1024 * 1024;
/// Bounded inline image size sent as a data URL to another host.
pub const MAX_CONTROLLER_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
/// Maximum number of files staged when dropping a folder onto another host.
pub const MAX_CONTROLLER_FOLDER_FILES: usize = 200;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StageControllerAttachmentsRequest {
    pub source_paths: Vec<PathBuf>,
    #[serde(default)]
    pub workspace_id: String,
    /// None addresses a workspace hosted by the native controller itself.
    #[serde(default)]
    pub target_device_id: Option<String>,
    /// Controller-only progress correlation.
    #[serde(default)]
    pub transfer_id: Option<String>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StagedImageAttachment {
    pub source_path: String,
    pub name: String,
    pub mime_type: String,
    pub file_size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data_url: Option<String>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StagedFileAttachment {
    pub source_path: String,
    pub name: String,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relative_path: Option<String>,
    pub is_directory: bool,
    pub size_bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
    pub staged: bool,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StageControllerAttachmentsResponse {
    pub images: Vec<StagedImageAttachment>,
    pub files: Vec<StagedFileAttachment>,
    pub failed: Vec<FailedFile>,
}

fn safe_attachment_segment(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|ch| {
            if ch.is_control() || "/\\:*?\"<>|".contains(ch) {
                '_'
            } else {
                ch
            }
        })
        .collect();
    let trimmed = cleaned.trim_start_matches('.');
    let mut end = trimmed.len().min(180);
    while !trimmed.is_char_boundary(end) {
        end -= 1;
    }
    let slice = &trimmed[..end];
    if slice.is_empty() {
        "attachment".to_string()
    } else {
        slice.to_string()
    }
}

fn inline_image_mime_for_extension(name: &str) -> Option<&'static str> {
    let ext = Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())?;
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        _ => None,
    }
}

fn sniff_inline_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.len() >= 3 && bytes[0] == 0xff && bytes[1] == 0xd8 && bytes[2] == 0xff {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else if bytes.starts_with(b"BM") {
        Some("image/bmp")
    } else {
        None
    }
}

#[cfg(feature = "agent-runtime")]
fn image_dimensions_from_bytes(bytes: &[u8]) -> Option<(u32, u32)> {
    image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .ok()?
        .into_dimensions()
        .ok()
}

#[cfg(not(feature = "agent-runtime"))]
fn image_dimensions_from_bytes(_bytes: &[u8]) -> Option<(u32, u32)> {
    None
}

#[cfg(feature = "agent-runtime")]
fn image_dimensions_from_path(path: &Path) -> Option<(u32, u32)> {
    image::image_dimensions(path).ok()
}

#[cfg(not(feature = "agent-runtime"))]
fn image_dimensions_from_path(_path: &Path) -> Option<(u32, u32)> {
    None
}

fn relative_posix_path(source: &Path, workspace_root: Option<&Path>) -> Option<String> {
    let root = workspace_root?;
    let canonical_root = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let canonical_source = std::fs::canonicalize(source).unwrap_or_else(|_| source.to_path_buf());
    let rel = canonical_source.strip_prefix(&canonical_root).ok()?;
    let parts: Vec<String> = rel
        .components()
        .filter_map(|component| match component {
            std::path::Component::Normal(seg) => Some(seg.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect();
    if parts.is_empty() {
        Some(".".to_string())
    } else {
        Some(parts.join("/"))
    }
}

/// Stage controller-local files, folders, or images for a session composer.
///
/// - Same-machine local workspace: verifies existence, real file/folder kind,
///   dimensions, and workspace-relative path without copying bytes.
/// - Fleet peer or remote SSH/Docker workspace: reads images into inline data
///   URLs and streams files/folders in 768 KiB SHA-256-verified chunks into
///   `openbitfun://runtime/<workspaceId>/attachments/<uploadId>/...` via
///   `workspace_file_upload`. Never emits controller-local paths for remote hosts.
pub async fn stage_controller_attachments(
    host: &dyn FleetControlHost,
    request: StageControllerAttachmentsRequest,
    mut progress: impl FnMut(usize, u64, u64) + Send,
) -> Result<StageControllerAttachmentsResponse, String> {
    let workspace_id = request.workspace_id.trim().to_string();
    let peer = request
        .target_device_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_string);

    let (requires_staging, supports_runtime_upload, local_workspace_root) =
        if let Some(peer_id) = peer.as_deref() {
            let nav = host.navigator().await.map_err(|e| e.to_string())?;
            let row = nav
                .devices
                .iter()
                .find(|row| row.device_id == peer_id)
                .ok_or("Target device is unavailable")?;
            let supports = row
                .host_capabilities
                .iter()
                .any(|cap| cap == "runtime_attachment_upload_v1");
            (true, supports, None)
        } else if !workspace_id.is_empty() {
            let config = crate::agentic::core::SessionConfig {
                tool_presentation_mode: Default::default(),
                workspace_id: Some(workspace_id.clone()),
                ..Default::default()
            };
            match crate::agentic::workspace::WorkspaceBinding::from_session(
                &crate::service::workspace::WorkspaceServiceSource::Registered,
                &config,
            )
            .await
            {
                Some(binding) if binding.is_remote() => (true, true, None),
                Some(binding) => (false, true, Some(binding.root_path().to_path_buf())),
                None => (false, true, None),
            }
        } else {
            (false, true, None)
        };

    let destination = Destination {
        host,
        workspace: &workspace_id,
        peer: peer.as_deref(),
        local_directory: None,
    };

    let mut response = StageControllerAttachmentsResponse::default();

    for (index, source) in request.source_paths.iter().enumerate() {
        let source_str = source.to_string_lossy().into_owned();
        progress(index, 0, 0);
        let meta = match fs::metadata(source).await {
            Ok(meta) => meta,
            Err(error) => {
                response.failed.push(FailedFile {
                    path: source_str,
                    error: format!("Cannot access file: {error}"),
                });
                continue;
            }
        };
        let is_dir = meta.is_dir();
        if !is_dir && !meta.is_file() {
            response.failed.push(FailedFile {
                path: source_str,
                error: "Only regular files and folders can be attached".into(),
            });
            continue;
        }
        let name = source
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|n| !n.is_empty())
            .unwrap_or("attachment")
            .to_string();

        // 1. Supported images travel as ImageAttachment (path locally, inline dataUrl remotely).
        if !is_dir {
            if let Some(ext_mime) = inline_image_mime_for_extension(&name) {
                let file_size = meta.len();
                if !requires_staging {
                    let source_for_dims = source.clone();
                    let dims = tokio::task::spawn_blocking(move || {
                        image_dimensions_from_path(&source_for_dims)
                    })
                    .await
                    .ok()
                    .flatten();
                    response.images.push(StagedImageAttachment {
                        source_path: source_str.clone(),
                        name,
                        mime_type: ext_mime.to_string(),
                        file_size,
                        width: dims.map(|(w, _)| w),
                        height: dims.map(|(_, h)| h),
                        image_path: Some(source_str),
                        data_url: None,
                    });
                    continue;
                }
                if file_size > MAX_CONTROLLER_IMAGE_BYTES {
                    response.failed.push(FailedFile {
                        path: source_str,
                        error: format!(
                            "Image exceeds the {} MiB limit",
                            MAX_CONTROLLER_IMAGE_BYTES / (1024 * 1024)
                        ),
                    });
                    continue;
                }
                match fs::read(source).await {
                    Ok(bytes) => {
                        if let Some(real_mime) = sniff_inline_image_mime(&bytes) {
                            let dims = image_dimensions_from_bytes(&bytes);
                            let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
                            response.images.push(StagedImageAttachment {
                                source_path: source_str,
                                name,
                                mime_type: real_mime.to_string(),
                                file_size: bytes.len() as u64,
                                width: dims.map(|(w, _)| w),
                                height: dims.map(|(_, h)| h),
                                image_path: None,
                                data_url: Some(format!("data:{real_mime};base64,{encoded}")),
                            });
                            progress(index, bytes.len() as u64, bytes.len() as u64);
                            continue;
                        }
                        // Misnamed image file: fall through to regular file staging below.
                    }
                    Err(error) => {
                        response.failed.push(FailedFile {
                            path: source_str,
                            error: format!("Failed to read image: {error}"),
                        });
                        continue;
                    }
                }
            }
        }

        // 2. Local same-machine local workspace: zero-copy canonical reference with exact kind/size.
        if !requires_staging {
            let relative_path = relative_posix_path(source, local_workspace_root.as_deref());
            response.files.push(StagedFileAttachment {
                source_path: source_str.clone(),
                name,
                path: source_str,
                relative_path,
                is_directory: is_dir,
                size_bytes: if is_dir { 0 } else { meta.len() },
                mime_type: None,
                staged: false,
            });
            continue;
        }

        // 3. Peer device or remote SSH/Docker workspace: stream into runtime attachment URI.
        if workspace_id.is_empty() {
            response.failed.push(FailedFile {
                path: source_str,
                error: "A workspace is required to attach files on another device".into(),
            });
            continue;
        }
        if !supports_runtime_upload {
            response.failed.push(FailedFile {
                path: source_str,
                error: "Update OpenBitFun on the target device to attach files from another device"
                    .into(),
            });
            continue;
        }

        let inspect_path = source.clone();
        let selection = match tokio::task::spawn_blocking(move || {
            openbitfun_services_core::workspace_reader::ClipboardSource::inspect(
                &inspect_path,
                None,
            )
        })
        .await
        {
            Ok(Ok(selection)) => selection,
            Ok(Err(error)) => {
                response.failed.push(FailedFile {
                    path: source_str,
                    error: error.to_string(),
                });
                continue;
            }
            Err(error) => {
                response.failed.push(FailedFile {
                    path: source_str,
                    error: error.to_string(),
                });
                continue;
            }
        };

        let file_entries: Vec<usize> = selection
            .entries
            .iter()
            .enumerate()
            .filter_map(|(idx, entry)| (!entry.directory).then_some(idx))
            .collect();
        if file_entries.is_empty() {
            response.failed.push(FailedFile {
                path: source_str,
                error: "Folder contains no files to attach".into(),
            });
            continue;
        }
        if file_entries.len() > MAX_CONTROLLER_FOLDER_FILES {
            response.failed.push(FailedFile {
                path: source_str,
                error: format!(
                    "Folder contains too many files ({} > {})",
                    file_entries.len(),
                    MAX_CONTROLLER_FOLDER_FILES
                ),
            });
            continue;
        }
        let total_bytes = match selection
            .entries
            .iter()
            .try_fold(0u64, |sum, entry| sum.checked_add(entry.bytes))
        {
            Some(total) if total <= MAX_CONTROLLER_ATTACHMENT_BYTES => total,
            _ => {
                response.failed.push(FailedFile {
                    path: source_str,
                    error: format!(
                        "Attachment exceeds the {} MiB limit",
                        MAX_CONTROLLER_ATTACHMENT_BYTES / (1024 * 1024)
                    ),
                });
                continue;
            }
        };

        let upload_id = &uuid::Uuid::new_v4().simple().to_string()[..12];
        let safe_root = safe_attachment_segment(&selection.name);
        let root_uri =
            format!("openbitfun://runtime/{workspace_id}/attachments/{upload_id}/{safe_root}");

        progress(index, 0, total_bytes);
        let mut done_bytes = 0u64;
        let mut stage_error: Option<String> = None;

        for entry_idx in file_entries {
            let entry = &selection.entries[entry_idx];
            let target_uri = if !is_dir {
                root_uri.clone()
            } else {
                let mut rel_segments = Vec::new();
                for component in entry.relative.components() {
                    if let std::path::Component::Normal(seg) = component {
                        rel_segments.push(safe_attachment_segment(&seg.to_string_lossy()));
                    }
                }
                if rel_segments.is_empty() {
                    continue;
                }
                format!("{root_uri}/{}", rel_segments.join("/"))
            };
            let file = match selection.open_file(&entry.relative).await {
                Ok(file) => file,
                Err(error) => {
                    stage_error = Some(error.to_string());
                    break;
                }
            };
            if let Err(error) = destination
                .send_file(file, &target_uri, entry.bytes, |offset| {
                    progress(index, done_bytes + offset, total_bytes)
                })
                .await
            {
                stage_error = Some(error.to_string());
                break;
            }
            done_bytes += entry.bytes;
        }

        if let Some(error) = stage_error {
            response.failed.push(FailedFile {
                path: source_str,
                error,
            });
            continue;
        }
        progress(index, total_bytes, total_bytes);
        response.files.push(StagedFileAttachment {
            source_path: source_str,
            name: selection.name,
            path: root_uri,
            relative_path: None,
            is_directory: is_dir,
            size_bytes: total_bytes,
            mime_type: None,
            staged: true,
        });
    }

    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;
    use openbitfun_product_domains::fleet::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    struct Peer {
        supports_paste: bool,
        supports_runtime_attachment: bool,
        lose_first_ack: AtomicBool,
        refuse_publish: bool,
        source_parent: String,
    }

    #[async_trait::async_trait]
    impl FleetControlHost for Peer {
        fn local_device_id(&self) -> Option<String> {
            Some("controller".into())
        }
        async fn navigator(&self) -> Result<FleetNavigator> {
            let mut caps = Vec::new();
            if self.supports_paste {
                caps.push("workspace_clipboard_paste_v1".into());
            }
            if self.supports_runtime_attachment {
                caps.push("runtime_attachment_upload_v1".into());
            }
            Ok(FleetNavigator {
                devices: vec![FleetDevice {
                    device_id: "peer".into(),
                    host_capabilities: caps,
                    ..Default::default()
                }],
                ..Default::default()
            })
        }
        async fn device_detail(&self, _: &str) -> Result<FleetDeviceDetail> {
            unreachable!()
        }
        async fn models(&self, _: Option<&str>) -> Result<FleetModels> {
            unreachable!()
        }
        async fn prompts(&self) -> Result<FleetPromptsResponse> {
            unreachable!()
        }
        async fn dispatch_answer(&self, _: &str, _: Value) -> Result<Value> {
            unreachable!()
        }
        async fn fleet_call(&self, peer: &str, command: &str, args: Value) -> Result<Value> {
            assert_eq!(peer, "peer");
            assert!(!args.to_string().contains(&self.source_parent));
            let request = args["request"].clone();
            assert!(request["workspaceId"].is_string());
            match command {
                "workspace_paste_target" => {
                    if request["action"] == "publish" && self.refuse_publish {
                        bail!("peer refused publication");
                    }
                    let path = upload::workspace_paste_target(serde_json::from_value(request)?)
                        .await
                        .map_err(anyhow::Error::msg)?;
                    Ok(json!(path))
                }
                "workspace_file_upload" => {
                    let lose_ack = request["action"] == "append"
                        && self.lose_first_ack.swap(false, Ordering::SeqCst);
                    let result = upload::workspace_file_upload(
                        "paste-test-account".into(),
                        serde_json::from_value(request)?,
                    )
                    .await
                    .map_err(anyhow::Error::msg)?;
                    if lose_ack {
                        bail!("lost append acknowledgement");
                    }
                    Ok(json!(result))
                }
                _ => panic!("Unexpected peer command: {command}"),
            }
        }
    }

    #[tokio::test]
    async fn clipboard_paste_publishes_on_captured_peer_and_keeps_failed_trees_private() {
        let source = tempfile::tempdir().unwrap();
        let folder = source.path().join("资料");
        std::fs::create_dir_all(folder.join("empty")).unwrap();
        let bytes = vec![0xab; 800_017];
        std::fs::write(folder.join("image.bin"), &bytes).unwrap();
        std::fs::write(folder.join("zero"), []).unwrap();
        let target = tempfile::tempdir().unwrap();
        let owner =
            crate::service::workspace::legacy_compat::register_local_fixture(target.path(), None)
                .await;
        let root = target.path().canonicalize().unwrap();
        std::fs::create_dir(root.join("资料")).unwrap();
        std::fs::write(root.join("资料/original"), b"keep").unwrap();
        // A controller predating progress events sends this same transfer without an id.
        let request = || {
            serde_json::from_value::<ControllerPasteRequest>(json!({
                "sourcePaths": [&folder],
                "workspaceId": owner.id,
                "targetDirectory": root.to_str().unwrap(),
                "targetDeviceId": "peer",
            }))
            .unwrap()
        };
        assert!(request().transfer_id.is_none());
        let mut peer = Peer {
            supports_paste: false,
            supports_runtime_attachment: false,
            lose_first_ack: AtomicBool::new(true),
            refuse_publish: false,
            source_parent: source.path().file_name().unwrap().to_string_lossy().into(),
        };
        assert!(paste(&peer, request(), |_, _, _| {})
            .await
            .unwrap_err()
            .contains("Update"));
        peer.supports_paste = true;
        let mut events = Vec::new();
        let result = paste(&peer, request(), |index, done, total| {
            events.push((index, done, total))
        })
        .await
        .unwrap();
        let total = bytes.len() as u64;
        assert!(events.starts_with(&[(0, 0, 0), (0, 0, total)]));
        assert_eq!(events.last(), Some(&(0, total, total)));
        assert!(events.iter().any(|&(_, done, _)| done > 0 && done < total));
        assert!(events[1..]
            .windows(2)
            .all(|pair| pair[1].0 == 0 && pair[1].1 > pair[0].1 && pair[1].2 == total));
        assert!(result.failed_files.is_empty(), "{:?}", result.failed_files);
        assert_eq!((result.success_count, result.directory_count), (1, 1));
        assert_eq!(std::fs::read(root.join("资料/original")).unwrap(), b"keep");
        assert_eq!(
            std::fs::read(root.join("资料 (1)/image.bin")).unwrap(),
            bytes
        );
        assert!(root.join("资料 (1)/empty").is_dir());
        assert_eq!(
            std::fs::metadata(root.join("资料 (1)/zero")).unwrap().len(),
            0
        );
        assert!(!peer.lose_first_ack.load(Ordering::SeqCst));
        peer.refuse_publish = true;
        let result = paste(&peer, request(), |_, _, _| {}).await.unwrap();
        assert_eq!(result.success_count, 0);
        assert!(result.failed_files[0].error.contains("refused publication"));
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 2);
        peer.refuse_publish = false;
        let file_request = || ControllerPasteRequest {
            source_paths: vec![folder.join("image.bin")],
            ..request()
        };
        let (a, b) = tokio::join!(
            paste(&peer, file_request(), |_, _, _| {}),
            paste(&peer, file_request(), |_, _, _| {})
        );
        assert_eq!(a.unwrap().success_count, 1);
        assert_eq!(b.unwrap().success_count, 1);
        assert_eq!(std::fs::read(root.join("image.bin")).unwrap(), bytes);
        assert_eq!(std::fs::read(root.join("image (1).bin")).unwrap(), bytes);
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 4);

        let local_request = ControllerPasteRequest {
            target_device_id: None,
            source_paths: vec![root.clone(), folder.clone()],
            ..request()
        };
        let mut events = Vec::new();
        let local = paste(&peer, local_request, |i, done, total| {
            events.push((i, done, total))
        })
        .await
        .unwrap();
        assert_eq!((local.success_count, local.directory_count), (1, 1));
        assert_eq!(local.failed_files.len(), 1);
        assert!(local.failed_files[0].error.contains("into itself"));
        assert_eq!(events.last(), Some(&(1, 800_017, 800_017)));
        assert!(root.join("资料 (2)/empty").is_dir());
        assert_eq!(
            std::fs::read(root.join("资料 (2)/image.bin")).unwrap(),
            bytes
        );
    }

    #[tokio::test]
    async fn stage_controller_attachments_streams_files_folders_and_images_to_peer_runtime() {
        let controller_dir = tempfile::tempdir().unwrap();
        let doc_path = controller_dir.path().join("spec draft.md");
        std::fs::write(&doc_path, b"# Architecture Spec\nHello peer!").unwrap();

        let folder_path = controller_dir.path().join("bundle");
        std::fs::create_dir_all(folder_path.join("nested")).unwrap();
        std::fs::write(folder_path.join("nested/data.json"), b"{\"ok\":true}").unwrap();

        // Valid 1x1 PNG bytes.
        let png_bytes = base64::engine::general_purpose::STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
            .unwrap();
        let img_path = controller_dir.path().join("shot.png");
        std::fs::write(&img_path, &png_bytes).unwrap();

        let target_dir = tempfile::tempdir().unwrap();
        let owner = crate::service::workspace::legacy_compat::register_local_fixture(
            target_dir.path(),
            None,
        )
        .await;

        let mut peer = Peer {
            supports_paste: false,
            supports_runtime_attachment: false,
            lose_first_ack: AtomicBool::new(false),
            refuse_publish: false,
            source_parent: controller_dir
                .path()
                .file_name()
                .unwrap()
                .to_string_lossy()
                .into(),
        };

        // 1. Legacy peer without runtime_attachment_upload_v1 still accepts inline images,
        //    and explicitly refuses non-image files without leaking controller paths.
        let legacy = stage_controller_attachments(
            &peer,
            StageControllerAttachmentsRequest {
                source_paths: vec![img_path.clone(), doc_path.clone()],
                workspace_id: owner.id.clone(),
                target_device_id: Some("peer".into()),
                transfer_id: None,
            },
            |_, _, _| {},
        )
        .await
        .unwrap();
        assert_eq!(legacy.images.len(), 1);
        assert!(legacy.images[0].image_path.is_none());
        assert!(legacy.images[0]
            .data_url
            .as_deref()
            .unwrap()
            .starts_with("data:image/png;base64,"));
        assert!(legacy.files.is_empty());
        assert_eq!(legacy.failed.len(), 1);
        assert!(legacy.failed[0].error.contains("Update OpenBitFun"));

        // 2. Modern peer stages single files AND folders into openbitfun://runtime/<ws>/attachments/...
        peer.supports_runtime_attachment = true;
        let staged = stage_controller_attachments(
            &peer,
            StageControllerAttachmentsRequest {
                source_paths: vec![doc_path.clone(), folder_path.clone()],
                workspace_id: owner.id.clone(),
                target_device_id: Some("peer".into()),
                transfer_id: None,
            },
            |_, _, _| {},
        )
        .await
        .unwrap();
        assert!(staged.failed.is_empty(), "{:?}", staged.failed);
        assert_eq!(staged.files.len(), 2);

        let staged_doc = &staged.files[0];
        assert!(!staged_doc.is_directory);
        assert!(staged_doc.staged);
        assert!(staged_doc
            .path
            .starts_with(&format!("openbitfun://runtime/{}/attachments/", owner.id)));
        assert!(staged_doc.path.ends_with("/spec draft.md"));

        let staged_folder = &staged.files[1];
        assert!(staged_folder.is_directory);
        assert!(staged_folder.staged);
        assert!(staged_folder
            .path
            .starts_with(&format!("openbitfun://runtime/{}/attachments/", owner.id)));
        assert!(staged_folder.path.ends_with("/bundle"));

        // Verify the uploaded bytes actually exist on the target runtime root.
        let (doc_target, _) = CoreServiceAgentRuntime::scoped_remote_file_target_with_identity(
            &staged_doc.path,
            None,
            Some(&owner.id),
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(
            std::fs::read(&doc_target.path).unwrap(),
            b"# Architecture Spec\nHello peer!"
        );

        let nested_uri = format!("{}/nested/data.json", staged_folder.path);
        let (nested_target, _) = CoreServiceAgentRuntime::scoped_remote_file_target_with_identity(
            &nested_uri,
            None,
            Some(&owner.id),
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(
            std::fs::read(&nested_target.path).unwrap(),
            b"{\"ok\":true}"
        );

        // 3. Same-machine local workspace returns direct verified metadata without copying.
        let inside_ws = target_dir.path().join("src/app.ts");
        std::fs::create_dir_all(inside_ws.parent().unwrap()).unwrap();
        std::fs::write(&inside_ws, b"export const x = 1;").unwrap();
        let local = stage_controller_attachments(
            &peer,
            StageControllerAttachmentsRequest {
                source_paths: vec![inside_ws.clone(), folder_path.clone(), img_path.clone()],
                workspace_id: owner.id.clone(),
                target_device_id: None,
                transfer_id: None,
            },
            |_, _, _| {},
        )
        .await
        .unwrap();
        assert!(local.failed.is_empty(), "{:?}", local.failed);
        assert_eq!(local.images.len(), 1);
        assert_eq!(
            local.images[0].image_path.as_deref(),
            Some(img_path.to_string_lossy().as_ref())
        );
        assert!(local.images[0].data_url.is_none());
        assert_eq!(local.files.len(), 2);
        assert_eq!(local.files[0].relative_path.as_deref(), Some("src/app.ts"));
        assert!(!local.files[0].is_directory);
        assert!(!local.files[0].staged);
        assert!(local.files[1].is_directory);
        assert!(local.files[1].relative_path.is_none());
        assert!(!local.files[1].staged);
    }
}
