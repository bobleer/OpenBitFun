//! Readable previews of Office and other documents for the file explorer.
//!
//! Runs on the device that owns the workspace (fleet `ByOwner`): the bytes are
//! read here (this machine or its SSH host) and converted to Markdown by
//! `openbitfun_core::service::filesystem::document_preview`.

use crate::api::path_target::read_file_bytes;
use crate::host::State;
use crate::AppState;
use openbitfun_core::service::filesystem::document_preview::{
    render_document_preview, DocumentPreview,
};
use serde::Deserialize;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewDocumentRequest {
    #[serde(default, alias = "workspace_id")]
    pub workspace_id: Option<String>,
    pub path: String,
}

// @backend-command
pub async fn preview_document(
    state: State<'_, AppState>,
    request: PreviewDocumentRequest,
) -> Result<DocumentPreview, String> {
    let bytes = read_file_bytes(&state, &request.path, request.workspace_id.as_deref()).await?;
    render_document_preview(bytes, &request.path).await
}
