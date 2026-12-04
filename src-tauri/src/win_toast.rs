#![cfg(windows)]

use std::cell::RefCell;
use std::mem::size_of;
use std::ptr::{null, null_mut};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::OnceLock;
use tauri::{AppHandle, Emitter, Manager};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Shell::{
    Shell_NotifyIconW, NIF_ICON, NIF_INFO, NIF_MESSAGE, NIF_TIP, NIIF_INFO, NIM_ADD, NIM_DELETE,
    NIM_MODIFY, NIN_BALLOONHIDE, NIN_BALLOONTIMEOUT, NIN_BALLOONUSERCLICK, NOTIFYICONDATAW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, KillTimer, LoadIconW,
    PostMessageW, RegisterClassW, SetTimer, TranslateMessage, IDI_APPLICATION, MSG, WM_APP,
    WM_DESTROY, WM_LBUTTONUP, WM_TIMER, WNDCLASSW,
};

const WM_SHOW_TOAST: u32 = WM_APP + 1;
const WM_TRAY_CALLBACK: u32 = WM_APP + 2;
const TRAY_ICON_ID: u32 = 1;
const TIMER_EXPIRE_ID: usize = 1;
const TOAST_EXPIRE_MS: u32 = 12_000;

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
            // Standard resource IDs used by Windows / Tauri RC compilers.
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
                        return (st.active_app.take(), st.active_invite_id.take());
                    }
                    (None, None)
                });
                if let (Some(app), Some(invite_id)) = clicked {
                    if let Some(win) = app.get_webview_window("main") {
                        let _ = win.unminimize();
                        let _ = win.show();
                        let _ = win.set_focus();
                    }
                    let _ = app.emit("presence://toast-clicked", invite_id);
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
                .name("epilod-win-toast".to_string())
                .spawn(move || unsafe {
                    let hinst = GetModuleHandleW(null());
                    let class_name: Vec<u16> = "EpilodPartyToastHost\0".encode_utf16().collect();
                    let mut wc: WNDCLASSW = std::mem::zeroed();
                    wc.lpfnWndProc = Some(toast_wnd_proc);
                    wc.hInstance = hinst;
                    wc.lpszClassName = class_name.as_ptr();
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
