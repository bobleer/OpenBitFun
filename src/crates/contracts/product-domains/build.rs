fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    #[cfg(feature = "miniapp")]
    whiteboard::assemble().expect("assemble the built-in whiteboard runtime");
}

#[cfg(feature = "miniapp")]
mod whiteboard {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use flate2::{read::GzDecoder, write::GzEncoder, Compression};
    use sha2::{Digest, Sha256};
    use std::{
        collections::HashMap,
        env,
        error::Error,
        fs,
        io::{Read, Write},
        path::{Path, PathBuf},
    };

    const ASSETS: &str = "src/miniapp/builtin/assets/mind-map";
    const FONT_URI: &str = "data:font/woff2;base64,";
    const FONT_REFERENCE: &str = "@@openbitfun-font:";
    const LOADER_START: &str = "await unpack(\"";
    const MAX_IPC_BYTES: usize = 16 * 1024 * 1024;

    type BuildResult<T> = Result<T, Box<dyn Error>>;

    pub(super) fn assemble() -> BuildResult<()> {
        let root = Path::new(ASSETS);
        let archive = root.join("dist/ui.bundle.js");
        let runtime = root.join("ui.runtime.pack");
        println!("cargo:rerun-if-changed={}", archive.display());
        println!("cargo:rerun-if-changed={}", runtime.display());

        // This is the original prebuilt MiniApp. Its archived SDK fonts are
        // content-addressed so newer app code can reuse them without recopying
        // the large archive into Git. No frontend source is compiled here.
        let archive = fs::read_to_string(archive)?;
        let mut template = archive.split(LOADER_START);
        let leading = template.next().ok_or("missing whiteboard loader")?;
        let Some((archived_css, between)) = template.next().and_then(|part| part.split_once('"'))
        else {
            return Err("missing whiteboard CSS archive member".into());
        };
        let Some((archived_js, trailing)) = template.next().and_then(|part| part.split_once('"'))
        else {
            return Err("missing whiteboard JavaScript archive member".into());
        };
        if template.next().is_some() {
            return Err("unexpected whiteboard archive member".into());
        }
        let sources = [decode_member(archived_css)?, decode_member(archived_js)?];
        let fonts = sources
            .iter()
            .flat_map(|source| font_members(source))
            .collect();

        let packed = fs::read_to_string(runtime)?;
        let mut members = packed.lines();
        let css = restore_member(
            members.next().ok_or("missing packed whiteboard CSS")?,
            &fonts,
        )?;
        let js = restore_member(
            members
                .next()
                .ok_or("missing packed whiteboard JavaScript")?,
            &fonts,
        )?;
        if members.next().is_some() {
            return Err("unexpected packed whiteboard runtime member".into());
        }
        let bundle =
            format!("{leading}{LOADER_START}{css}\"{between}{LOADER_START}{js}\"{trailing}");
        if bundle.len() >= MAX_IPC_BYTES {
            return Err("the assembled whiteboard exceeds the MiniApp IPC frame limit".into());
        }
        let out = PathBuf::from(env::var_os("OUT_DIR").ok_or("missing Cargo output path")?);
        fs::write(out.join("builtin-mind-map.js"), bundle)?;
        Ok(())
    }

    fn decode_member(data: &str) -> BuildResult<String> {
        let compressed = STANDARD.decode(data)?;
        let mut text = String::new();
        GzDecoder::new(compressed.as_slice()).read_to_string(&mut text)?;
        Ok(text)
    }

    fn font_members(text: &str) -> impl Iterator<Item = (String, &str)> {
        text.match_indices(FONT_URI).filter_map(|(start, _)| {
            let encoded = start + FONT_URI.len();
            let length = text[encoded..]
                .bytes()
                .take_while(|byte| {
                    byte.is_ascii_alphanumeric() || matches!(*byte, b'+' | b'/' | b'=')
                })
                .count();
            let uri = &text[start..encoded + length];
            (length > 0).then(|| (format!("{:x}", Sha256::digest(uri.as_bytes())), uri))
        })
    }

    fn restore_member(data: &str, fonts: &HashMap<String, &str>) -> BuildResult<String> {
        let decoded = decode_member(data)?;
        let mut parts = decoded.split(FONT_REFERENCE);
        let mut restored = String::from(parts.next().unwrap_or_default());
        for part in parts {
            let (hash, tail) = part
                .split_once("@@")
                .ok_or("invalid whiteboard font reference")?;
            let uri = fonts
                .get(hash)
                .ok_or_else(|| format!("missing archived whiteboard font {hash}"))?;
            restored.push_str(uri);
            restored.push_str(tail);
        }
        let mut compressed = GzEncoder::new(Vec::new(), Compression::best());
        compressed.write_all(restored.as_bytes())?;
        Ok(STANDARD.encode(compressed.finish()?))
    }
}
