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

#[cfg(test)]
mod tests {
    use super::*;
    use openbitfun_product_domains::fleet::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    struct Peer {
        supports_paste: bool,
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
            Ok(FleetNavigator {
                devices: vec![FleetDevice {
                    device_id: "peer".into(),
                    host_capabilities: if self.supports_paste {
                        vec!["workspace_clipboard_paste_v1".into()]
                    } else {
                        vec![]
                    },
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
}
