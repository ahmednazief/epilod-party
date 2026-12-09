#![cfg(windows)]

use std::cell::RefCell;
use std::mem::size_of;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Mutex, OnceLock};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Shell::{
    Shell_NotifyIconW, NIF_ICON, NIF_INFO, NIF_MESSAGE, NIF_TIP, NIIF_INFO, NIM_ADD, NIM_DELETE,
    NIM_MODIFY, NIN_BALLOONHIDE, NIN_BALLOONTIMEOUT, NIN_BALLOONUSERCLICK, NOTIFYICONDATAW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, FlashWindowEx, GetForegroundWindow,
    GetMessageW, GetWindowLongPtrW, KillTimer, LoadIconW, PostMessageW, RegisterClassW,
    SetForegroundWindow, SetTimer, SetWindowLongPtrW, SetWindowPos, ShowWindow,
    SystemParametersInfoW, TranslateMessage, FLASHWINFO, FLASHW_TIMERNOFG, FLASHW_TRAY,
    GWL_EXSTYLE, HWND_TOPMOST, IDI_APPLICATION, MSG, SPI_GETWORKAREA, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOSIZE, SW_RESTORE, SW_SHOWNOACTIVATE, WM_APP, WM_DESTROY, WM_LBUTTONUP, WM_TIMER,
    WNDCLASSW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
};

pub const TOAST_WINDOW_LABEL: &str = "epilod-toast";
const TOAST_WIDTH_LOGICAL: f64 = 368.0;
const TOAST_HEIGHT_LOGICAL: f64 = 98.0;
const TOAST_MARGIN_PX: i32 = 16;

const WM_SHOW_TOAST: u32 = WM_APP + 1;
const WM_TRAY_CALLBACK: u32 = WM_APP + 2;
const TRAY_ICON_ID: u32 = 1;
const TIMER_EXPIRE_ID: usize = 1;
const TOAST_EXPIRE_MS: u32 = 12_000;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopToastPayload {
    pub invite_id: String,
    pub title: String,
    pub body: String,
    pub avatar_id: Option<String>,
    pub kind: Option<String>,
    pub seq: u64,
}

static LATEST_TOAST: OnceLock<Mutex<Option<DesktopToastPayload>>> = OnceLock::new();
static TOAST_SEQ: AtomicU64 = AtomicU64::new(1);

fn latest_toast_slot() -> &'static Mutex<Option<DesktopToastPayload>> {
    LATEST_TOAST.get_or_init(|| Mutex::new(None))
}

fn focus_main_and_emit(app: &AppHandle, invite_id: &str) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        if let Ok(hwnd) = win.hwnd() {
            unsafe {
                let _ = ShowWindow(hwnd.0 as HWND, SW_RESTORE);
                let _ = SetForegroundWindow(hwnd.0 as HWND);
            }
        }
    }
    let _ = app.emit("presence://toast-clicked", invite_id.to_string());
}

fn apply_no_activate_and_position(win: &tauri::WebviewWindow) {
    let scale = win.scale_factor().unwrap_or(1.0).max(1.0);
    let phys_w = (TOAST_WIDTH_LOGICAL * scale).round() as i32;
    let phys_h = (TOAST_HEIGHT_LOGICAL * scale).round() as i32;
    let margin = (TOAST_MARGIN_PX as f64 * scale).round() as i32;

    let mut work: RECT = RECT {
        left: 0,
        top: 0,
        right: 1920,
        bottom: 1080,
    };
    unsafe {
        let _ = SystemParametersInfoW(SPI_GETWORKAREA, 0, &mut work as *mut RECT as *mut _, 0);
    }
    let x = (work.right - phys_w - margin).max(work.left);
    let y = (work.bottom - phys_h - margin).max(work.top);
    let _ = win.set_position(PhysicalPosition::new(x, y));

    if let Ok(hwnd) = win.hwnd() {
        unsafe {
            let h = hwnd.0 as HWND;
            let ex = GetWindowLongPtrW(h, GWL_EXSTYLE);
            let next_ex = ex | (WS_EX_NOACTIVATE as isize) | (WS_EX_TOOLWINDOW as isize);
            if next_ex != ex {
                SetWindowLongPtrW(h, GWL_EXSTYLE, next_ex);
            }
            let _ = SetWindowPos(
                h,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
            let _ = ShowWindow(h, SW_SHOWNOACTIVATE);
        }
    } else {
        let _ = win.show();
    }
}

fn show_custom_overlay_toast(app: &AppHandle, payload: DesktopToastPayload) -> bool {
    {
        let mut guard = latest_toast_slot()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        *guard = Some(payload.clone());
    }

    if let Some(win) = app.get_webview_window(TOAST_WINDOW_LABEL) {
        apply_no_activate_and_position(&win);
        let _ = app.emit_to(TOAST_WINDOW_LABEL, "toast://show", payload);
        return true;
    }

    let Ok(win) = WebviewWindowBuilder::new(
        app,
        TOAST_WINDOW_LABEL,
        WebviewUrl::App("index.html?window=toast".into()),
    )
    .title("Epilod Notification")
    .inner_size(TOAST_WIDTH_LOGICAL, TOAST_HEIGHT_LOGICAL)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .focused(false)
    .visible(false)
    .build()
    else {
        return false;
    };

    apply_no_activate_and_position(&win);
    let _ = app.emit_to(TOAST_WINDOW_LABEL, "toast://show", payload);
    true
}

pub fn emit_latest_to_overlay(app: &AppHandle) {
    let payload = latest_toast_slot()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    if let Some(p) = payload {
        if let Some(win) = app.get_webview_window(TOAST_WINDOW_LABEL) {
            apply_no_activate_and_position(&win);
            let _ = app.emit_to(TOAST_WINDOW_LABEL, "toast://show", p);
        }
    }
}

pub fn hide_overlay(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(TOAST_WINDOW_LABEL) {
        let _ = win.hide();
    }
}

pub fn handle_overlay_click(app: &AppHandle, invite_id: &str) {
    hide_overlay(app);
    focus_main_and_emit(app, invite_id);
}

// ---------------------------------------------------------------------------
// Legacy Shell_NotifyIconW fallback (used only if WebviewWindow creation fails)
// ---------------------------------------------------------------------------

struct ToastRequest {
    app: AppHandle,
    invite_id: String,
    title: String,
    body: String,
}

struct ToastThreadState {
    rx: Receiver<ToastRequest>,
    active_app: Option<AppHandle>,
    active_invite_id: Option<String>,
    icon_added: bool,
}

thread_local! {
    static THREAD_STATE: RefCell<Option<ToastThreadState>> = const { RefCell::new(None) };
}

struct ToastDispatcher {
    tx: Sender<ToastRequest>,
    hwnd_raw: usize,
}

static TOAST_DISPATCHER: OnceLock<Option<ToastDispatcher>> = OnceLock::new();

fn encode_utf16_fixed<const N: usize>(text: &str) -> [u16; N] {
    let mut buf = [0u16; N];
    let mut i = 0;
    for unit in text.encode_utf16() {
        if i + 1 >= N {
            break;
        }
        buf[i] = unit;
        i += 1;
    }
    buf[i] = 0;
    buf
}

fn load_app_icon() -> windows_sys::Win32::UI::WindowsAndMessaging::HICON {
    unsafe {
        let hinst = GetModuleHandleW(null());
        if !hinst.is_null() {
            for id in [1usize, 32512usize] {
                let icon = LoadIconW(hinst, id as *const u16);
                if !icon.is_null() {
                    return icon;
                }
            }
        }
        LoadIconW(null_mut(), IDI_APPLICATION)
    }
}

unsafe fn remove_tray_icon(hwnd: HWND) {
    let mut nid: NOTIFYICONDATAW = std::mem::zeroed();
    nid.cbSize = size_of::<NOTIFYICONDATAW>() as u32;
    nid.hWnd = hwnd;
    nid.uID = TRAY_ICON_ID;
    let _ = Shell_NotifyIconW(NIM_DELETE, &nid);
}

unsafe extern "system" fn toast_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_SHOW_TOAST => {
            let latest = THREAD_STATE.with(|cell| {
                let mut guard = cell.borrow_mut();
                let st = guard.as_mut()?;
                let mut last = None;
                while let Ok(req) = st.rx.try_recv() {
                    last = Some(req);
                }
                last
            });

            if let Some(req) = latest {
                let icon_added_already = THREAD_STATE.with(|cell| {
                    let mut guard = cell.borrow_mut();
                    if let Some(st) = guard.as_mut() {
                        st.active_app = Some(req.app);
                        st.active_invite_id = Some(req.invite_id);
                        return st.icon_added;
                    }
                    false
                });

                let mut nid: NOTIFYICONDATAW = std::mem::zeroed();
                nid.cbSize = size_of::<NOTIFYICONDATAW>() as u32;
                nid.hWnd = hwnd;
                nid.uID = TRAY_ICON_ID;
                nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_INFO;
                nid.uCallbackMessage = WM_TRAY_CALLBACK;
                nid.hIcon = load_app_icon();
                nid.szTip = encode_utf16_fixed::<128>("Epilod Party");
                nid.szInfoTitle = encode_utf16_fixed::<64>(&req.title);
                nid.szInfo = encode_utf16_fixed::<256>(&req.body);
                nid.dwInfoFlags = NIIF_INFO;

                let mut added = icon_added_already;
                if added {
                    if Shell_NotifyIconW(NIM_MODIFY, &nid) == 0 {
                        added = Shell_NotifyIconW(NIM_ADD, &nid) != 0;
                    }
                } else {
                    added = Shell_NotifyIconW(NIM_ADD, &nid) != 0;
                }

                THREAD_STATE.with(|cell| {
                    if let Some(st) = cell.borrow_mut().as_mut() {
                        st.icon_added = added;
                    }
                });

                if added {
                    let _ = SetTimer(hwnd, TIMER_EXPIRE_ID, TOAST_EXPIRE_MS, None);
                }
            }
            0
        }
        WM_TRAY_CALLBACK => {
            let ev = (lparam as u32) & 0xFFFF;
            if ev == NIN_BALLOONUSERCLICK || ev == WM_LBUTTONUP {
                let _ = KillTimer(hwnd, TIMER_EXPIRE_ID);
                remove_tray_icon(hwnd);
                let clicked = THREAD_STATE.with(|cell| {
                    let mut guard = cell.borrow_mut();
                    if let Some(st) = guard.as_mut() {
                        st.icon_added = false;
                        return st
                            .active_app
                            .take()
                            .zip(st.active_invite_id.take());
                    }
                    None
                });
                if let Some((app, invite_id)) = clicked {
                    focus_main_and_emit(&app, &invite_id);
                }
            } else if ev == NIN_BALLOONTIMEOUT || ev == NIN_BALLOONHIDE {
                let _ = KillTimer(hwnd, TIMER_EXPIRE_ID);
                remove_tray_icon(hwnd);
                THREAD_STATE.with(|cell| {
                    if let Some(st) = cell.borrow_mut().as_mut() {
                        st.icon_added = false;
                    }
                });
            }
            0
        }
        WM_TIMER => {
            if wparam == TIMER_EXPIRE_ID {
                let _ = KillTimer(hwnd, TIMER_EXPIRE_ID);
                remove_tray_icon(hwnd);
                THREAD_STATE.with(|cell| {
                    if let Some(st) = cell.borrow_mut().as_mut() {
                        st.icon_added = false;
                    }
                });
            }
            0
        }
        WM_DESTROY => {
            remove_tray_icon(hwnd);
            0
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

fn get_dispatcher() -> Option<&'static ToastDispatcher> {
    TOAST_DISPATCHER
        .get_or_init(|| {
            let (tx, rx) = mpsc::channel::<ToastRequest>();
            let (ready_tx, ready_rx) = mpsc::sync_channel::<Option<usize>>(1);

            let spawned = std::thread::Builder::new()
                .name("epilod-win-toast".into())
                .spawn(move || unsafe {
                    let hinst = GetModuleHandleW(null());
                    let class_name: Vec<u16> = "EpilodWinToastClass\0".encode_utf16().collect();
                    let wc = WNDCLASSW {
                        style: 0,
                        lpfnWndProc: Some(toast_wnd_proc),
                        cbClsExtra: 0,
                        cbWndExtra: 0,
                        hInstance: hinst,
                        hIcon: null_mut(),
                        hCursor: null_mut(),
                        hbrBackground: null_mut(),
                        lpszMenuName: null(),
                        lpszClassName: class_name.as_ptr(),
                    };
                    let _ = RegisterClassW(&wc);

                    let title: Vec<u16> = "EpilodToast\0".encode_utf16().collect();
                    let hwnd = CreateWindowExW(
                        0,
                        class_name.as_ptr(),
                        title.as_ptr(),
                        0,
                        0,
                        0,
                        0,
                        0,
                        null_mut(),
                        null_mut(),
                        hinst,
                        null(),
                    );
                    if hwnd.is_null() {
                        let _ = ready_tx.send(None);
                        return;
                    }

                    THREAD_STATE.with(|cell| {
                        *cell.borrow_mut() = Some(ToastThreadState {
                            rx,
                            active_app: None,
                            active_invite_id: None,
                            icon_added: false,
                        });
                    });

                    let _ = ready_tx.send(Some(hwnd as usize));

                    let mut msg: MSG = std::mem::zeroed();
                    while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
                        TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                });

            if spawned.is_err() {
                return None;
            }
            let hwnd_raw = ready_rx.recv().ok().flatten()?;
            Some(ToastDispatcher { tx, hwnd_raw })
        })
        .as_ref()
}

pub fn show_invite_toast(app: &AppHandle, invite_id: String, title: String, body: String) {
    show_rich_toast(app, invite_id, title, body, None, None);
}

pub fn show_rich_toast(
    app: &AppHandle,
    invite_id: String,
    title: String,
    body: String,
    avatar_id: Option<String>,
    kind: Option<String>,
) {
    let seq = TOAST_SEQ.fetch_add(1, Ordering::Relaxed);
    let payload = DesktopToastPayload {
        invite_id: invite_id.clone(),
        title: title.clone(),
        body: body.clone(),
        avatar_id,
        kind,
        seq,
    };
    if show_custom_overlay_toast(app, payload) {
        return;
    }

    let Some(dispatcher) = get_dispatcher() else {
        return;
    };
    if dispatcher
        .tx
        .send(ToastRequest {
            app: app.clone(),
            invite_id,
            title,
            body,
        })
        .is_ok()
    {
        unsafe {
            let _ = PostMessageW(dispatcher.hwnd_raw as HWND, WM_SHOW_TOAST, 0, 0);
        }
    }
}

pub fn flash_main_window_if_unfocused(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let Ok(hwnd) = win.hwnd() else {
        return;
    };
    let raw_hwnd = hwnd.0 as HWND;
    unsafe {
        if GetForegroundWindow() == raw_hwnd {
            return;
        }
        let info = FLASHWINFO {
            cbSize: size_of::<FLASHWINFO>() as u32,
            hwnd: raw_hwnd,
            dwFlags: FLASHW_TRAY | FLASHW_TIMERNOFG,
            uCount: 3,
            dwTimeout: 0,
        };
        let _ = FlashWindowEx(&info);
    }
}
