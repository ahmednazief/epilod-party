use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

static KEEP_AWAKE_REFS: AtomicUsize = AtomicUsize::new(0);

/// Reference-counted RAII guard preventing Windows system/network sleep while P2P stream
/// hosting is active (even when playback is paused or the window is minimized).
#[derive(Debug)]
pub struct KeepAwakeGuard {
    active: bool,
}

impl KeepAwakeGuard {
    pub fn acquire() -> Self {
        let prev = KEEP_AWAKE_REFS.fetch_add(1, Ordering::SeqCst);
        if prev == 0 {
            apply_execution_state(true);
        }
        Self { active: true }
    }

    pub fn active_count() -> usize {
        KEEP_AWAKE_REFS.load(Ordering::SeqCst)
    }
}

impl Drop for KeepAwakeGuard {
    fn drop(&mut self) {
        if !self.active {
            return;
        }
        self.active = false;
        let prev = KEEP_AWAKE_REFS.fetch_sub(1, Ordering::SeqCst);
        if prev == 1 {
            apply_execution_state(false);
        }
    }
}

#[cfg(windows)]
fn apply_execution_state(keep_awake: bool) {
    use std::sync::{mpsc, OnceLock};
    use windows_sys::Win32::System::Power::{
        SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED,
    };

    static KEEP_AWAKE_TX: OnceLock<mpsc::Sender<bool>> = OnceLock::new();
    let tx = KEEP_AWAKE_TX.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<bool>();
        let _ = std::thread::Builder::new()
            .name("epilod-keep-awake".to_string())
            .spawn(move || {
                while let Ok(active) = rx.recv() {
                    unsafe {
                        if active {
                            SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED);
                        } else {
                            SetThreadExecutionState(ES_CONTINUOUS);
                        }
                    }
                }
            });
        tx
    });
    let _ = tx.send(keep_awake);
}

#[cfg(not(windows))]
fn apply_execution_state(_keep_awake: bool) {}

pub const WM_POWERBROADCAST: u32 = 0x0218;
pub const PBT_APMRESUMEAUTOMATIC: usize = 0x0012;
pub const PBT_APMRESUMESUSPEND: usize = 0x0007;
pub const PBT_APMSUSPEND: usize = 0x0004;

pub fn is_resume_power_event(wparam: usize) -> bool {
    matches!(wparam, PBT_APMRESUMEAUTOMATIC | PBT_APMRESUMESUSPEND)
}

pub struct PowerResumeDebouncer {
    cooldown: Duration,
    last_trigger: Option<Instant>,
}

impl PowerResumeDebouncer {
    pub fn new(cooldown: Duration) -> Self {
        Self {
            cooldown,
            last_trigger: None,
        }
    }

    pub fn should_trigger(&mut self, now: Instant) -> bool {
        if let Some(prev) = self.last_trigger {
            if now.duration_since(prev) < self.cooldown {
                return false;
            }
        }
        self.last_trigger = Some(now);
        true
    }
}

#[cfg(windows)]
pub fn spawn_power_resume_listener<F>(app: AppHandle, on_resume: F)
where
    F: Fn(&AppHandle) + Send + Sync + 'static,
{
    use std::sync::{Mutex, OnceLock};
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, RegisterClassW,
        TranslateMessage, MSG, WNDCLASSW, WS_OVERLAPPED,
    };

    type PowerResumeCallback = Arc<dyn Fn(&AppHandle) + Send + Sync>;
    static APP_SLOT: OnceLock<AppHandle> = OnceLock::new();
    static CALLBACK_SLOT: OnceLock<PowerResumeCallback> = OnceLock::new();
    static DEBOUNCER: OnceLock<Mutex<PowerResumeDebouncer>> = OnceLock::new();

    let _ = APP_SLOT.set(app);
    let _ = CALLBACK_SLOT.set(Arc::new(on_resume));
    let _ = DEBOUNCER.get_or_init(|| Mutex::new(PowerResumeDebouncer::new(Duration::from_secs(5))));

    unsafe extern "system" fn power_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if msg == WM_POWERBROADCAST && is_resume_power_event(wparam) {
            let should = DEBOUNCER
                .get()
                .and_then(|m| m.lock().ok().map(|mut d| d.should_trigger(Instant::now())))
                .unwrap_or(false);
            if should {
                if let Some(app_handle) = APP_SLOT.get() {
                    if let Some(cb) = CALLBACK_SLOT.get() {
                        cb(app_handle);
                    }
                    let _ = app_handle.emit("app://power-resume", serde_json::json!({}));
                }
            }
        }
        unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
    }

    std::thread::Builder::new()
        .name("epilod-power-monitor".to_string())
        .spawn(move || unsafe {
            let hinstance = GetModuleHandleW(std::ptr::null());
            let class_name: Vec<u16> = "EpilodPowerBroadcastMonitor\0".encode_utf16().collect();
            let wc = WNDCLASSW {
                lpfnWndProc: Some(power_wnd_proc),
                hInstance: hinstance,
                lpszClassName: class_name.as_ptr(),
                ..std::mem::zeroed()
            };
            let _ = RegisterClassW(&wc);
            let hwnd = CreateWindowExW(
                0,
                class_name.as_ptr(),
                class_name.as_ptr(),
                WS_OVERLAPPED,
                0,
                0,
                0,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                hinstance,
                std::ptr::null(),
            );
            if hwnd.is_null() {
                return;
            }
            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        })
        .ok();
}

#[cfg(windows)]
mod metered_state {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static METERED: AtomicBool = AtomicBool::new(false);
    static REFRESHING: AtomicBool = AtomicBool::new(false);
    static LAST_CHECK_SECS: AtomicU64 = AtomicU64::new(0);

    fn now_unix_secs() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0)
    }

    /// Lock-free / non-blocking read safe for real-time audio threads.
    /// Triggers an asynchronous background refresh whenever the 30 s cache expires.
    pub fn is_metered_nonblocking() -> bool {
        let now_secs = now_unix_secs();
        let last = LAST_CHECK_SECS.load(Ordering::Relaxed);
        if now_secs.saturating_sub(last) >= 30
            && REFRESHING
                .compare_exchange(false, true, Ordering::AcqRel, Ordering::Relaxed)
                .is_ok()
        {
            LAST_CHECK_SECS.store(now_secs, Ordering::Relaxed);
            let spawn_res = std::thread::Builder::new()
                .name("epilod-metered-probe".to_string())
                .spawn(|| {
                    let metered = query_windows_metered_cost().unwrap_or(false);
                    METERED.store(metered, Ordering::Release);
                    REFRESHING.store(false, Ordering::Release);
                });
            if spawn_res.is_err() {
                REFRESHING.store(false, Ordering::Release);
            }
        }
        METERED.load(Ordering::Acquire)
    }

    /// Synchronous read for async IPC / startup checks so the very first query
    /// never returns a cold-start `false` on a metered connection.
    pub fn is_metered_blocking() -> bool {
        let now_secs = now_unix_secs();
        let last = LAST_CHECK_SECS.load(Ordering::Relaxed);
        if last > 0 && now_secs.saturating_sub(last) < 30 {
            return METERED.load(Ordering::Acquire);
        }
        let metered = query_windows_metered_cost().unwrap_or(false);
        METERED.store(metered, Ordering::Release);
        LAST_CHECK_SECS.store(now_secs, Ordering::Relaxed);
        metered
    }
}

#[cfg(windows)]
pub fn is_connection_metered_cached() -> bool {
    metered_state::is_metered_nonblocking()
}

#[cfg(windows)]
pub fn is_connection_metered_blocking() -> bool {
    metered_state::is_metered_blocking()
}

#[cfg(not(windows))]
pub fn is_connection_metered_cached() -> bool {
    false
}

#[cfg(not(windows))]
pub fn is_connection_metered_blocking() -> bool {
    false
}

#[cfg(windows)]
fn query_windows_metered_cost() -> Option<bool> {
    use std::ffi::c_void;
    use windows_sys::core::{GUID, HRESULT};
    use windows_sys::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
    };

    const CLSID_NETWORK_LIST_MANAGER: GUID =
        GUID::from_u128(0xDCB00C01_570F_4A9B_8D69_199FDBA5723B);
    const IID_INETWORK_COST_MANAGER: GUID = GUID::from_u128(0xDCB00008_570F_4A9B_8D69_199FDBA5723B);
    const NLM_COST_METERED_MASK: u32 = 0x2 | 0x4 | 0x10000 | 0x40000 | 0x80000;

    #[repr(C)]
    struct INetworkCostManagerVtbl {
        query_interface:
            unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> HRESULT,
        add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
        release: unsafe extern "system" fn(*mut c_void) -> u32,
        get_cost: unsafe extern "system" fn(*mut c_void, *mut u32, *mut c_void) -> HRESULT,
    }

    struct ComGuard(bool);
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    unsafe {
        let hr_init = CoInitializeEx(std::ptr::null(), COINIT_MULTITHREADED as u32);
        // S_OK (0) or S_FALSE (1) require matching CoUninitialize; RPC_E_CHANGED_MODE (0x80010106) does not.
        let should_uninit = hr_init == 0 || hr_init == 1;
        if hr_init < 0 && hr_init != -2147417850i32 {
            return None;
        }
        let _guard = ComGuard(should_uninit);

        let mut mgr: *mut c_void = std::ptr::null_mut();
        let hr = CoCreateInstance(
            &CLSID_NETWORK_LIST_MANAGER,
            std::ptr::null_mut(),
            CLSCTX_ALL,
            &IID_INETWORK_COST_MANAGER,
            &mut mgr,
        );
        if hr < 0 || mgr.is_null() {
            return None;
        }

        let vtbl = &*(*(mgr as *const *const INetworkCostManagerVtbl));
        let mut cost: u32 = 0;
        let hr_cost = (vtbl.get_cost)(mgr, &mut cost, std::ptr::null_mut());
        let _ = (vtbl.release)(mgr);
        if hr_cost < 0 {
            return None;
        }
        Some((cost & NLM_COST_METERED_MASK) != 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn power_resume_event_classification_and_debounce() {
        assert!(is_resume_power_event(PBT_APMRESUMEAUTOMATIC));
        assert!(is_resume_power_event(PBT_APMRESUMESUSPEND));
        assert!(!is_resume_power_event(PBT_APMSUSPEND));
        assert!(!is_resume_power_event(0x9999));

        let mut debouncer = PowerResumeDebouncer::new(Duration::from_secs(5));
        let t0 = Instant::now();
        assert!(debouncer.should_trigger(t0));
        assert!(!debouncer.should_trigger(t0 + Duration::from_secs(2)));
        assert!(debouncer.should_trigger(t0 + Duration::from_secs(6)));
    }

    #[test]
    fn keep_awake_guard_refcounts_cleanly() {
        let base = KeepAwakeGuard::active_count();
        {
            let g1 = KeepAwakeGuard::acquire();
            assert_eq!(KeepAwakeGuard::active_count(), base + 1);
            {
                let g2 = KeepAwakeGuard::acquire();
                assert_eq!(KeepAwakeGuard::active_count(), base + 2);
                drop(g2);
            }
            assert_eq!(KeepAwakeGuard::active_count(), base + 1);
            drop(g1);
        }
        assert_eq!(KeepAwakeGuard::active_count(), base);
    }

    #[test]
    fn keep_awake_guard_cross_thread_drop_resets_count() {
        let base = KeepAwakeGuard::active_count();
        let guard = KeepAwakeGuard::acquire();
        assert_eq!(KeepAwakeGuard::active_count(), base + 1);
        std::thread::spawn(move || {
            drop(guard);
        })
        .join()
        .expect("drop thread joins cleanly");
        assert_eq!(KeepAwakeGuard::active_count(), base);
    }

    #[cfg(windows)]
    #[test]
    fn hidden_top_level_power_window_can_be_created_without_hwnd_message() {
        use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DefWindowProcW, DestroyWindow, RegisterClassW, WNDCLASSW,
            WS_OVERLAPPED,
        };
        unsafe {
            let hinstance = GetModuleHandleW(std::ptr::null());
            let class_name: Vec<u16> = "EpilodPowerTestWindow\0".encode_utf16().collect();
            let wc = WNDCLASSW {
                lpfnWndProc: Some(DefWindowProcW),
                hInstance: hinstance,
                lpszClassName: class_name.as_ptr(),
                ..std::mem::zeroed()
            };
            let _ = RegisterClassW(&wc);
            let hwnd = CreateWindowExW(
                0,
                class_name.as_ptr(),
                class_name.as_ptr(),
                WS_OVERLAPPED,
                0,
                0,
                0,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                hinstance,
                std::ptr::null(),
            );
            assert!(!hwnd.is_null());
            assert_ne!(DestroyWindow(hwnd), 0);
        }
    }
}
