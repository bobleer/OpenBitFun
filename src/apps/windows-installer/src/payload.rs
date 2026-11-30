use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;

pub(crate) const FOOTER_MAGIC: &[u8; 8] = b"OBFINST1";
pub(crate) const FOOTER_SIZE: u64 = 32; // u64 payload_offset + u64 payload_len + u64 meta_len + 8-byte magic
const MAX_METADATA_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InstallerMetadata {
    pub(crate) display_name: String,
    pub(crate) version: String,
    pub(crate) publisher: String,
    pub(crate) bundle_id: String,
    pub(crate) executable: String,
    pub(crate) install_dir_name: String,
    #[serde(default)]
    pub(crate) icon_relative_path: Option<String>,
    #[serde(default)]
    pub(crate) strip_top_dir: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct EmbeddedPayload {
    pub(crate) payload_offset: u64,
    pub(crate) payload_len: u64,
    pub(crate) metadata: InstallerMetadata,
}

/// Returns the end offset of the installer data before any appended Authenticode
/// certificate table (PE `IMAGE_DIRECTORY_ENTRY_SECURITY`).
///
/// For unsigned binaries (or non-PE test files), returns `file_len`.
pub(crate) fn pe_logical_end<R: Read + Seek>(reader: &mut R, file_len: u64) -> io::Result<u64> {
    if file_len < 64 {
        return Ok(file_len);
    }
    reader.seek(SeekFrom::Start(0))?;
    let mut dos = [0u8; 64];
    reader.read_exact(&mut dos)?;
    if &dos[0..2] != b"MZ" {
        return Ok(file_len);
    }

    let pe_offset = u32::from_le_bytes([dos[60], dos[61], dos[62], dos[63]]) as u64;
    if pe_offset + 24 > file_len {
        return Ok(file_len);
    }

    reader.seek(SeekFrom::Start(pe_offset))?;
    let mut pe_hdr = [0u8; 24];
    reader.read_exact(&mut pe_hdr)?;
    if &pe_hdr[0..4] != b"PE\0\0" {
        return Ok(file_len);
    }

    let opt_size = u16::from_le_bytes([pe_hdr[20], pe_hdr[21]]) as u64;
    let opt_offset = pe_offset + 24;
    if opt_size < 2 || opt_offset + opt_size > file_len {
        return Ok(file_len);
    }

    reader.seek(SeekFrom::Start(opt_offset))?;
    let mut magic_buf = [0u8; 2];
    reader.read_exact(&mut magic_buf)?;
    let opt_magic = u16::from_le_bytes(magic_buf);

    // Offset of DataDirectory[0] inside Optional Header:
    // PE32 (0x10B): 96 bytes; PE32+ (0x20B): 112 bytes.
    // Security directory is entry index 4 (each entry is 8 bytes -> +32 bytes).
    let (rva_count_rel, sec_dir_rel) = match opt_magic {
        0x10B => (92u64, 96u64 + 4 * 8),
        0x20B => (108u64, 112u64 + 4 * 8),
        _ => return Ok(file_len),
    };
    if opt_size < sec_dir_rel + 8 {
        return Ok(file_len);
    }

    reader.seek(SeekFrom::Start(opt_offset + rva_count_rel))?;
    let mut count_buf = [0u8; 4];
    reader.read_exact(&mut count_buf)?;
    let num_dirs = u32::from_le_bytes(count_buf);
    if num_dirs <= 4 {
        return Ok(file_len);
    }

    reader.seek(SeekFrom::Start(opt_offset + sec_dir_rel))?;
    let mut sec_buf = [0u8; 8];
    reader.read_exact(&mut sec_buf)?;
    let cert_offset = u32::from_le_bytes([sec_buf[0], sec_buf[1], sec_buf[2], sec_buf[3]]) as u64;
    let cert_size = u32::from_le_bytes([sec_buf[4], sec_buf[5], sec_buf[6], sec_buf[7]]) as u64;

    if cert_offset > 0 && cert_size > 0 && cert_offset + cert_size <= file_len {
        return Ok(cert_offset);
    }
    Ok(file_len)
}

pub(crate) fn read_embedded_payload<R: Read + Seek>(
    reader: &mut R,
) -> Result<EmbeddedPayload, String> {
    let file_len = reader
        .seek(SeekFrom::End(0))
        .map_err(|e| format!("Failed to determine installer size: {e}"))?;
    let logical_end = pe_logical_end(reader, file_len)
        .map_err(|e| format!("Failed to inspect installer header: {e}"))?;

    // If Authenticode padded up to an 8-byte boundary before the certificate table,
    // allow up to 7 zero padding bytes between the footer and `logical_end`.
    let mut found_footer: Option<(u64, [u8; 32])> = None;
    let max_pad = if logical_end < file_len { 7u64 } else { 0u64 };
    for pad in 0..=max_pad {
        if logical_end < FOOTER_SIZE + pad {
            break;
        }
        let footer_pos = logical_end - FOOTER_SIZE - pad;
        reader
            .seek(SeekFrom::Start(footer_pos))
            .map_err(|e| format!("Failed to seek installer footer: {e}"))?;
        let mut footer = [0u8; 32];
        reader
            .read_exact(&mut footer)
            .map_err(|e| format!("Failed to read installer footer: {e}"))?;
        if &footer[24..32] == FOOTER_MAGIC {
            found_footer = Some((footer_pos, footer));
            break;
        }
    }

    let (footer_pos, footer) = found_footer.ok_or_else(|| {
        "This executable does not contain an embedded installation package.".to_string()
    })?;

    let payload_offset = u64::from_le_bytes(footer[0..8].try_into().unwrap());
    let payload_len = u64::from_le_bytes(footer[8..16].try_into().unwrap());
    let meta_len = u64::from_le_bytes(footer[16..24].try_into().unwrap());

    if meta_len == 0 || meta_len > MAX_METADATA_BYTES {
        return Err("Installer metadata size is invalid.".to_string());
    }
    let meta_offset = payload_offset
        .checked_add(payload_len)
        .ok_or_else(|| "Installer payload offset overflow.".to_string())?;
    let expected_footer_pos = meta_offset
        .checked_add(meta_len)
        .ok_or_else(|| "Installer metadata offset overflow.".to_string())?;
    if expected_footer_pos != footer_pos {
        return Err("Installer payload bounds do not match the package footer.".to_string());
    }

    reader
        .seek(SeekFrom::Start(meta_offset))
        .map_err(|e| format!("Failed to seek installer metadata: {e}"))?;
    let mut meta_bytes = vec![0u8; meta_len as usize];
    reader
        .read_exact(&mut meta_bytes)
        .map_err(|e| format!("Failed to read installer metadata: {e}"))?;
    let metadata: InstallerMetadata = serde_json::from_slice(&meta_bytes)
        .map_err(|e| format!("Failed to parse installer metadata: {e}"))?;

    Ok(EmbeddedPayload {
        payload_offset,
        payload_len,
        metadata,
    })
}

pub(crate) fn read_embedded_payload_from_path(path: &Path) -> Result<EmbeddedPayload, String> {
    let mut file = File::open(path)
        .map_err(|e| format!("Failed to open installer {}: {e}", path.display()))?;
    read_embedded_payload(&mut file)
}

/// A `Read + Seek` view over a bounded byte range `[start, start + len)` of a file.
pub(crate) struct BoundedReader<R> {
    inner: R,
    start: u64,
    len: u64,
    pos: u64,
}

impl<R: Read + Seek> BoundedReader<R> {
    pub(crate) fn new(mut inner: R, start: u64, len: u64) -> io::Result<Self> {
        inner.seek(SeekFrom::Start(start))?;
        Ok(Self {
            inner,
            start,
            len,
            pos: 0,
        })
    }
}

impl<R: Read + Seek> Read for BoundedReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.pos >= self.len {
            return Ok(0);
        }
        let remaining = (self.len - self.pos) as usize;
        let to_read = buf.len().min(remaining);
        let n = self.inner.read(&mut buf[..to_read])?;
        self.pos += n as u64;
        Ok(n)
    }
}

impl<R: Read + Seek> Seek for BoundedReader<R> {
    fn seek(&mut self, style: SeekFrom) -> io::Result<u64> {
        let next = match style {
            SeekFrom::Start(offset) => offset as i128,
            SeekFrom::End(delta) => self.len as i128 + delta as i128,
            SeekFrom::Current(delta) => self.pos as i128 + delta as i128,
        };
        if next < 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "invalid seek to a negative position",
            ));
        }
        let clamped = next as u64;
        self.inner.seek(SeekFrom::Start(self.start + clamped))?;
        self.pos = clamped;
        Ok(self.pos)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn sample_meta() -> InstallerMetadata {
        InstallerMetadata {
            display_name: "OpenBitFun".to_string(),
            version: "2.0.0".to_string(),
            publisher: "OpenBitFun Team".to_string(),
            bundle_id: "com.openbitfun.desktop".to_string(),
            executable: "openbitfun-desktop.exe".to_string(),
            install_dir_name: "OpenBitFun".to_string(),
            icon_relative_path: Some("nsh\\icon.ico".to_string()),
            strip_top_dir: Some("OpenBitFun".to_string()),
        }
    }

    fn build_blob(stub: &[u8], zip_bytes: &[u8], meta: &InstallerMetadata) -> Vec<u8> {
        let meta_bytes = serde_json::to_vec(meta).unwrap();
        let mut out = Vec::new();
        out.extend_from_slice(stub);
        let payload_offset = out.len() as u64;
        out.extend_from_slice(zip_bytes);
        let payload_len = zip_bytes.len() as u64;
        out.extend_from_slice(&meta_bytes);
        let meta_len = meta_bytes.len() as u64;
        out.extend_from_slice(&payload_offset.to_le_bytes());
        out.extend_from_slice(&payload_len.to_le_bytes());
        out.extend_from_slice(&meta_len.to_le_bytes());
        out.extend_from_slice(FOOTER_MAGIC);
        out
    }

    fn fake_pe64_stub(cert_offset: u32, cert_size: u32) -> Vec<u8> {
        let mut buf = vec![0u8; 512];
        buf[0..2].copy_from_slice(b"MZ");
        let pe_off: u32 = 0x80;
        buf[60..64].copy_from_slice(&pe_off.to_le_bytes());
        let p = pe_off as usize;
        buf[p..p + 4].copy_from_slice(b"PE\0\0");
        // SizeOfOptionalHeader = 240 (PE32+)
        buf[p + 20..p + 22].copy_from_slice(&240u16.to_le_bytes());
        let opt = p + 24;
        buf[opt..opt + 2].copy_from_slice(&0x20Bu16.to_le_bytes());
        // NumberOfRvaAndSizes = 16
        buf[opt + 108..opt + 112].copy_from_slice(&16u32.to_le_bytes());
        // Security directory (index 4 -> opt + 112 + 32 = opt + 144)
        buf[opt + 144..opt + 148].copy_from_slice(&cert_offset.to_le_bytes());
        buf[opt + 148..opt + 152].copy_from_slice(&cert_size.to_le_bytes());
        buf
    }

    #[test]
    fn reads_unsigned_embedded_payload() {
        let stub = fake_pe64_stub(0, 0);
        let zip_bytes = b"PK\x03\x04dummy-zip";
        let meta = sample_meta();
        let blob = build_blob(&stub, zip_bytes, &meta);

        let mut cursor = Cursor::new(blob);
        let parsed = read_embedded_payload(&mut cursor).unwrap();
        assert_eq!(parsed.payload_offset, stub.len() as u64);
        assert_eq!(parsed.payload_len, zip_bytes.len() as u64);
        assert_eq!(parsed.metadata, meta);

        let mut bounded =
            BoundedReader::new(cursor, parsed.payload_offset, parsed.payload_len).unwrap();
        let mut extracted = Vec::new();
        bounded.read_to_end(&mut extracted).unwrap();
        assert_eq!(extracted, zip_bytes);
    }

    #[test]
    fn reads_authenticode_signed_payload_with_alignment_padding() {
        let stub_placeholder = fake_pe64_stub(0, 0);
        let zip_bytes = b"PK\x03\x04signed-zip-data!";
        let meta = sample_meta();
        let mut blob = build_blob(&stub_placeholder, zip_bytes, &meta);

        // Pad to 8-byte alignment, then append a fake certificate table.
        while blob.len() % 8 != 0 {
            blob.push(0);
        }
        let cert_offset = blob.len() as u32;
        let cert_table = vec![0xAA; 64];
        blob.extend_from_slice(&cert_table);

        // Patch the PE security directory in-place.
        let opt = 0x80 + 24;
        blob[opt + 144..opt + 148].copy_from_slice(&cert_offset.to_le_bytes());
        blob[opt + 148..opt + 152].copy_from_slice(&(cert_table.len() as u32).to_le_bytes());

        let mut cursor = Cursor::new(blob);
        let parsed = read_embedded_payload(&mut cursor).unwrap();
        assert_eq!(parsed.payload_offset, stub_placeholder.len() as u64);
        assert_eq!(parsed.payload_len, zip_bytes.len() as u64);
        assert_eq!(parsed.metadata, meta);
    }

    #[test]
    fn rejects_executable_without_footer() {
        let stub = fake_pe64_stub(0, 0);
        let mut cursor = Cursor::new(stub);
        let err = read_embedded_payload(&mut cursor).unwrap_err();
        assert!(err.contains("does not contain"));
    }
}
