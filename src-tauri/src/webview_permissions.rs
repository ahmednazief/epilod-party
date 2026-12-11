use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};

use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Deferral, ICoreWebView2PermissionRequestedEventArgs,
    ICoreWebView2PermissionRequestedEventArgs2,
    COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY,
    COREWEBVIEW2_PERMISSION_KIND_CAMERA, COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ,
    COREWEBVIEW2_PERMISSION_KIND_FILE_READ_WRITE, COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION,
    COREWEBVIEW2_PERMISSION_KIND_LOCAL_FONTS, COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
    COREWEBVIEW2_PERMISSION_KIND_MIDI_SYSTEM_EXCLUSIVE_MESSAGES,
    COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS,
    COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS, COREWEBVIEW2_PERMISSION_KIND_OTHER_SENSORS,
    COREWEBVIEW2_PERMISSION_KIND_WINDOW_MANAGEMENT, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
    COREWEBVIEW2_PERMISSION_STATE_DENY,
};
use webview2_com::PermissionRequestedEventHandler;
use windows_core::Interface;

static NEXT_PERMISSION_ID: AtomicU64 = AtomicU64::new(1);

struct PendingPermission {
    args: ICoreWebView2PermissionRequestedEventArgs,
    deferral: ICoreWebView2Deferral,
}

thread_local! {
    static PENDING_PERMISSIONS: RefCell<HashMap<u64, PendingPermission>> =
        RefCell::new(HashMap::new());
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebviewPermissionRequestPayload {
    pub id: u64,
    pub kind: &'static str,
}

fn map_permission_kind(kind: COREWEBVIEW2_PERMISSION_KIND) -> &'static str {
    if kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE {
        "microphone"
    } else if kind == COREWEBVIEW2_PERMISSION_KIND_CAMERA {
        "camera"
    } else if kind == COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION {
        "geolocation"
    } else if kind == COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS {
        "notifications"
    } else if kind == COREWEBVIEW2_PERMISSION_KIND_OTHER_SENSORS {
        "sensors"
    } else if kind == COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ {
        "clipboard"
    } else if kind == COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS {
        "downloads"
    } else if kind == COREWEBVIEW2_PERMISSION_KIND_FILE_READ_WRITE {
        "files"
    } else if kind == COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY {
        "autoplay"
    } else if kind == COREWEBVIEW2_PERMISSION_KIND_LOCAL_FONTS {
        "fonts"
    } else if kind == COREWEBVIEW2_PERMISSION_KIND_MIDI_SYSTEM_EXCLUSIVE_MESSAGES {
        "midi"
    } else if kind == COREWEBVIEW2_PERMISSION_KIND_WINDOW_MANAGEMENT {
        "windowManagement"
    } else {
        "other"
    }
}

/// Intercepts WebView2 native permission popups (e.g. top-left "tauri.localhost wants to Use your microphones")
/// and delegates them to a centered in-app modal.
pub fn attach_permission_handler(win: &WebviewWindow) {
    let app = win.app_handle().clone();
    let _ = win.with_webview(move |platform_webview| {
        unsafe {
            let Ok(core) = platform_webview.controller().CoreWebView2() else {
                return;
            };
            let mut token: i64 = 0;
            let handler = PermissionRequestedEventHandler::create(Box::new(
                move |_sender, args| {
                    let Some(args) = args else {
                        return Ok(());
                    };
                    let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                    if args.PermissionKind(&mut kind).is_err() {
                        return Ok(());
                    }
                    let kind_str = map_permission_kind(kind);

                    // Suppress the native WebView2 top-left browser popup.
                    if let Ok(args2) = args.cast::<ICoreWebView2PermissionRequestedEventArgs2>() {
                        let _ = args2.SetHandled(true);
                    }

                    // Autoplay should never block media playback with a prompt.
                    if kind_str == "autoplay" {
                        let _ = args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW);
                        return Ok(());
                    }

                    let Ok(deferral) = args.GetDeferral() else {
                        let _ = args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY);
                        return Ok(());
                    };

                    let id = NEXT_PERMISSION_ID.fetch_add(1, Ordering::Relaxed);
                    PENDING_PERMISSIONS.with(|cell| {
                        cell.borrow_mut().insert(
                            id,
                            PendingPermission {
                                args: args.clone(),
                                deferral,
                            },
                        );
                    });

                    if app
                        .emit(
                            "webview://permission-requested",
                            WebviewPermissionRequestPayload { id, kind: kind_str },
                        )
                        .is_err()
                    {
                        PENDING_PERMISSIONS.with(|cell| {
                            if let Some(pending) = cell.borrow_mut().remove(&id) {
                                let _ = pending.args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY);
                                let _ = pending.deferral.Complete();
                            }
                        });
                    }
                    Ok(())
                },
            ));
            let _ = core.add_PermissionRequested(&handler, &mut token);
        }
    });
}

/// Resolves a deferred WebView2 permission request from the frontend modal.
pub fn resolve_permission(app: &AppHandle, id: u64, allow: bool) {
    let _ = app.run_on_main_thread(move || {
        PENDING_PERMISSIONS.with(|cell| {
            if let Some(pending) = cell.borrow_mut().remove(&id) {
                unsafe {
                    let state = if allow {
                        COREWEBVIEW2_PERMISSION_STATE_ALLOW
                    } else {
                        COREWEBVIEW2_PERMISSION_STATE_DENY
                    };
                    let _ = pending.args.SetState(state);
                    let _ = pending.deferral.Complete();
                }
            }
        });
    });
}
