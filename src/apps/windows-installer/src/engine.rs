use crate::payload::{BoundedReader, EmbeddedPayload, InstallerMetadata};
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use zip::ZipArchive;

pub(crate) const UNINSTALLER_EXE_NAME: &str = "uninstall.exe";
pub(crate) const MANIFEST_FILE_NAME: &str = ".openbitfun-install-manifest.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InstallManifest {
    pub(crate) display_name: String,
    pub(crate) version: String,
    pub(crate) publisher: String,
    pub(crate) bundle_id: String,
    pub(crate) executable: String,
    pub(crate) install_dir: String,
    #[serde(default)]
    pub(crate) desktop_shortcut: Option<String>,
    #[serde(default)]
    pub(crate) start_menu_shortcut: Option<String>,
    #[serde(default)]
    pub(crate) files: Vec<String>,
}

#[derive(Debug, Clone)]
pub(crate) struct InstallOptions {
    pub(crate) install_dir: PathBuf,
    pub(crate) create_desktop_shortcut: bool,
    pub(crate) create_start_menu_shortcut: bool,
    pub(crate) register_uninstall: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct InstallProgress {
    pub(crate) current: usize,
    pub(crate) total: usize,
    pub(crate) message: String,
}

#[derive(Debug, Clone)]
pub(crate) struct InstallOutcome {
    pub(crate) install_dir: PathBuf,
    pub(crate) executable_path: PathBuf,
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) installed_files: usize,
}

/// Normalizes a zip entry path, stripping an optional top-level archive folder
/// (for example `OpenBitFun/...` from `Compress-Archive`).
pub(crate) fn resolve_entry_relative_path(
    enclosed: &Path,
    strip_top_dir: Option<&str>,
) -> Option<PathBuf> {
    let mut components = enclosed.components().peekable();
    if let Some(strip) = strip_top_dir.filter(|s| !s.is_empty()) {
        if let Some(Component::Normal(first)) = components.peek() {
            if first.to_string_lossy().eq_ignore_ascii_case(strip) {
                components.next();
            }
        }
    }
    let mut out = PathBuf::new();
    for component in components {
        match component {
            Component::Normal(seg) => out.push(seg),
            Component::CurDir => {}
            _ => return None,
        }
    }
    if out.as_os_str().is_empty() {
        None
    } else {
        Some(out)
    }
}

pub(crate) fn default_install_dir(metadata: &InstallerMetadata) -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("USERPROFILE")
                .filter(|value| !value.is_empty())
                .map(|home| PathBuf::from(home).join("AppData").join("Local"))
        })
        .unwrap_or_else(|| PathBuf::from(r"C:\Program Files"));
    let dir_name = if metadata.install_dir_name.trim().is_empty() {
        "OpenBitFun"
    } else {
        metadata.install_dir_name.trim()
    };
    base.join("Programs").join(dir_name)
}

pub(crate) fn validate_install_dir(path: &Path) -> Result<(), String> {
    if path.as_os_str().is_empty() {
        return Err("Please choose an installation folder.".to_string());
    }
    if !path.is_absolute() {
        return Err("Installation folder must be an absolute path.".to_string());
    }
    // Prevent installing directly into a drive root (e.g., C:\).
    let normal_count = path
        .components()
        .filter(|component| matches!(component, Component::Normal(_)))
        .count();
    if normal_count == 0 {
        return Err("Cannot install directly into a drive root directory.".to_string());
    }
    Ok(())
}

/// Extracts the embedded zip payload, writes `uninstall.exe` (stub-only bytes),
/// persists the installation manifest, and runs Windows integration (shortcuts +
/// Add/Remove Programs registration).
pub(crate) fn perform_install<F>(
    installer_exe: &Path,
    embedded: &EmbeddedPayload,
    options: &InstallOptions,
    mut on_progress: F,
) -> Result<InstallOutcome, String>
where
    F: FnMut(InstallProgress),
{
    validate_install_dir(&options.install_dir)?;

    let existing_manifest = read_install_manifest(&options.install_dir).ok();
    fs::create_dir_all(&options.install_dir).map_err(|e| {
        format!(
            "Failed to create installation folder {}: {e}",
            options.install_dir.display()
        )
    })?;

    let file = File::open(installer_exe)
        .map_err(|e| format!("Failed to open installer {}: {e}", installer_exe.display()))?;
    let reader = BoundedReader::new(file, embedded.payload_offset, embedded.payload_len)
        .map_err(|e| format!("Failed to locate embedded archive: {e}"))?;
    let mut archive =
        ZipArchive::new(reader).map_err(|e| format!("Embedded archive is invalid: {e}"))?;

    let total_entries = archive.len();
    let total_steps = total_entries + 3;
    let strip_top = embedded.metadata.strip_top_dir.as_deref();
    let mut installed_rel_files = Vec::with_capacity(total_entries);
    let mut total_bytes: u64 = 0;

    for idx in 0..total_entries {
        let mut entry = archive
            .by_index(idx)
            .map_err(|e| format!("Failed to read archive entry #{idx}: {e}"))?;
        let Some(enclosed) = entry.enclosed_name() else {
            return Err(format!("Archive contains an unsafe path: {}", entry.name()));
        };
        let Some(rel_path) = resolve_entry_relative_path(&enclosed, strip_top) else {
            continue;
        };
        let dest_path = options.install_dir.join(&rel_path);

        if entry.is_dir() {
            fs::create_dir_all(&dest_path)
                .map_err(|e| format!("Failed to create directory {}: {e}", dest_path.display()))?;
            continue;
        }

        if let Some(parent) = dest_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create directory {}: {e}", parent.display()))?;
        }

        on_progress(InstallProgress {
            current: idx + 1,
            total: total_steps,
            message: format!("Extracting {}...", rel_path.display()),
        });

        let written =
            extract_entry_to_file(&mut entry, &dest_path, &embedded.metadata.display_name)?;
        total_bytes = total_bytes.saturating_add(written);
        installed_rel_files.push(rel_path.to_string_lossy().replace('/', "\\"));
    }

    // Remove obsolete files from a prior installation in the same folder.
    if let Some(prev) = existing_manifest {
        let current_set: std::collections::HashSet<String> = installed_rel_files
            .iter()
            .map(|p| p.to_ascii_lowercase())
            .collect();
        for old_rel in prev.files {
            if !current_set.contains(&old_rel.to_ascii_lowercase()) {
                let candidate = options.install_dir.join(&old_rel);
                if candidate.is_file() {
                    let _ = fs::remove_file(candidate);
                }
            }
        }
    }

    // Copy stub-only prefix [0..payload_offset] as `uninstall.exe`.
    on_progress(InstallProgress {
        current: total_entries + 1,
        total: total_steps,
        message: "Creating uninstaller...".to_string(),
    });
    let uninstaller_path = options.install_dir.join(UNINSTALLER_EXE_NAME);
    write_uninstaller_stub(installer_exe, embedded.payload_offset, &uninstaller_path)?;

    let executable_path = options.install_dir.join(&embedded.metadata.executable);
    let icon_path = embedded
        .metadata
        .icon_relative_path
        .as_deref()
        .map(|rel| options.install_dir.join(rel))
        .filter(|path| path.is_file())
        .unwrap_or_else(|| executable_path.clone());

    let mut desktop_shortcut = None;
    let mut start_menu_shortcut = None;

    #[cfg(windows)]
    {
        on_progress(InstallProgress {
            current: total_entries + 2,
            total: total_steps,
            message: "Creating shortcuts and registering application...".to_string(),
        });
        if options.create_start_menu_shortcut {
            if let Ok(path) = crate::win32_ops::create_start_menu_shortcut(
                &embedded.metadata.display_name,
                &executable_path,
                &options.install_dir,
                &icon_path,
            ) {
                start_menu_shortcut = Some(path.to_string_lossy().into_owned());
            }
        }
        if options.create_desktop_shortcut {
            if let Ok(path) = crate::win32_ops::create_desktop_shortcut(
                &embedded.metadata.display_name,
                &executable_path,
                &options.install_dir,
                &icon_path,
            ) {
                desktop_shortcut = Some(path.to_string_lossy().into_owned());
            }
        }
        if options.register_uninstall {
            crate::win32_ops::register_uninstall_entry(
                &embedded.metadata,
                &options.install_dir,
                &icon_path,
                &uninstaller_path,
                total_bytes,
            )?;
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (
            &icon_path,
            options.create_desktop_shortcut,
            options.create_start_menu_shortcut,
            options.register_uninstall,
        );
    }

    on_progress(InstallProgress {
        current: total_steps,
        total: total_steps,
        message: "Finalizing installation...".to_string(),
    });

    let manifest = InstallManifest {
        display_name: embedded.metadata.display_name.clone(),
        version: embedded.metadata.version.clone(),
        publisher: embedded.metadata.publisher.clone(),
        bundle_id: embedded.metadata.bundle_id.clone(),
        executable: embedded.metadata.executable.clone(),
        install_dir: options.install_dir.to_string_lossy().into_owned(),
        desktop_shortcut,
        start_menu_shortcut,
        files: installed_rel_files.clone(),
    };
    write_install_manifest(&options.install_dir, &manifest)?;

    Ok(InstallOutcome {
        install_dir: options.install_dir.clone(),
        executable_path,
        installed_files: installed_rel_files.len(),
    })
}

fn extract_entry_to_file<R: Read>(
    entry: &mut R,
    dest_path: &Path,
    display_name: &str,
) -> Result<u64, String> {
    let mut out = match File::create(dest_path) {
        Ok(file) => file,
        Err(err)
            if err.kind() == io::ErrorKind::PermissionDenied || err.raw_os_error() == Some(32) =>
        {
            return Err(format!(
                "Cannot overwrite {} because it is currently in use.\nPlease close {} and try again.",
                dest_path.display(),
                display_name
            ));
        }
        Err(err) => {
            return Err(format!("Failed to write {}: {err}", dest_path.display()));
        }
    };
    io::copy(entry, &mut out).map_err(|e| format!("Failed to extract {}: {e}", dest_path.display()))
}

fn write_uninstaller_stub(
    installer_exe: &Path,
    stub_len: u64,
    dest_path: &Path,
) -> Result<(), String> {
    let mut src =
        File::open(installer_exe).map_err(|e| format!("Failed to read installer binary: {e}"))?;
    let mut dst = File::create(dest_path)
        .map_err(|e| format!("Failed to create {}: {e}", dest_path.display()))?;
    let mut limited = Read::by_ref(&mut src).take(stub_len);
    let copied = io::copy(&mut limited, &mut dst)
        .map_err(|e| format!("Failed to write uninstaller binary: {e}"))?;
    if copied != stub_len {
        return Err("Failed to write complete uninstaller binary.".to_string());
    }
    dst.flush()
        .map_err(|e| format!("Failed to flush uninstaller binary: {e}"))
}

pub(crate) fn read_install_manifest(install_dir: &Path) -> Result<InstallManifest, String> {
    let path = install_dir.join(MANIFEST_FILE_NAME);
    let raw = fs::read(&path)
        .map_err(|e| format!("Failed to read install manifest {}: {e}", path.display()))?;
    serde_json::from_slice(&raw)
        .map_err(|e| format!("Failed to parse install manifest {}: {e}", path.display()))
}

fn write_install_manifest(install_dir: &Path, manifest: &InstallManifest) -> Result<(), String> {
    let path = install_dir.join(MANIFEST_FILE_NAME);
    let json = serde_json::to_vec_pretty(manifest)
        .map_err(|e| format!("Failed to serialize install manifest: {e}"))?;
    fs::write(&path, json)
        .map_err(|e| format!("Failed to write install manifest {}: {e}", path.display()))
}

/// Removes installed application files, shortcuts, and Add/Remove Programs
/// registration. Leaves `uninstall.exe` for post-exit self-cleanup when running
/// from inside `install_dir`.
pub(crate) fn perform_uninstall(
    install_dir: &Path,
    current_exe: Option<&Path>,
    unregister_registry: bool,
) -> Result<InstallManifest, String> {
    let manifest = read_install_manifest(install_dir)?;

    if let Some(shortcut) = manifest.desktop_shortcut.as_deref() {
        let path = Path::new(shortcut);
        if path.is_file() {
            let _ = fs::remove_file(path);
        }
    }
    if let Some(shortcut) = manifest.start_menu_shortcut.as_deref() {
        let path = Path::new(shortcut);
        if path.is_file() {
            let _ = fs::remove_file(path);
        }
    }

    #[cfg(windows)]
    if unregister_registry {
        let _ = crate::win32_ops::unregister_uninstall_entry(&manifest.bundle_id);
    }
    #[cfg(not(windows))]
    let _ = unregister_registry;

    // Delete tracked files first so locked files fail clearly before partial cleanup.
    for rel in &manifest.files {
        let target = install_dir.join(rel);
        if !target.exists() {
            continue;
        }
        if target.is_file() {
            fs::remove_file(&target).map_err(|e| {
                format!(
                    "Cannot remove {} ({e}).\nPlease close {} and try uninstalling again.",
                    target.display(),
                    manifest.display_name
                )
            })?;
        }
    }

    // Remove the manifest file.
    let manifest_path = install_dir.join(MANIFEST_FILE_NAME);
    if manifest_path.is_file() {
        let _ = fs::remove_file(&manifest_path);
    }

    // Remove any remaining empty subdirectories (and non-self files inside tracked subdirs).
    remove_empty_subdirs(install_dir);

    let uninstaller_path = install_dir.join(UNINSTALLER_EXE_NAME);
    let running_as_uninstaller = current_exe
        .and_then(|exe| exe.canonicalize().ok())
        .zip(uninstaller_path.canonicalize().ok())
        .is_some_and(|(a, b)| a == b);

    if !running_as_uninstaller {
        if uninstaller_path.is_file() {
            let _ = fs::remove_file(&uninstaller_path);
        }
        let _ = fs::remove_dir(install_dir);
    }

    Ok(manifest)
}

fn remove_empty_subdirs(root: &Path) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            remove_empty_subdirs(&path);
            let _ = fs::remove_dir(&path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::payload::{read_embedded_payload_from_path, FOOTER_MAGIC};
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    fn create_test_installer(dir: &Path) -> PathBuf {
        let mut zip_buf = Vec::new();
        {
            let mut writer = ZipWriter::new(io::Cursor::new(&mut zip_buf));
            let opts = SimpleFileOptions::default();
            writer
                .start_file("OpenBitFun/openbitfun-desktop.exe", opts)
                .unwrap();
            writer.write_all(b"fake-desktop-exe").unwrap();
            writer
                .start_file("OpenBitFun/nsh/bundle.nshc", opts)
                .unwrap();
            writer.write_all(b"fake-bundle").unwrap();
            writer.finish().unwrap();
        }

        let meta = InstallerMetadata {
            display_name: "OpenBitFun".to_string(),
            version: "2.0.0".to_string(),
            publisher: "OpenBitFun Team".to_string(),
            bundle_id: "com.openbitfun.desktop.test".to_string(),
            executable: "openbitfun-desktop.exe".to_string(),
            install_dir_name: "OpenBitFun".to_string(),
            icon_relative_path: Some("nsh\\icon.ico".to_string()),
            strip_top_dir: Some("OpenBitFun".to_string()),
        };
        let meta_bytes = serde_json::to_vec(&meta).unwrap();
        let stub = b"FAKE-STUB-BINARY";

        let installer_path = dir.join("installer.exe");
        let mut out = File::create(&installer_path).unwrap();
        out.write_all(stub).unwrap();
        let payload_offset = stub.len() as u64;
        out.write_all(&zip_buf).unwrap();
        let payload_len = zip_buf.len() as u64;
        out.write_all(&meta_bytes).unwrap();
        let meta_len = meta_bytes.len() as u64;
        out.write_all(&payload_offset.to_le_bytes()).unwrap();
        out.write_all(&payload_len.to_le_bytes()).unwrap();
        out.write_all(&meta_len.to_le_bytes()).unwrap();
        out.write_all(FOOTER_MAGIC).unwrap();
        installer_path
    }

    #[test]
    fn resolves_entry_path_and_strips_top_dir() {
        let rel = resolve_entry_relative_path(
            Path::new("OpenBitFun/nsh/bundle.nshc"),
            Some("OpenBitFun"),
        )
        .unwrap();
        assert_eq!(rel, PathBuf::from("nsh").join("bundle.nshc"));

        let top_only = resolve_entry_relative_path(Path::new("OpenBitFun"), Some("OpenBitFun"));
        assert!(top_only.is_none());
    }

    #[test]
    fn rejects_invalid_install_dirs() {
        assert!(validate_install_dir(Path::new("")).is_err());
        assert!(validate_install_dir(Path::new("relative/path")).is_err());
        #[cfg(windows)]
        assert!(validate_install_dir(Path::new(r"C:\")).is_err());
    }

    #[test]
    fn install_and_uninstall_roundtrip() {
        let tmp = tempfile::tempdir().unwrap();
        let installer_path = create_test_installer(tmp.path());
        let embedded = read_embedded_payload_from_path(&installer_path).unwrap();

        let target_dir = tmp.path().join("installed").join("OpenBitFun");
        let mut progress_events = 0usize;
        let outcome = perform_install(
            &installer_path,
            &embedded,
            &InstallOptions {
                install_dir: target_dir.clone(),
                create_desktop_shortcut: false,
                create_start_menu_shortcut: false,
                register_uninstall: false,
            },
            |_| progress_events += 1,
        )
        .unwrap();

        assert!(progress_events > 0);
        assert_eq!(outcome.installed_files, 2);
        assert_eq!(
            fs::read(target_dir.join("openbitfun-desktop.exe")).unwrap(),
            b"fake-desktop-exe"
        );
        assert_eq!(
            fs::read(target_dir.join("nsh").join("bundle.nshc")).unwrap(),
            b"fake-bundle"
        );
        assert_eq!(
            fs::read(target_dir.join(UNINSTALLER_EXE_NAME)).unwrap(),
            b"FAKE-STUB-BINARY"
        );
        assert!(target_dir.join(MANIFEST_FILE_NAME).is_file());

        let manifest = perform_uninstall(&target_dir, None, false).unwrap();
        assert_eq!(manifest.display_name, "OpenBitFun");
        assert!(!target_dir.exists());
    }
}
