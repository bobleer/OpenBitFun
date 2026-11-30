#![cfg(windows)]

use crate::engine::{perform_install, InstallOptions, InstallOutcome, InstallProgress};
use crate::payload::EmbeddedPayload;
use crate::win32_ops::launch_installed_app;
use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::thread;
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    CreateFontW, CreateSolidBrush, DeleteObject, GetStockObject, SetBkColor, SetBkMode,
    SetTextColor, CLEARTYPE_QUALITY, CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET, DEFAULT_PITCH,
    FF_DONTCARE, FW_BOLD, FW_NORMAL, HBRUSH, HDC, HFONT, HGDIOBJ, OUT_DEFAULT_PRECIS, TRANSPARENT,
    WHITE_BRUSH,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Controls::{
    InitCommonControlsEx, ICC_PROGRESS_CLASS, ICC_STANDARD_CLASSES, INITCOMMONCONTROLSEX,
    PBM_SETPOS, PBM_SETRANGE32,
};
use windows::Win32::UI::HiDpi::{
    GetDpiForWindow, SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::Input::KeyboardAndMouse::EnableWindow;
use windows::Win32::UI::Shell::{
    FileOpenDialog, IFileOpenDialog, FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, SIGDN_FILESYSPATH,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW,
    GetSystemMetrics, GetWindowTextLengthW, GetWindowTextW, LoadCursorW, LoadIconW, MessageBoxW,
    PostMessageW, PostQuitMessage, RegisterClassExW, SendMessageW, SetWindowTextW, ShowWindow,
    TranslateMessage, BM_GETCHECK, BM_SETCHECK, BS_AUTOCHECKBOX, BS_DEFPUSHBUTTON, BS_PUSHBUTTON,
    CS_HREDRAW, CS_VREDRAW, CW_USEDEFAULT, ES_AUTOHSCROLL, HICON, IDC_ARROW, IDNO, IDYES,
    MB_ICONERROR, MB_ICONINFORMATION, MB_ICONQUESTION, MB_OK, MB_YESNO, MSG, SM_CXSCREEN,
    SM_CYSCREEN, SW_SHOW, WINDOW_EX_STYLE, WINDOW_STYLE, WM_APP, WM_CLOSE, WM_COMMAND,
    WM_CTLCOLORSTATIC, WM_DESTROY, WM_SETFONT, WNDCLASSEXW, WS_BORDER, WS_CAPTION, WS_CHILD,
    WS_MINIMIZEBOX, WS_SYSMENU, WS_TABSTOP, WS_VISIBLE,
};

const SS_LEFT_STYLE: WINDOW_STYLE = WINDOW_STYLE(0x0000_0000);

const ID_PATH_EDIT: isize = 101;
const ID_BROWSE_BTN: isize = 102;
const ID_DESKTOP_CHK: isize = 103;
const ID_LAUNCH_CHK: isize = 104;
const ID_PROGRESS_BAR: isize = 105;
const ID_STATUS_LBL: isize = 106;
const ID_INSTALL_BTN: isize = 107;
const ID_CANCEL_BTN: isize = 108;

const WM_APP_PROGRESS: u32 = WM_APP + 1;
const WM_APP_DONE: u32 = WM_APP + 2;

const BST_CHECKED_VAL: usize = 1;

enum WorkerEvent {
    Progress(InstallProgress),
    Done(Result<InstallOutcome, String>),
}

struct InstallerUiState {
    installer_exe: PathBuf,
    embedded: EmbeddedPayload,
    path_edit: HWND,
    browse_btn: HWND,
    desktop_chk: HWND,
    launch_chk: HWND,
    progress_bar: HWND,
    status_lbl: HWND,
    install_btn: HWND,
    cancel_btn: HWND,
    title_font: HFONT,
    body_font: HFONT,
    bg_brush: HBRUSH,
    installing: bool,
    installed: bool,
    launch_after_finish: bool,
    installed_outcome: Option<InstallOutcome>,
    rx: Option<mpsc::Receiver<WorkerEvent>>,
}

thread_local! {
    static UI_STATE: RefCell<Option<InstallerUiState>> = const { RefCell::new(None) };
}

fn to_wide_null(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(Some(0)).collect()
}

pub(crate) fn show_info_box(title: &str, message: &str) {
    let title_w = to_wide_null(title);
    let msg_w = to_wide_null(message);
    // SAFETY: Null-terminated UTF-16 strings passed to MessageBoxW.
    unsafe {
        MessageBoxW(
            None,
            PCWSTR(msg_w.as_ptr()),
            PCWSTR(title_w.as_ptr()),
            MB_OK | MB_ICONINFORMATION,
        );
    }
}

pub(crate) fn show_error_box(title: &str, message: &str) {
    let title_w = to_wide_null(title);
    let msg_w = to_wide_null(message);
    // SAFETY: Null-terminated UTF-16 strings passed to MessageBoxW.
    unsafe {
        MessageBoxW(
            None,
            PCWSTR(msg_w.as_ptr()),
            PCWSTR(title_w.as_ptr()),
            MB_OK | MB_ICONERROR,
        );
    }
}

pub(crate) fn show_confirm_box(title: &str, message: &str) -> bool {
    let title_w = to_wide_null(title);
    let msg_w = to_wide_null(message);
    // SAFETY: Null-terminated UTF-16 strings passed to MessageBoxW.
    unsafe {
        MessageBoxW(
            None,
            PCWSTR(msg_w.as_ptr()),
            PCWSTR(title_w.as_ptr()),
            MB_YESNO | MB_ICONQUESTION,
        ) == IDYES
    }
}

fn enable_dpi_awareness() {
    // SAFETY: Best-effort DPI awareness setup before creating windows.
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
}

fn init_common_controls() {
    let icc = INITCOMMONCONTROLSEX {
        dwSize: std::mem::size_of::<INITCOMMONCONTROLSEX>() as u32,
        dwICC: ICC_PROGRESS_CLASS | ICC_STANDARD_CLASSES,
    };
    // SAFETY: Valid INITCOMMONCONTROLSEX struct.
    unsafe {
        let _ = InitCommonControlsEx(&icc);
    }
}

fn scale(value: i32, dpi: u32) -> i32 {
    (value * dpi as i32 + 48) / 96
}

fn create_ui_font(height: i32, bold: bool) -> HFONT {
    let face = to_wide_null("Segoe UI");
    // SAFETY: Valid font parameters and null-terminated face name.
    unsafe {
        CreateFontW(
            height,
            0,
            0,
            0,
            if bold {
                FW_BOLD.0 as i32
            } else {
                FW_NORMAL.0 as i32
            },
            0,
            0,
            0,
            DEFAULT_CHARSET,
            OUT_DEFAULT_PRECIS,
            CLIP_DEFAULT_PRECIS,
            CLEARTYPE_QUALITY,
            (DEFAULT_PITCH.0 | FF_DONTCARE.0) as u32,
            PCWSTR(face.as_ptr()),
        )
    }
}

fn set_control_font(hwnd: HWND, font: HFONT) {
    // SAFETY: Sending WM_SETFONT with a valid GDI font handle to a live control.
    unsafe {
        SendMessageW(
            hwnd,
            WM_SETFONT,
            Some(WPARAM(font.0 as usize)),
            Some(LPARAM(1)),
        );
    }
}

fn get_window_text(hwnd: HWND) -> String {
    // SAFETY: Queries window text length and copies UTF-16 into an owned buffer.
    unsafe {
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return String::new();
        }
        let mut buf = vec![0u16; (len + 1) as usize];
        let copied = GetWindowTextW(hwnd, &mut buf);
        String::from_utf16_lossy(&buf[..copied as usize])
    }
}

fn set_window_text(hwnd: HWND, text: &str) {
    let wide = to_wide_null(text);
    // SAFETY: Null-terminated UTF-16 string passed to SetWindowTextW.
    unsafe {
        let _ = SetWindowTextW(hwnd, PCWSTR(wide.as_ptr()));
    }
}

fn is_checked(hwnd: HWND) -> bool {
    // SAFETY: Standard BM_GETCHECK message to checkbox control.
    unsafe { SendMessageW(hwnd, BM_GETCHECK, None, None).0 as usize == BST_CHECKED_VAL }
}

fn pick_folder(owner: HWND, current_dir: &str) -> Option<PathBuf> {
    // SAFETY: COM apartment-threaded folder picker dialog using IFileOpenDialog.
    unsafe {
        let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let should_uninit = hr.is_ok();
        let chosen = (|| -> windows::core::Result<PathBuf> {
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
            let options = dialog.GetOptions()?;
            dialog.SetOptions(options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM)?;
            let title = to_wide_null("Choose Installation Folder");
            dialog.SetTitle(PCWSTR(title.as_ptr()))?;
            let _ = current_dir;
            dialog.Show(Some(owner))?;
            let item = dialog.GetResult()?;
            let display_name: PWSTR = item.GetDisplayName(SIGDN_FILESYSPATH)?;
            let path = display_name.to_string().unwrap_or_default();
            CoTaskMemFree(Some(display_name.as_ptr() as *const _));
            Ok(PathBuf::from(path))
        })()
        .ok();
        if should_uninit {
            CoUninitialize();
        }
        chosen
    }
}

pub(crate) fn run_installer_gui(
    installer_exe: PathBuf,
    embedded: EmbeddedPayload,
    initial_dir: PathBuf,
    default_launch: bool,
) -> Result<(), String> {
    enable_dpi_awareness();
    init_common_controls();

    // SAFETY: Win32 window class registration, window creation, and message loop
    // run exclusively on the UI thread.
    unsafe {
        let module =
            GetModuleHandleW(None).map_err(|e| format!("Failed to get module handle: {e}"))?;
        let hinstance = HINSTANCE(module.0);
        let class_name = to_wide_null("OpenBitFunInstallerWindow");

        let app_icon = LoadIconW(Some(hinstance), PCWSTR(1 as *const u16))
            .unwrap_or_else(|_| HICON::default());
        let cursor = LoadCursorW(None, IDC_ARROW).unwrap_or_default();
        let bg_brush = CreateSolidBrush(COLORREF(0x00FF_FFFF));

        let wc = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(window_proc),
            hInstance: hinstance,
            hIcon: app_icon,
            hCursor: cursor,
            hbrBackground: if bg_brush.is_invalid() {
                HBRUSH(GetStockObject(WHITE_BRUSH).0)
            } else {
                bg_brush
            },
            lpszClassName: PCWSTR(class_name.as_ptr()),
            hIconSm: app_icon,
            ..Default::default()
        };
        if RegisterClassExW(&wc) == 0 {
            return Err("Failed to register installer window class.".to_string());
        }

        let window_title = format!(
            "{} Setup ({})",
            embedded.metadata.display_name, embedded.metadata.version
        );
        let title_w = to_wide_null(&window_title);

        let initial_width = 520;
        let initial_height = 310;
        let screen_w = GetSystemMetrics(SM_CXSCREEN);
        let screen_h = GetSystemMetrics(SM_CYSCREEN);
        let pos_x = ((screen_w - initial_width) / 2).max(CW_USEDEFAULT);
        let pos_y = ((screen_h - initial_height) / 2).max(CW_USEDEFAULT);

        let hwnd = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            PCWSTR(class_name.as_ptr()),
            PCWSTR(title_w.as_ptr()),
            WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_VISIBLE,
            pos_x,
            pos_y,
            initial_width,
            initial_height,
            None,
            None,
            Some(hinstance),
            None,
        )
        .map_err(|e| format!("Failed to create installer window: {e}"))?;

        let dpi = {
            let raw = GetDpiForWindow(hwnd);
            if raw == 0 {
                96
            } else {
                raw
            }
        };
        let s = |v: i32| scale(v, dpi);

        // Resize window for actual monitor DPI and re-center.
        let win_w = s(520);
        let win_h = s(320);
        let new_x = ((screen_w - win_w) / 2).max(0);
        let new_y = ((screen_h - win_h) / 2).max(0);
        let _ = windows::Win32::UI::WindowsAndMessaging::MoveWindow(
            hwnd, new_x, new_y, win_w, win_h, true,
        );

        let title_font = create_ui_font(-s(20), true);
        let body_font = create_ui_font(-s(14), false);

        let static_cls = to_wide_null("STATIC");
        let edit_cls = to_wide_null("EDIT");
        let button_cls = to_wide_null("BUTTON");
        let progress_cls = to_wide_null("msctls_progress32");

        let header_text = to_wide_null(&format!("Install {}", embedded.metadata.display_name));
        let header_lbl = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            PCWSTR(static_cls.as_ptr()),
            PCWSTR(header_text.as_ptr()),
            WS_CHILD | WS_VISIBLE | WINDOW_STYLE(SS_LEFT_STYLE.0),
            s(24),
            s(18),
            s(460),
            s(30),
            Some(hwnd),
            None,
            Some(hinstance),
            None,
        )
        .map_err(|e| format!("Failed to create header label: {e}"))?;
        set_control_font(header_lbl, title_font);

        let sub_text = to_wide_null(&format!(
            "Version {}  -  {}",
            embedded.metadata.version, embedded.metadata.publisher
        ));
        let sub_lbl = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            PCWSTR(static_cls.as_ptr()),
            PCWSTR(sub_text.as_ptr()),
            WS_CHILD | WS_VISIBLE | WINDOW_STYLE(SS_LEFT_STYLE.0),
            s(24),
            s(50),
            s(460),
            s(22),
            Some(hwnd),
            None,
            Some(hinstance),
            None,
        )
        .map_err(|e| format!("Failed to create subtitle label: {e}"))?;
        set_control_font(sub_lbl, body_font);

        let dir_lbl_text = to_wide_null("Installation folder:");
        let dir_lbl = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            PCWSTR(static_cls.as_ptr()),
            PCWSTR(dir_lbl_text.as_ptr()),
            WS_CHILD | WS_VISIBLE | WINDOW_STYLE(SS_LEFT_STYLE.0),
            s(24),
            s(84),
            s(460),
            s(20),
            Some(hwnd),
            None,
            Some(hinstance),
            None,
        )
        .map_err(|e| format!("Failed to create folder label: {e}"))?;
        set_control_font(dir_lbl, body_font);

        let initial_dir_w = to_wide_null(&initial_dir.to_string_lossy());
        let path_edit = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            PCWSTR(edit_cls.as_ptr()),
            PCWSTR(initial_dir_w.as_ptr()),
            WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | WINDOW_STYLE(ES_AUTOHSCROLL as u32),
            s(24),
            s(108),
            s(364),
            s(28),
            Some(hwnd),
            Some(windows::Win32::UI::WindowsAndMessaging::HMENU(
                ID_PATH_EDIT as *mut _,
            )),
            Some(hinstance),
            None,
        )
        .map_err(|e| format!("Failed to create path input: {e}"))?;
        set_control_font(path_edit, body_font);

        let browse_text = to_wide_null("Browse...");
        let browse_btn = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            PCWSTR(button_cls.as_ptr()),
            PCWSTR(browse_text.as_ptr()),
            WS_CHILD | WS_VISIBLE | WS_TABSTOP | WINDOW_STYLE(BS_PUSHBUTTON as u32),
            s(396),
            s(108),
            s(88),
            s(28),
            Some(hwnd),
            Some(windows::Win32::UI::WindowsAndMessaging::HMENU(
                ID_BROWSE_BTN as *mut _,
            )),
            Some(hinstance),
            None,
        )
        .map_err(|e| format!("Failed to create browse button: {e}"))?;
        set_control_font(browse_btn, body_font);

        let desktop_text = to_wide_null("Create Desktop shortcut");
        let desktop_chk = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            PCWSTR(button_cls.as_ptr()),
            PCWSTR(desktop_text.as_ptr()),
            WS_CHILD | WS_VISIBLE | WS_TABSTOP | WINDOW_STYLE(BS_AUTOCHECKBOX as u32),
            s(24),
            s(146),
            s(220),
            s(22),
            Some(hwnd),
            Some(windows::Win32::UI::WindowsAndMessaging::HMENU(
                ID_DESKTOP_CHK as *mut _,
            )),
            Some(hinstance),
            None,
        )
        .map_err(|e| format!("Failed to create desktop checkbox: {e}"))?;
        set_control_font(desktop_chk, body_font);
        SendMessageW(
            desktop_chk,
            BM_SETCHECK,
            Some(WPARAM(BST_CHECKED_VAL)),
            None,
        );

        let launch_text = to_wide_null(&format!(
            "Launch {} after install",
            embedded.metadata.display_name
        ));
        let launch_chk = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            PCWSTR(button_cls.as_ptr()),
            PCWSTR(launch_text.as_ptr()),
            WS_CHILD | WS_VISIBLE | WS_TABSTOP | WINDOW_STYLE(BS_AUTOCHECKBOX as u32),
            s(250),
            s(146),
            s(236),
            s(22),
            Some(hwnd),
            Some(windows::Win32::UI::WindowsAndMessaging::HMENU(
                ID_LAUNCH_CHK as *mut _,
            )),
            Some(hinstance),
            None,
        )
        .map_err(|e| format!("Failed to create launch checkbox: {e}"))?;
        set_control_font(launch_chk, body_font);
        if default_launch {
            SendMessageW(launch_chk, BM_SETCHECK, Some(WPARAM(BST_CHECKED_VAL)), None);
        }

        let progress_bar = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            PCWSTR(progress_cls.as_ptr()),
            PCWSTR::null(),
            WS_CHILD | WS_VISIBLE,
            s(24),
            s(182),
            s(460),
            s(18),
            Some(hwnd),
            Some(windows::Win32::UI::WindowsAndMessaging::HMENU(
                ID_PROGRESS_BAR as *mut _,
            )),
            Some(hinstance),
            None,
        )
        .map_err(|e| format!("Failed to create progress bar: {e}"))?;
        SendMessageW(
            progress_bar,
            PBM_SETRANGE32,
            Some(WPARAM(0)),
            Some(LPARAM(100)),
        );
        SendMessageW(progress_bar, PBM_SETPOS, Some(WPARAM(0)), None);

        let ready_text =
            to_wide_null("Ready to install (per-user, no administrator rights required).");
        let status_lbl = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            PCWSTR(static_cls.as_ptr()),
            PCWSTR(ready_text.as_ptr()),
            WS_CHILD | WS_VISIBLE | WINDOW_STYLE(SS_LEFT_STYLE.0),
            s(24),
            s(208),
            s(460),
            s(20),
            Some(hwnd),
            Some(windows::Win32::UI::WindowsAndMessaging::HMENU(
                ID_STATUS_LBL as *mut _,
            )),
            Some(hinstance),
            None,
        )
        .map_err(|e| format!("Failed to create status label: {e}"))?;
        set_control_font(status_lbl, body_font);

        let install_text = to_wide_null("Install");
        let install_btn = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            PCWSTR(button_cls.as_ptr()),
            PCWSTR(install_text.as_ptr()),
            WS_CHILD | WS_VISIBLE | WS_TABSTOP | WINDOW_STYLE(BS_DEFPUSHBUTTON as u32),
            s(292),
            s(240),
            s(92),
            s(30),
            Some(hwnd),
            Some(windows::Win32::UI::WindowsAndMessaging::HMENU(
                ID_INSTALL_BTN as *mut _,
            )),
            Some(hinstance),
            None,
        )
        .map_err(|e| format!("Failed to create install button: {e}"))?;
        set_control_font(install_btn, body_font);

        let cancel_text = to_wide_null("Cancel");
        let cancel_btn = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            PCWSTR(button_cls.as_ptr()),
            PCWSTR(cancel_text.as_ptr()),
            WS_CHILD | WS_VISIBLE | WS_TABSTOP | WINDOW_STYLE(BS_PUSHBUTTON as u32),
            s(392),
            s(240),
            s(92),
            s(30),
            Some(hwnd),
            Some(windows::Win32::UI::WindowsAndMessaging::HMENU(
                ID_CANCEL_BTN as *mut _,
            )),
            Some(hinstance),
            None,
        )
        .map_err(|e| format!("Failed to create cancel button: {e}"))?;
        set_control_font(cancel_btn, body_font);

        UI_STATE.with(|slot| {
            *slot.borrow_mut() = Some(InstallerUiState {
                installer_exe,
                embedded,
                path_edit,
                browse_btn,
                desktop_chk,
                launch_chk,
                progress_bar,
                status_lbl,
                install_btn,
                cancel_btn,
                title_font,
                body_font,
                bg_brush,
                installing: false,
                installed: false,
                launch_after_finish: default_launch,
                installed_outcome: None,
                rx: None,
            });
        });

        let _ = ShowWindow(hwnd, SW_SHOW);

        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }

        // Launch the app after the installer window closes if requested.
        let launch_target = UI_STATE.with(|slot| {
            let mut guard = slot.borrow_mut();
            let state = guard.take()?;
            let _ = DeleteObject(HGDIOBJ(state.title_font.0));
            let _ = DeleteObject(HGDIOBJ(state.body_font.0));
            if !state.bg_brush.is_invalid() {
                let _ = DeleteObject(HGDIOBJ(state.bg_brush.0));
            }
            if state.installed && state.launch_after_finish {
                state.installed_outcome
            } else {
                None
            }
        });

        if let Some(outcome) = launch_target {
            if let Err(err) = launch_installed_app(&outcome.executable_path, &outcome.install_dir) {
                show_error_box("Launch Failed", &err);
            }
        }
    }

    Ok(())
}

fn start_install(hwnd: HWND) {
    let maybe_job = UI_STATE.with(|slot| {
        let mut guard = slot.borrow_mut();
        let state = guard.as_mut()?;
        if state.installing {
            return None;
        }
        if state.installed {
            state.launch_after_finish = is_checked(state.launch_chk);
            return Some(Err("FINISH".to_string()));
        }

        let dir_text = get_window_text(state.path_edit).trim().to_string();
        let install_dir = PathBuf::from(&dir_text);
        let create_desktop_shortcut = is_checked(state.desktop_chk);
        state.launch_after_finish = is_checked(state.launch_chk);

        state.installing = true;
        // SAFETY: Disabling controls on the owning UI thread while extraction runs.
        unsafe {
            let _ = EnableWindow(state.path_edit, false);
            let _ = EnableWindow(state.browse_btn, false);
            let _ = EnableWindow(state.desktop_chk, false);
            let _ = EnableWindow(state.install_btn, false);
            let _ = EnableWindow(state.cancel_btn, false);
        }
        set_window_text(state.status_lbl, "Preparing installation...");

        let (tx, rx) = mpsc::channel();
        state.rx = Some(rx);
        Some(Ok((
            state.installer_exe.clone(),
            state.embedded.clone(),
            InstallOptions {
                install_dir,
                create_desktop_shortcut,
                create_start_menu_shortcut: true,
                register_uninstall: true,
            },
            tx,
        )))
    });

    match maybe_job {
        Some(Err(code)) if code == "FINISH" => {
            // SAFETY: Closing our own top-level window on the UI thread.
            unsafe {
                let _ = DestroyWindow(hwnd);
            }
        }
        Some(Ok((installer_exe, embedded, options, tx))) => {
            let hwnd_raw = hwnd.0 as isize;
            thread::spawn(move || {
                let target_hwnd = HWND(hwnd_raw as *mut _);
                let result = perform_install(&installer_exe, &embedded, &options, |progress| {
                    let _ = tx.send(WorkerEvent::Progress(progress));
                    // SAFETY: PostMessageW is thread-safe and wakes the UI message loop.
                    unsafe {
                        let _ =
                            PostMessageW(Some(target_hwnd), WM_APP_PROGRESS, WPARAM(0), LPARAM(0));
                    }
                });
                let _ = tx.send(WorkerEvent::Done(result));
                // SAFETY: PostMessageW is thread-safe.
                unsafe {
                    let _ = PostMessageW(Some(target_hwnd), WM_APP_DONE, WPARAM(0), LPARAM(0));
                }
            });
        }
        _ => {}
    }
}

fn drain_worker_events(hwnd: HWND) {
    let mut latest_progress: Option<InstallProgress> = None;
    let mut finished: Option<Result<InstallOutcome, String>> = None;

    UI_STATE.with(|slot| {
        let mut guard = slot.borrow_mut();
        let Some(state) = guard.as_mut() else {
            return;
        };
        if let Some(rx) = state.rx.as_ref() {
            while let Ok(event) = rx.try_recv() {
                match event {
                    WorkerEvent::Progress(p) => latest_progress = Some(p),
                    WorkerEvent::Done(res) => finished = Some(res),
                }
            }
        }
        if let Some(progress) = latest_progress {
            let pct = if progress.total == 0 {
                0
            } else {
                ((progress.current * 100) / progress.total).min(100)
            };
            // SAFETY: Updating child controls on the UI thread.
            unsafe {
                SendMessageW(state.progress_bar, PBM_SETPOS, Some(WPARAM(pct)), None);
            }
            set_window_text(state.status_lbl, &progress.message);
        }
        if let Some(result) = finished {
            state.installing = false;
            state.rx = None;
            match result {
                Ok(outcome) => {
                    state.installed = true;
                    state.installed_outcome = Some(outcome);
                    // SAFETY: Updating child controls on the UI thread.
                    unsafe {
                        SendMessageW(state.progress_bar, PBM_SETPOS, Some(WPARAM(100)), None);
                        let _ = EnableWindow(state.install_btn, true);
                        let _ = EnableWindow(state.cancel_btn, false);
                    }
                    set_window_text(state.install_btn, "Finish");
                    set_window_text(
                        state.status_lbl,
                        &format!(
                            "{} was installed successfully.",
                            state.embedded.metadata.display_name
                        ),
                    );
                }
                Err(err) => {
                    // SAFETY: Re-enabling controls after an install failure so the user can retry.
                    unsafe {
                        SendMessageW(state.progress_bar, PBM_SETPOS, Some(WPARAM(0)), None);
                        let _ = EnableWindow(state.path_edit, true);
                        let _ = EnableWindow(state.browse_btn, true);
                        let _ = EnableWindow(state.desktop_chk, true);
                        let _ = EnableWindow(state.install_btn, true);
                        let _ = EnableWindow(state.cancel_btn, true);
                    }
                    set_window_text(state.status_lbl, "Installation failed.");
                    let title = format!("{} Setup", state.embedded.metadata.display_name);
                    let _ = hwnd;
                    show_error_box(&title, &err);
                }
            }
        }
    });
}

fn handle_browse(hwnd: HWND) {
    let (current, install_dir_name, path_edit) = UI_STATE.with(|slot| {
        let guard = slot.borrow();
        let Some(state) = guard.as_ref() else {
            return (String::new(), String::new(), HWND::default());
        };
        (
            get_window_text(state.path_edit),
            state.embedded.metadata.install_dir_name.clone(),
            state.path_edit,
        )
    });
    if let Some(selected) = pick_folder(hwnd, &current) {
        let final_path = append_app_dir_if_needed(&selected, &install_dir_name);
        set_window_text(path_edit, &final_path.to_string_lossy());
    }
}

fn append_app_dir_if_needed(selected: &Path, app_dir_name: &str) -> PathBuf {
    if app_dir_name.is_empty() {
        return selected.to_path_buf();
    }
    let already_named = selected
        .file_name()
        .is_some_and(|name| name.to_string_lossy().eq_ignore_ascii_case(app_dir_name));
    if already_named {
        selected.to_path_buf()
    } else {
        selected.join(app_dir_name)
    }
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_COMMAND => {
            let control_id = (wparam.0 & 0xFFFF) as isize;
            match control_id {
                ID_BROWSE_BTN => {
                    handle_browse(hwnd);
                    LRESULT(0)
                }
                ID_INSTALL_BTN => {
                    start_install(hwnd);
                    LRESULT(0)
                }
                ID_CANCEL_BTN => {
                    let _ = unsafe { PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0)) };
                    LRESULT(0)
                }
                _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
            }
        }
        WM_APP_PROGRESS | WM_APP_DONE => {
            drain_worker_events(hwnd);
            LRESULT(0)
        }
        WM_CTLCOLORSTATIC => {
            let hdc = HDC(wparam.0 as *mut _);
            unsafe {
                SetBkMode(hdc, TRANSPARENT);
                SetTextColor(hdc, COLORREF(0x001E_1E1E));
                SetBkColor(hdc, COLORREF(0x00FF_FFFF));
            }
            let brush = UI_STATE.with(|slot| {
                slot.borrow()
                    .as_ref()
                    .map(|s| s.bg_brush)
                    .unwrap_or_default()
            });
            if !brush.is_invalid() {
                LRESULT(brush.0 as isize)
            } else {
                LRESULT(unsafe { GetStockObject(WHITE_BRUSH).0 as isize })
            }
        }
        WM_CLOSE => {
            let installing =
                UI_STATE.with(|slot| slot.borrow().as_ref().is_some_and(|state| state.installing));
            if installing {
                return LRESULT(0);
            }
            let _ = unsafe { DestroyWindow(hwnd) };
            LRESULT(0)
        }
        WM_DESTROY => {
            unsafe { PostQuitMessage(0) };
            LRESULT(0)
        }
        _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
}

#[allow(dead_code)]
fn _keep_rect_and_idno_imported() {
    let _ = (RECT::default(), IDNO);
}
