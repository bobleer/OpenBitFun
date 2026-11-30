#![cfg(windows)]

use crate::payload::InstallerMetadata;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use windows::core::{Interface, HSTRING, PCWSTR};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, IPersistFile, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED,
};
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegDeleteTreeW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
    KEY_WRITE, REG_DWORD, REG_OPTION_NON_VOLATILE, REG_SZ,
};
use windows::Win32::UI::Shell::{
    FOLDERID_Desktop, FOLDERID_Programs, IShellLinkW, SHGetKnownFolderPath, ShellLink,
    KNOWN_FOLDER_FLAG,
};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const UNINSTALL_REG_ROOT: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall";

fn to_wide_null(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(Some(0)).collect()
}

fn known_folder_path(folder_id: &windows::core::GUID) -> Result<PathBuf, String> {
    // SAFETY: SHGetKnownFolderPath allocates a CoTaskMem UTF-16 string that we
    // convert immediately and release via CoTaskMemFree.
    unsafe {
        let raw = SHGetKnownFolderPath(folder_id, KNOWN_FOLDER_FLAG(0), None)
            .map_err(|e| format!("Failed to resolve Windows known folder: {e}"))?;
        let text = raw
            .to_string()
            .map_err(|e| format!("Failed to decode Windows known folder path: {e}"))?;
        windows::Win32::System::Com::CoTaskMemFree(Some(raw.as_ptr() as *const _));
        Ok(PathBuf::from(text))
    }
}

pub(crate) fn create_start_menu_shortcut(
    display_name: &str,
    executable: &Path,
    working_dir: &Path,
    icon_path: &Path,
) -> Result<PathBuf, String> {
    let programs = known_folder_path(&FOLDERID_Programs)?;
    let link_path = programs.join(format!("{}.lnk", sanitize_filename(display_name)));
    create_shortcut(&link_path, executable, working_dir, icon_path, display_name)?;
    Ok(link_path)
}

pub(crate) fn create_desktop_shortcut(
    display_name: &str,
    executable: &Path,
    working_dir: &Path,
    icon_path: &Path,
) -> Result<PathBuf, String> {
    let desktop = known_folder_path(&FOLDERID_Desktop)?;
    let link_path = desktop.join(format!("{}.lnk", sanitize_filename(display_name)));
    create_shortcut(&link_path, executable, working_dir, icon_path, display_name)?;
    Ok(link_path)
}

fn sanitize_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "OpenBitFun".to_string()
    } else {
        trimmed.to_string()
    }
}

fn create_shortcut(
    link_path: &Path,
    executable: &Path,
    working_dir: &Path,
    icon_path: &Path,
    description: &str,
) -> Result<(), String> {
    if let Some(parent) = link_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| {
            format!(
                "Failed to create shortcut directory {}: {e}",
                parent.display()
            )
        })?;
    }

    // SAFETY: COM is initialized on the calling thread for the duration of this
    // function (or already initialized with apartment threading).
    unsafe {
        let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let should_uninit = hr.is_ok();
        let result = (|| -> windows::core::Result<()> {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            link.SetPath(&HSTRING::from(executable.as_os_str()))?;
            link.SetWorkingDirectory(&HSTRING::from(working_dir.as_os_str()))?;
            link.SetDescription(&HSTRING::from(description))?;
            if icon_path.exists() {
                link.SetIconLocation(&HSTRING::from(icon_path.as_os_str()), 0)?;
            }
            let persist: IPersistFile = link.cast()?;
            let wide = to_wide_null(&link_path.to_string_lossy());
            persist.Save(PCWSTR(wide.as_ptr()), true)?;
            Ok(())
        })();
        if should_uninit {
            CoUninitialize();
        }
        result.map_err(|e| format!("Failed to create shortcut {}: {e}", link_path.display()))
    }
}

fn uninstall_key_subpath(bundle_id: &str) -> String {
    format!(r"{UNINSTALL_REG_ROOT}\{}", sanitize_filename(bundle_id))
}

pub(crate) fn register_uninstall_entry(
    metadata: &InstallerMetadata,
    install_dir: &Path,
    icon_path: &Path,
    uninstaller_path: &Path,
    total_bytes: u64,
) -> Result<(), String> {
    let subkey = uninstall_key_subpath(&metadata.bundle_id);
    let subkey_wide = to_wide_null(&subkey);
    let mut hkey = HKEY::default();

    // SAFETY: Win32 registry calls operate on valid null-terminated UTF-16
    // buffers and close `hkey` before returning.
    unsafe {
        let status = RegCreateKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey_wide.as_ptr()),
            Some(0),
            PCWSTR::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_WRITE,
            None,
            &mut hkey,
            None,
        );
        if status.is_err() {
            return Err(format!(
                "Failed to open uninstall registry key: {:?}",
                status
            ));
        }

        let uninstall_cmd = format!("\"{}\" --uninstall", uninstaller_path.display());
        let quiet_uninstall_cmd = format!("\"{}\" --uninstall /S", uninstaller_path.display());
        let estimated_kb = ((total_bytes / 1024).max(1)).min(u32::MAX as u64) as u32;

        let write_result = (|| -> Result<(), String> {
            set_reg_sz(hkey, "DisplayName", &metadata.display_name)?;
            set_reg_sz(hkey, "DisplayVersion", &metadata.version)?;
            set_reg_sz(hkey, "Publisher", &metadata.publisher)?;
            set_reg_sz(hkey, "DisplayIcon", &icon_path.to_string_lossy())?;
            set_reg_sz(hkey, "InstallLocation", &install_dir.to_string_lossy())?;
            set_reg_sz(hkey, "UninstallString", &uninstall_cmd)?;
            set_reg_sz(hkey, "QuietUninstallString", &quiet_uninstall_cmd)?;
            set_reg_dword(hkey, "NoModify", 1)?;
            set_reg_dword(hkey, "NoRepair", 1)?;
            set_reg_dword(hkey, "EstimatedSize", estimated_kb)?;
            Ok(())
        })();

        let _ = RegCloseKey(hkey);
        write_result
    }
}

pub(crate) fn unregister_uninstall_entry(bundle_id: &str) -> Result<(), String> {
    let subkey = uninstall_key_subpath(bundle_id);
    let subkey_wide = to_wide_null(&subkey);
    // SAFETY: `subkey_wide` is null-terminated UTF-16.
    unsafe {
        let status = RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(subkey_wide.as_ptr()));
        if status.is_err() {
            return Err(format!(
                "Failed to delete uninstall registry key: {:?}",
                status
            ));
        }
    }
    Ok(())
}

unsafe fn set_reg_sz(hkey: HKEY, name: &str, value: &str) -> Result<(), String> {
    let name_wide = to_wide_null(name);
    let value_wide = to_wide_null(value);
    // SAFETY: `value_wide` is a live UTF-16 slice whose byte representation is valid.
    let bytes = unsafe {
        std::slice::from_raw_parts(
            value_wide.as_ptr() as *const u8,
            value_wide.len() * std::mem::size_of::<u16>(),
        )
    };
    // SAFETY: caller holds an open writable registry key handle.
    let status = unsafe {
        RegSetValueExW(
            hkey,
            PCWSTR(name_wide.as_ptr()),
            Some(0),
            REG_SZ,
            Some(bytes),
        )
    };
    if status.is_err() {
        return Err(format!(
            "Failed to write registry value {name}: {:?}",
            status
        ));
    }
    Ok(())
}

unsafe fn set_reg_dword(hkey: HKEY, name: &str, value: u32) -> Result<(), String> {
    let name_wide = to_wide_null(name);
    let bytes = value.to_le_bytes();
    // SAFETY: caller holds an open writable registry key handle.
    let status = unsafe {
        RegSetValueExW(
            hkey,
            PCWSTR(name_wide.as_ptr()),
            Some(0),
            REG_DWORD,
            Some(&bytes),
        )
    };
    if status.is_err() {
        return Err(format!(
            "Failed to write registry value {name}: {:?}",
            status
        ));
    }
    Ok(())
}

/// Launches the installed desktop application detached from the installer.
pub(crate) fn launch_installed_app(executable: &Path, working_dir: &Path) -> Result<(), String> {
    Command::new(executable)
        .current_dir(working_dir)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Failed to launch {}: {e}", executable.display()))
}

/// Schedules a hidden background cleanup that removes `uninstaller_exe` and the
/// now-empty `install_dir` shortly after the uninstaller process exits.
pub(crate) fn schedule_self_delete(uninstaller_exe: &Path, install_dir: &Path) {
    let exe_str = uninstaller_exe.to_string_lossy().replace('"', "");
    let dir_str = install_dir.to_string_lossy().replace('"', "");
    let raw_args = format!(
        "/C ping 127.0.0.1 -n 3 > nul & del /f /q \"{exe_str}\" > nul 2>&1 & rmdir \"{dir_str}\" > nul 2>&1"
    );
    let _ = Command::new("cmd.exe")
        .current_dir(std::env::temp_dir())
        .raw_arg(raw_args)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
}
