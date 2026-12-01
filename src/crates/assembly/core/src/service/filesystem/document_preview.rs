//! Readable previews of Office and other documents for the file explorer.
//!
//! Word, PowerPoint, Excel (OOXML, legacy binary and OpenDocument), RTF and
//! EPUB are converted to Markdown with the same converter the Read tool uses,
//! on the device that owns the workspace, so the UI only renders the result.
//! PDFs keep their own page viewer and are not handled here.

use serde::Serialize;
use tool_runtime::fs::document::{convert_document_to_markdown, MAX_DOCUMENT_INPUT_BYTES};

/// Markdown a preview returns at most; the rest is cut at a line boundary.
pub const MAX_PREVIEW_MARKDOWN_BYTES: usize = 4 * 1024 * 1024;

/// Extensions the explorer previews through this module.
pub const PREVIEW_DOCUMENT_EXTENSIONS: &[&str] = &[
    "doc", "docx", "docm", "odt", "rtf", "epub", "ppt", "pptx", "pptm", "pps", "ppsx", "ppsm",
    "pot", "odp", "xls", "xlsx", "xlsm", "xlsb", "ods",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentPreview {
    pub markdown: String,
    /// The converter's name for the format (`docx`, `pptx`, `excel`, ...).
    pub source_format: String,
    /// What a page is in this format (`slide`, `sheet`, `page`, ...).
    pub page_kind: String,
    pub page_count: usize,
    /// The Markdown was cut at [`MAX_PREVIEW_MARKDOWN_BYTES`].
    pub truncated: bool,
}

/// Whether `path` names a format [`render_document_preview`] converts.
pub fn is_preview_document_path(path: &str) -> bool {
    path.rsplit_once('.').is_some_and(|(_, extension)| {
        PREVIEW_DOCUMENT_EXTENSIONS
            .iter()
            .any(|supported| extension.eq_ignore_ascii_case(supported))
    })
}

/// Converts a document's bytes into preview Markdown.
pub async fn render_document_preview(
    bytes: Vec<u8>,
    path: &str,
) -> Result<DocumentPreview, String> {
    if !is_preview_document_path(path) {
        return Err(format!("No document preview for '{path}'"));
    }
    if bytes.len() > MAX_DOCUMENT_INPUT_BYTES {
        return Err(format!(
            "The document is larger than {} MiB and cannot be previewed",
            MAX_DOCUMENT_INPUT_BYTES / (1024 * 1024)
        ));
    }
    let converted = convert_document_to_markdown(bytes, path.to_string())
        .await
        .map_err(|error| format!("Cannot preview this document ({}): {error}", error.code()))?;
    let (markdown, truncated) = cut_markdown(&converted.markdown, MAX_PREVIEW_MARKDOWN_BYTES);
    Ok(DocumentPreview {
        markdown,
        source_format: converted.source_format.to_string(),
        page_kind: converted.pagination.page_kind.to_string(),
        page_count: converted.pagination.page_count,
        truncated,
    })
}

/// The first `limit` bytes of `markdown`, ending at a line break when one is near.
fn cut_markdown(markdown: &str, limit: usize) -> (String, bool) {
    if markdown.len() <= limit {
        return (markdown.to_string(), false);
    }
    let mut end = limit;
    while !markdown.is_char_boundary(end) {
        end -= 1;
    }
    if let Some(line_end) = markdown[..end].rfind('\n') {
        end = line_end;
    }
    (markdown[..end].to_string(), true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_office_formats_but_not_pdf_or_text() {
        assert!(is_preview_document_path("/repo/Report.DOCX"));
        assert!(is_preview_document_path("deck.pptx"));
        assert!(is_preview_document_path("sheet.xls"));
        assert!(!is_preview_document_path("manual.pdf"));
        assert!(!is_preview_document_path("notes.md"));
        assert!(!is_preview_document_path("docx"));
    }

    #[test]
    fn cuts_long_markdown_at_a_line_and_char_boundary() {
        let text = "第一行\n第二行很长很长\n";
        let (cut, truncated) = cut_markdown(text, 14);
        assert!(truncated);
        assert_eq!(cut, "第一行");
        assert_eq!(cut_markdown("short", 10), ("short".to_string(), false));
    }

    #[tokio::test]
    async fn refuses_unsupported_paths_and_reports_malformed_documents() {
        assert!(render_document_preview(b"x".to_vec(), "a.txt")
            .await
            .is_err());
        let error = render_document_preview(b"not a zip".to_vec(), "broken.docx")
            .await
            .unwrap_err();
        assert!(error.starts_with("Cannot preview this document"), "{error}");
    }
}
