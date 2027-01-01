//! Windows System Tray icon and lightweight menu for background playback control.
//! Supports live locale switching (`tray_set_locale`) without restarting the app.

use serde::Deserialize;
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayLocaleLabels {
    pub show: String,
    pub play_pause: String,
    pub mute_mic: String,
    pub quit: String,
}

#[cfg(windows)]
pub struct TrayMenuHandles {
    show: tauri::menu::MenuItem<tauri::Wry>,
    play_pause: tauri::menu::MenuItem<tauri::Wry>,
    mute_mic: tauri::menu::MenuItem<tauri::Wry>,
    quit: tauri::menu::MenuItem<tauri::Wry>,
}

#[cfg(windows)]
#[derive(Clone, Default)]
pub struct TrayState {
    handles: Arc<Mutex<Option<TrayMenuHandles>>>,
}

#[cfg(windows)]
impl TrayState {
    pub fn set_labels(&self, labels: &TrayLocaleLabels) {
        if let Ok(guard) = self.handles.lock() {
            if let Some(ref h) = *guard {
                let _ = h.show.set_text(&labels.show);
                let _ = h.play_pause.set_text(&labels.play_pause);
                let _ = h.mute_mic.set_text(&labels.mute_mic);
                let _ = h.quit.set_text(&labels.quit);
            }
        }
    }
}

#[cfg(windows)]
pub fn setup_tray(app: &tauri::App, tray_state: &TrayState) -> Result<(), String> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    use tauri::{Emitter, Manager};

    let show_item = MenuItem::with_id(app, "tray_show", "Show Epilod Party", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let sep1 = PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?;
    let play_pause_item =
        MenuItem::with_id(app, "tray_play_pause", "Play / Pause", true, None::<&str>)
            .map_err(|e| e.to_string())?;
    let mute_mic_item = MenuItem::with_id(
        app,
        "tray_mute_mic",
        "Mute / Unmute Mic",
        true,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let sep2 = PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?;
    let quit_item = MenuItem::with_id(app, "tray_quit", "Quit Epilod Party", true, None::<&str>)
        .map_err(|e| e.to_string())?;

    let menu = Menu::with_items(
        app,
        &[
            &show_item,
            &sep1,
            &play_pause_item,
            &mute_mic_item,
            &sep2,
            &quit_item,
        ],
    )
    .map_err(|e| e.to_string())?;

    if let Ok(mut guard) = tray_state.handles.lock() {
        *guard = Some(TrayMenuHandles {
            show: show_item,
            play_pause: play_pause_item,
            mute_mic: mute_mic_item,
            quit: quit_item,
        });
    }

    let restore_main = |handle: &tauri::AppHandle| {
        if let Some(win) = handle.get_webview_window("main") {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
            if let Some(state) = handle.try_state::<crate::windows_app::AppState>() {
                state.mpv.invalidate_last_rect();
            }
            let _ = win.emit("window://restored", ());
        }
    };

    let mut builder = TrayIconBuilder::with_id("epilod-main-tray")
        .tooltip("Epilod Party")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |handle, event| match event.id.as_ref() {
            "tray_show" => {
                restore_main(handle);
            }
            "tray_play_pause" => {
                let _ = handle.emit(
                    "app://tray-action",
                    serde_json::json!({ "action": "play-pause" }),
                );
            }
            "tray_mute_mic" => {
                let _ = handle.emit(
                    "app://tray-action",
                    serde_json::json!({ "action": "toggle-mic" }),
                );
            }
            "tray_quit" => {
                if let Some(toast_win) =
                    handle.get_webview_window(crate::win_toast::TOAST_WINDOW_LABEL)
                {
                    let _ = toast_win.destroy();
                }
                if let Some(win) = handle.get_webview_window("main") {
                    if win.is_visible().unwrap_or(false) && !win.is_fullscreen().unwrap_or(false) {
                        if let (Ok(sz), Ok(maximized), Ok(minimized)) =
                            (win.outer_size(), win.is_maximized(), win.is_minimized())
                        {
                            let pos = win.outer_position().ok();
                            let prev = crate::storage::load_window_bounds();
                            if let Some(bounds) = crate::storage::merge_window_bounds_on_close(
                                prev,
                                crate::storage::WindowBounds {
                                    width: sz.width,
                                    height: sz.height,
                                    x: pos.map(|p| p.x),
                                    y: pos.map(|p| p.y),
                                    maximized,
                                },
                                minimized,
                            ) {
                                let _ = crate::storage::save_window_bounds(bounds);
                            }
                        }
                    }
                }
                if let Some(state) = handle.try_state::<crate::windows_app::AppState>() {
                    state
                        .force_quit
                        .store(true, std::sync::atomic::Ordering::Release);
                    state.voice.shutdown();
                    state.discord_rpc.shutdown();
                    crate::error_report::ErrorReporter::global().persist_queue_bounded();
                    state.mpv.stop_sync_for_exit();
                }
                handle.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(move |tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                restore_main(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app).map_err(|e| e.to_string())?;
    Ok(())
}
