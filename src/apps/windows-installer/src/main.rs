#![cfg_attr(all(windows, not(test)), windows_subsystem = "windows")]

mod engine;
mod payload;
#[cfg(windows)]
mod ui;
#[cfg(windows)]
mod win32_ops;

use engine::{
    default_install_dir, perform_install, perform_uninstall, read_install_manifest, InstallOptions,
};
use payload::read_embedded_payload_from_path;
use std::path::PathBuf;

#[derive(Debug, Default, PartialEq, Eq)]
struct CliOptions {
    silent: bool,
    uninstall: bool,
    no_launch: bool,
    no_desktop_shortcut: bool,
    no_start_menu_shortcut: bool,
    no_registry: bool,
    install_dir: Option<PathBuf>,
}

fn parse_cli_args<I, S>(args: I) -> CliOptions
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut out = CliOptions::default();
    let mut iter = args.into_iter();
    while let Some(raw) = iter.next() {
        let arg = raw.as_ref();
        let lower = arg.to_ascii_lowercase();
        match lower.as_str() {
            "/s" | "-s" | "--silent" | "/silent" => out.silent = true,
            "--uninstall" | "/uninstall" => out.uninstall = true,
            "--no-launch" => out.no_launch = true,
            "--no-desktop-shortcut" => out.no_desktop_shortcut = true,
            "--no-start-menu-shortcut" => out.no_start_menu_shortcut = true,
            "--no-registry" => out.no_registry = true,
            "--dir" | "-d" => {
                if let Some(next) = iter.next() {
                    let trimmed = next.as_ref().trim().trim_matches('"');
                    if !trimmed.is_empty() {
                        out.install_dir = Some(PathBuf::from(trimmed));
                    }
                }
            }
            _ if lower.starts_with("/d=") => {
                let value = arg[3..].trim().trim_matches('"');
                if !value.is_empty() {
                    out.install_dir = Some(PathBuf::from(value));
                }
            }
            _ if lower.starts_with("--dir=") => {
                let value = arg[6..].trim().trim_matches('"');
                if !value.is_empty() {
                    out.install_dir = Some(PathBuf::from(value));
                }
            }
            _ => {}
        }
    }
    out
}

fn main() {
    let cli = parse_cli_args(std::env::args().skip(1));
    let exit_code = match run(cli) {
        Ok(()) => 0,
        Err(err) => {
            #[cfg(windows)]
            {
                if !std::env::args().any(|a| {
                    matches!(
                        a.to_ascii_lowercase().as_str(),
                        "/s" | "-s" | "--silent" | "/silent"
                    )
                }) {
                    ui::show_error_box("OpenBitFun Installer", &err);
                } else {
                    eprintln!("{err}");
                }
            }
            #[cfg(not(windows))]
            eprintln!("{err}");
            1
        }
    };
    if exit_code != 0 {
        std::process::exit(exit_code);
    }
}

fn run(cli: CliOptions) -> Result<(), String> {
    let current_exe = std::env::current_exe()
        .map_err(|e| format!("Failed to locate installer executable: {e}"))?;

    if cli.uninstall {
        return run_uninstall(&current_exe, &cli);
    }

    let embedded = read_embedded_payload_from_path(&current_exe)?;
    let install_dir = cli
        .install_dir
        .clone()
        .unwrap_or_else(|| default_install_dir(&embedded.metadata));

    if cli.silent {
        let outcome = perform_install(
            &current_exe,
            &embedded,
            &InstallOptions {
                install_dir,
                create_desktop_shortcut: !cli.no_desktop_shortcut,
                create_start_menu_shortcut: !cli.no_start_menu_shortcut,
                register_uninstall: !cli.no_registry,
            },
            |_| {},
        )?;
        #[cfg(windows)]
        if !cli.no_launch {
            let _ = win32_ops::launch_installed_app(&outcome.executable_path, &outcome.install_dir);
        }
        #[cfg(not(windows))]
        let _ = outcome;
        return Ok(());
    }

    #[cfg(windows)]
    {
        ui::run_installer_gui(current_exe, embedded, install_dir, !cli.no_launch)
    }
    #[cfg(not(windows))]
    {
        Err("Interactive Windows installer UI is only supported on Windows; use --silent for headless testing.".to_string())
    }
}

fn run_uninstall(current_exe: &std::path::Path, cli: &CliOptions) -> Result<(), String> {
    let install_dir = cli
        .install_dir
        .clone()
        .or_else(|| current_exe.parent().map(|p| p.to_path_buf()))
        .ok_or_else(|| "Unable to determine installation directory.".to_string())?;

    let manifest = read_install_manifest(&install_dir)?;

    #[cfg(windows)]
    if !cli.silent {
        let confirmed = ui::show_confirm_box(
            &format!("Uninstall {}", manifest.display_name),
            &format!(
                "Are you sure you want to uninstall {} ({}) from:\n{}\n\nYour user settings and sessions will be preserved.",
                manifest.display_name,
                manifest.version,
                install_dir.display()
            ),
        );
        if !confirmed {
            return Ok(());
        }
    }

    perform_uninstall(&install_dir, Some(current_exe), !cli.no_registry)?;

    #[cfg(windows)]
    {
        let uninstaller_path = install_dir.join(engine::UNINSTALLER_EXE_NAME);
        if uninstaller_path.exists() {
            win32_ops::schedule_self_delete(&uninstaller_path, &install_dir);
        }
        if !cli.silent {
            ui::show_info_box(
                &format!("Uninstall {}", manifest.display_name),
                &format!("{} has been uninstalled.", manifest.display_name),
            );
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_cli_flags_case_insensitively() {
        let parsed = parse_cli_args([
            "/S",
            "/D=C:\\Apps\\OpenBitFun",
            "--no-launch",
            "--no-desktop-shortcut",
            "--no-registry",
        ]);
        assert!(parsed.silent);
        assert!(!parsed.uninstall);
        assert!(parsed.no_launch);
        assert!(parsed.no_desktop_shortcut);
        assert!(parsed.no_registry);
        assert_eq!(
            parsed.install_dir,
            Some(PathBuf::from(r"C:\Apps\OpenBitFun"))
        );
    }

    #[test]
    fn parses_uninstall_and_dir_flags() {
        let parsed = parse_cli_args(["--uninstall", "--dir", "D:\\TestDir", "--silent"]);
        assert!(parsed.uninstall);
        assert!(parsed.silent);
        assert_eq!(parsed.install_dir, Some(PathBuf::from(r"D:\TestDir")));
    }
}
