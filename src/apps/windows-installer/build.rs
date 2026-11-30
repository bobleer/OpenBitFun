use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

fn main() {
    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os != "windows" {
        return;
    }

    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap_or_default());
    let default_icon = manifest_dir.join("../desktop/icons/openbitfun-app-icon.ico");
    let icon_path = env::var("OPENBITFUN_INSTALLER_ICON")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or(default_icon);

    println!("cargo:rerun-if-env-changed=OPENBITFUN_INSTALLER_ICON");
    println!("cargo:rerun-if-changed=app.manifest");
    if icon_path.exists() {
        println!("cargo:rerun-if-changed={}", icon_path.display());
    }

    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR not set"));
    let manifest_path = manifest_dir.join("app.manifest");
    let rc_path = out_dir.join("installer.rc");
    let res_path = out_dir.join("installer.res");

    let mut rc = String::new();
    if icon_path.exists() {
        rc.push_str(&format!("1 ICON \"{}\"\n", escape_rc_path(&icon_path)));
    }
    if manifest_path.exists() {
        rc.push_str(&format!("1 24 \"{}\"\n", escape_rc_path(&manifest_path)));
    }

    if rc.is_empty() {
        return;
    }

    if fs::write(&rc_path, rc).is_err() {
        return;
    }

    if compile_resource(&rc_path, &res_path) {
        println!("cargo:rustc-link-arg-bins={}", res_path.display());
    }
}

fn escape_rc_path(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "\\\\")
}

fn compile_resource(rc_path: &Path, res_path: &Path) -> bool {
    let target_env = env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    if target_env == "gnu" {
        for tool in ["x86_64-w64-mingw32-windres", "windres"] {
            if run_hidden(
                tool,
                &[
                    rc_path.to_str().unwrap_or(""),
                    "-O",
                    "coff",
                    "-o",
                    res_path.to_str().unwrap_or(""),
                ],
            ) {
                return true;
            }
        }
        return false;
    }

    if let Some(rc_exe) = find_rc_exe() {
        return run_hidden(
            rc_exe.to_str().unwrap_or("rc.exe"),
            &[
                "/nologo",
                "/fo",
                res_path.to_str().unwrap_or(""),
                rc_path.to_str().unwrap_or(""),
            ],
        );
    }
    false
}

fn find_rc_exe() -> Option<PathBuf> {
    if run_hidden("rc.exe", &["/?"]) {
        return Some(PathBuf::from("rc.exe"));
    }
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("aarch64") => "arm64",
        Ok("x86") => "x86",
        _ => "x64",
    };
    let kits_bin = Path::new(r"C:\Program Files (x86)\Windows Kits\10\bin");
    let entries = fs::read_dir(kits_bin).ok()?;
    let mut versions: Vec<PathBuf> = entries
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|path| path.is_dir())
        .collect();
    versions.sort();
    versions.reverse();
    for version_dir in versions {
        let candidate = version_dir.join(arch).join("rc.exe");
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn run_hidden(program: &str, args: &[&str]) -> bool {
    let mut cmd = Command::new(program);
    cmd.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.output()
        .map(|out| out.status.success())
        .unwrap_or(false)
}
