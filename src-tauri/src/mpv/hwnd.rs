#![cfg(windows)]

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, Once, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{
    CreateCompatibleBitmap, CreateCompatibleDC, CreateDIBSection, CreateSolidBrush, DeleteDC,
    DeleteObject, FillRect, GetDC, GetStockObject, RedrawWindow, ReleaseDC, SelectObject,
    SetBrushOrgEx, SetStretchBltMode, StretchBlt, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    BLACK_BRUSH, DIB_RGB_COLORS, HALFTONE, HBRUSH, HDC, RDW_ALLCHILDREN, RDW_FRAME, RDW_INVALIDATE,
    RDW_UPDATENOW, SRCCOPY,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, GetClientRect, GetWindowLongPtrW, IsWindow,
    IsWindowVisible, RegisterClassExW, SetWindowLongPtrW, SetWindowPos, CS_DBLCLKS, GWLP_USERDATA,
    HWND_BOTTOM, MA_NOACTIVATE, SWP_ASYNCWINDOWPOS, SWP_FRAMECHANGED, SWP_HIDEWINDOW,
    SWP_NOACTIVATE, SWP_NOCOPYBITS, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW,
    WM_ERASEBKGND, WM_LBUTTONDBLCLK, WM_LBUTTONDOWN, WM_MOUSEACTIVATE, WM_NCDESTROY,
    WM_PARENTNOTIFY, WNDCLASSEXW, WS_CHILD, WS_CLIPCHILDREN,
};

#[link(name = "user32")]
extern "system" {
    fn PrintWindow(hwnd: HWND, hdcBlt: HDC, nFlags: u32) -> i32;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PhysicalRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Default)]
pub struct PendingResize {
    latest: Mutex<Option<(isize, PhysicalRect)>>,
    scheduled: AtomicBool,
}

impl PendingResize {
    pub fn cancel(&self) {
        self.scheduled.store(false, Ordering::Release);
        let mut guard = self.latest.lock().unwrap_or_else(|e| e.into_inner());
        *guard = None;
    }
}

struct SurfaceContext {
    app: AppHandle,
    closing: AtomicBool,
}

static REGISTER_CLASS: Once = Once::new();
static DARK_CANVAS_BRUSH: OnceLock<isize> = OnceLock::new();

fn class_name_wide() -> Vec<u16> {
    "EpilodMpvSurface\0".encode_utf16().collect()
}

unsafe extern "system" fn surface_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_ERASEBKGND => {
            let hdc = wparam as HDC;
            let mut rc = RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            if GetClientRect(hwnd, &mut rc) != 0 {
                let brush = DARK_CANVAS_BRUSH
                    .get()
                    .copied()
                    .filter(|&b| b != 0)
                    .map(|b| b as HBRUSH)
                    .unwrap_or_else(|| GetStockObject(BLACK_BRUSH));
                FillRect(hdc, &rc, brush);
            }
            1
        }
        WM_LBUTTONDOWN => {
            let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const SurfaceContext;
            if !ptr.is_null() {
                let ctx = &*ptr;
                if !ctx.closing.load(Ordering::Acquire) {
                    let _ = ctx.app.emit("mpv://surface-click", ());
                }
            }
            0
        }
        WM_LBUTTONDBLCLK => {
            let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const SurfaceContext;
            if !ptr.is_null() {
                let ctx = &*ptr;
                if !ctx.closing.load(Ordering::Acquire) {
                    let _ = ctx.app.emit("mpv://surface-dblclick", ());
                }
            }
            0
        }
        WM_PARENTNOTIFY => {
            let event = (wparam & 0xFFFF) as u32;
            if event == WM_LBUTTONDOWN {
                let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const SurfaceContext;
                if !ptr.is_null() {
                    let ctx = &*ptr;
                    if !ctx.closing.load(Ordering::Acquire) {
                        let _ = ctx.app.emit("mpv://surface-click", ());
                    }
                }
            }
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
        WM_MOUSEACTIVATE => MA_NOACTIVATE as isize,
        WM_NCDESTROY => {
            let ptr = SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0) as *mut SurfaceContext;
            if !ptr.is_null() {
                drop(Box::from_raw(ptr));
            }
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

fn ensure_surface_class() {
    REGISTER_CLASS.call_once(|| unsafe {
        let hinstance = GetModuleHandleW(std::ptr::null());
        let cls_name = class_name_wide();
        let canvas_brush = CreateSolidBrush(0x0008_0606);
        let bg_brush = if canvas_brush.is_null() {
            GetStockObject(BLACK_BRUSH)
        } else {
            let _ = DARK_CANVAS_BRUSH.set(canvas_brush as isize);
            canvas_brush
        };
        let wc = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            style: CS_DBLCLKS,
            lpfnWndProc: Some(surface_wnd_proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: hinstance,
            hIcon: std::ptr::null_mut(),
            hCursor: std::ptr::null_mut(),
            hbrBackground: bg_brush,
            lpszMenuName: std::ptr::null(),
            lpszClassName: cls_name.as_ptr(),
            hIconSm: std::ptr::null_mut(),
        };
        RegisterClassExW(&wc);
    });
}

fn deliver_or_cleanup_hwnd(
    tx: &mpsc::SyncSender<Result<isize, String>>,
    res: Result<isize, String>,
    destroy_on_main_thread: impl FnOnce(isize),
) {
    if let Err(mpsc::SendError(Ok(late_hwnd))) = tx.send(res) {
        destroy_on_main_thread(late_hwnd);
    }
}

pub fn create_child_hwnd(
    parent_hwnd: isize,
    rect: PhysicalRect,
    app: AppHandle,
) -> Result<isize, String> {
    let (tx, rx) = mpsc::sync_channel::<Result<isize, String>>(1);
    let app_for_ctx = app.clone();

    app.run_on_main_thread(move || {
        ensure_surface_class();
        let cls = class_name_wide();
        let title: Vec<u16> = "EpilodVideoSurface\0".encode_utf16().collect();
        let w = rect.width.max(1);
        let h = rect.height.max(1);

        let res = unsafe {
            let hinstance = GetModuleHandleW(std::ptr::null());
            let hwnd = CreateWindowExW(
                0,
                cls.as_ptr(),
                title.as_ptr(),
                WS_CHILD | WS_CLIPCHILDREN,
                rect.x,
                rect.y,
                w,
                h,
                parent_hwnd as HWND,
                std::ptr::null_mut(),
                hinstance,
                std::ptr::null::<c_void>(),
            );
            if hwnd.is_null() {
                Err("CreateWindowExW failed to create mpv host surface.".to_string())
            } else {
                let ctx = Box::new(SurfaceContext {
                    app: app_for_ctx,
                    closing: AtomicBool::new(false),
                });
                SetWindowLongPtrW(hwnd, GWLP_USERDATA, Box::into_raw(ctx) as isize);
                let mut actual_rect = RECT {
                    left: rect.x,
                    top: rect.y,
                    right: rect.x + w,
                    bottom: rect.y + h,
                };
                if GetClientRect(parent_hwnd as HWND, &mut actual_rect) != 0 {
                    let pw = (actual_rect.right - actual_rect.left).max(1);
                    let ph = (actual_rect.bottom - actual_rect.top).max(1);
                    if w <= 1 || h <= 1 {
                        SetWindowPos(hwnd, HWND_BOTTOM, 0, 0, pw, ph, SWP_NOACTIVATE);
                    } else {
                        SetWindowPos(
                            hwnd,
                            HWND_BOTTOM,
                            0,
                            0,
                            0,
                            0,
                            SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
                        );
                    }
                } else {
                    SetWindowPos(
                        hwnd,
                        HWND_BOTTOM,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
                    );
                }
                Ok(hwnd as isize)
            }
        };
        deliver_or_cleanup_hwnd(&tx, res, |late_hwnd| unsafe {
            DestroyWindow(late_hwnd as HWND);
        });
    })
    .map_err(|e| format!("Failed dispatching child HWND creation to main UI thread: {e}"))?;

    rx.recv_timeout(Duration::from_secs(3))
        .map_err(|e| format!("Timed out waiting for main UI thread to create video surface: {e}"))?
}

/// Coalesces rapid resize requests so at most one non-blocking `SWP_ASYNCWINDOWPOS`
/// call is queued on the main UI thread at any time.
pub fn resize_child_hwnd(
    app: &AppHandle,
    hwnd: isize,
    rect: PhysicalRect,
    pending: &Arc<PendingResize>,
) {
    if hwnd == 0 {
        return;
    }
    {
        let mut guard = pending.latest.lock().unwrap_or_else(|e| e.into_inner());
        *guard = Some((hwnd, rect));
    }
    if pending.scheduled.swap(true, Ordering::AcqRel) {
        return;
    }
    let pending_clone = Arc::clone(pending);
    if app
        .run_on_main_thread(move || {
            pending_clone.scheduled.store(false, Ordering::Release);
            let target = {
                let mut guard = pending_clone
                    .latest
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                guard.take()
            };
            if let Some((target_hwnd, r)) = target {
                if target_hwnd != 0 {
                    let w = r.width.max(1);
                    let h = r.height.max(1);
                    unsafe {
                        if IsWindow(target_hwnd as HWND) != 0 {
                            SetWindowPos(
                                target_hwnd as HWND,
                                std::ptr::null_mut(),
                                r.x,
                                r.y,
                                w,
                                h,
                                SWP_NOACTIVATE | SWP_NOZORDER | SWP_ASYNCWINDOWPOS | SWP_NOCOPYBITS,
                            );
                            let _ = RedrawWindow(
                                target_hwnd as HWND,
                                std::ptr::null(),
                                std::ptr::null_mut(),
                                RDW_INVALIDATE | RDW_ALLCHILDREN | RDW_FRAME,
                            );
                        }
                    }
                }
            }
        })
        .is_err()
    {
        pending.scheduled.store(false, Ordering::Release);
    }
}

pub fn apply_child_hwnd_size(app: &AppHandle, hwnd: isize, rect: PhysicalRect) {
    if hwnd == 0 || rect.width <= 0 || rect.height <= 0 {
        return;
    }
    let _ = app.run_on_main_thread(move || unsafe {
        if IsWindow(hwnd as HWND) == 0 {
            return;
        }
        SetWindowPos(
            hwnd as HWND,
            HWND_BOTTOM,
            rect.x,
            rect.y,
            rect.width,
            rect.height,
            SWP_NOACTIVATE | SWP_NOCOPYBITS | SWP_FRAMECHANGED,
        );
        let _ = RedrawWindow(
            hwnd as HWND,
            std::ptr::null(),
            std::ptr::null_mut(),
            RDW_INVALIDATE | RDW_UPDATENOW | RDW_ALLCHILDREN | RDW_FRAME,
        );
    });
}

pub fn nudge_child_hwnd_redraw(app: &AppHandle, hwnd: isize, rect: PhysicalRect) {
    if hwnd == 0 || rect.width <= 1 || rect.height <= 1 {
        return;
    }
    let _ = app.run_on_main_thread(move || unsafe {
        if IsWindow(hwnd as HWND) == 0 || IsWindowVisible(hwnd as HWND) == 0 {
            return;
        }
        SetWindowPos(
            hwnd as HWND,
            HWND_BOTTOM,
            rect.x,
            rect.y,
            rect.width - 1,
            rect.height,
            SWP_NOACTIVATE | SWP_NOCOPYBITS,
        );
    });
}

pub fn set_child_visible(app: &AppHandle, hwnd: isize, visible: bool) {
    if hwnd == 0 {
        return;
    }
    let _ = app.run_on_main_thread(move || unsafe {
        if IsWindow(hwnd as HWND) == 0 {
            return;
        }
        if visible {
            SetWindowPos(
                hwnd as HWND,
                HWND_BOTTOM,
                0,
                0,
                0,
                0,
                SWP_SHOWWINDOW | SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
            );
            let _ = RedrawWindow(
                hwnd as HWND,
                std::ptr::null(),
                std::ptr::null_mut(),
                RDW_INVALIDATE | RDW_UPDATENOW | RDW_ALLCHILDREN | RDW_FRAME,
            );
        } else {
            SetWindowPos(
                hwnd as HWND,
                std::ptr::null_mut(),
                0,
                0,
                0,
                0,
                SWP_HIDEWINDOW | SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER,
            );
        }
    });
}

pub fn is_child_window_alive(hwnd: isize) -> bool {
    hwnd != 0 && unsafe { IsWindow(hwnd as HWND) != 0 }
}

pub fn mark_child_closing_and_hide(app: &AppHandle, hwnd: isize) {
    if hwnd == 0 {
        return;
    }
    let _ = app.run_on_main_thread(move || unsafe {
        if IsWindow(hwnd as HWND) == 0 {
            return;
        }
        let ptr = GetWindowLongPtrW(hwnd as HWND, GWLP_USERDATA) as *const SurfaceContext;
        if !ptr.is_null() {
            (*ptr).closing.store(true, Ordering::Release);
        }
        SetWindowPos(
            hwnd as HWND,
            std::ptr::null_mut(),
            0,
            0,
            0,
            0,
            SWP_HIDEWINDOW
                | SWP_NOACTIVATE
                | SWP_NOMOVE
                | SWP_NOSIZE
                | SWP_NOZORDER
                | SWP_ASYNCWINDOWPOS,
        );
    });
}

pub fn destroy_child_hwnd(app: &AppHandle, hwnd: isize) {
    if hwnd == 0 {
        return;
    }
    let _ = app.run_on_main_thread(move || unsafe {
        if IsWindow(hwnd as HWND) != 0 {
            DestroyWindow(hwnd as HWND);
        }
    });
}

struct ScopedScreenDc(HDC);
impl Drop for ScopedScreenDc {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                ReleaseDC(std::ptr::null_mut(), self.0);
            }
        }
    }
}

/// Cached GDI handles and bitmaps for `PrintWindow` backdrop readback so continuous
/// captures do not allocate and free full-resolution 8–33 MB bitmaps every frame.
pub struct BackdropCaptureScratch {
    full_dc: HDC,
    dst_dc: HDC,
    full_bmp: *mut c_void,
    dst_bmp: *mut c_void,
    old_full: *mut c_void,
    old_dst: *mut c_void,
    dib_bits: *mut c_void,
    src_w: i32,
    src_h: i32,
    dst_w: i32,
    dst_h: i32,
}

unsafe impl Send for BackdropCaptureScratch {}

impl Drop for BackdropCaptureScratch {
    fn drop(&mut self) {
        unsafe {
            if !self.full_dc.is_null() {
                if !self.old_full.is_null() {
                    SelectObject(self.full_dc, self.old_full);
                    self.old_full = std::ptr::null_mut();
                }
                if !self.full_bmp.is_null() {
                    DeleteObject(self.full_bmp);
                    self.full_bmp = std::ptr::null_mut();
                }
                DeleteDC(self.full_dc);
                self.full_dc = std::ptr::null_mut();
            } else if !self.full_bmp.is_null() {
                DeleteObject(self.full_bmp);
                self.full_bmp = std::ptr::null_mut();
            }
            if !self.dst_dc.is_null() {
                if !self.old_dst.is_null() {
                    SelectObject(self.dst_dc, self.old_dst);
                    self.old_dst = std::ptr::null_mut();
                }
                if !self.dst_bmp.is_null() {
                    DeleteObject(self.dst_bmp);
                    self.dst_bmp = std::ptr::null_mut();
                }
                DeleteDC(self.dst_dc);
                self.dst_dc = std::ptr::null_mut();
            } else if !self.dst_bmp.is_null() {
                DeleteObject(self.dst_bmp);
                self.dst_bmp = std::ptr::null_mut();
            }
            self.dib_bits = std::ptr::null_mut();
        }
    }
}

impl BackdropCaptureScratch {
    unsafe fn ensure_buffers(
        &mut self,
        screen_dc: HDC,
        src_w: i32,
        src_h: i32,
        dst_w: i32,
        dst_h: i32,
    ) -> Result<(), String> {
        if self.full_dc.is_null() {
            self.full_dc = CreateCompatibleDC(screen_dc);
            if self.full_dc.is_null() {
                return Err("CreateCompatibleDC failed".to_string());
            }
        }
        if self.dst_dc.is_null() {
            self.dst_dc = CreateCompatibleDC(screen_dc);
            if self.dst_dc.is_null() {
                return Err("CreateCompatibleDC failed".to_string());
            }
        }
        if self.full_bmp.is_null() || self.src_w != src_w || self.src_h != src_h {
            if !self.old_full.is_null() {
                SelectObject(self.full_dc, self.old_full);
                self.old_full = std::ptr::null_mut();
            }
            if !self.full_bmp.is_null() {
                DeleteObject(self.full_bmp);
                self.full_bmp = std::ptr::null_mut();
            }
            let bmp = CreateCompatibleBitmap(screen_dc, src_w, src_h);
            if bmp.is_null() {
                return Err("CreateCompatibleBitmap failed".to_string());
            }
            self.old_full = SelectObject(self.full_dc, bmp);
            self.full_bmp = bmp;
            self.src_w = src_w;
            self.src_h = src_h;
        }
        if self.dst_bmp.is_null()
            || self.dib_bits.is_null()
            || self.dst_w != dst_w
            || self.dst_h != dst_h
        {
            if !self.old_dst.is_null() {
                SelectObject(self.dst_dc, self.old_dst);
                self.old_dst = std::ptr::null_mut();
            }
            if !self.dst_bmp.is_null() {
                DeleteObject(self.dst_bmp);
                self.dst_bmp = std::ptr::null_mut();
            }
            self.dib_bits = std::ptr::null_mut();
            let bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: dst_w,
                    biHeight: -dst_h, // Negative height = top-down row order matching HTML Canvas ImageData
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB,
                    biSizeImage: 0,
                    biXPelsPerMeter: 0,
                    biYPelsPerMeter: 0,
                    biClrUsed: 0,
                    biClrImportant: 0,
                },
                bmiColors: [std::mem::zeroed()],
            };
            let mut dib_bits: *mut std::ffi::c_void = std::ptr::null_mut();
            let bmp = CreateDIBSection(
                self.dst_dc,
                &bmi,
                DIB_RGB_COLORS,
                &mut dib_bits,
                std::ptr::null_mut(),
                0,
            );
            if bmp.is_null() || dib_bits.is_null() {
                if !bmp.is_null() {
                    DeleteObject(bmp);
                }
                return Err("CreateDIBSection failed".to_string());
            }
            self.old_dst = SelectObject(self.dst_dc, bmp);
            self.dst_bmp = bmp;
            self.dib_bits = dib_bits;
            self.dst_w = dst_w;
            self.dst_h = dst_h;
        }
        Ok(())
    }
}

/// Capture the native hardware `EpilodMpvSurface` window via `PrintWindow(PW_RENDERFULLCONTENT)`
/// and downsample via GDI HALFTONE StretchBlt into `[u16 LE width, u16 LE height, RGBA...]`.
/// Runs off the UI thread while holding `scratch_slot` so teardown synchronizes cleanly
/// before destroying the HWND and frees cached GDI bitmaps.
pub fn capture_child_backdrop_rgba(
    hwnd: isize,
    max_width: i32,
    max_height: i32,
    closing: &AtomicBool,
    scratch_slot: &Mutex<Option<BackdropCaptureScratch>>,
) -> Result<Vec<u8>, String> {
    if hwnd == 0 || closing.load(Ordering::Acquire) {
        return Ok(Vec::new());
    }
    const PW_RENDERFULLCONTENT: u32 = 2;

    let mut scratch_guard = scratch_slot.lock().unwrap_or_else(|e| e.into_inner());
    if closing.load(Ordering::Acquire) {
        return Ok(Vec::new());
    }

    unsafe {
        let hwnd_ptr = hwnd as HWND;
        if IsWindow(hwnd_ptr) == 0 || IsWindowVisible(hwnd_ptr) == 0 {
            return Ok(Vec::new());
        }
        if closing.load(Ordering::Acquire) {
            return Ok(Vec::new());
        }

        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        if GetClientRect(hwnd_ptr, &mut rect) == 0 {
            return Ok(Vec::new());
        }
        let src_w = rect.right - rect.left;
        let src_h = rect.bottom - rect.top;
        if src_w < 8 || src_h < 8 {
            return Ok(Vec::new());
        }

        let dst_w = max_width.clamp(64, 480).min(src_w);
        let dst_h = max_height.clamp(36, 270).min(src_h);

        let screen_dc = GetDC(std::ptr::null_mut());
        if screen_dc.is_null() {
            return Err("GetDC failed".to_string());
        }
        let _screen_guard = ScopedScreenDc(screen_dc);

        let scratch = scratch_guard.get_or_insert_with(|| BackdropCaptureScratch {
            full_dc: std::ptr::null_mut(),
            dst_dc: std::ptr::null_mut(),
            full_bmp: std::ptr::null_mut(),
            dst_bmp: std::ptr::null_mut(),
            old_full: std::ptr::null_mut(),
            old_dst: std::ptr::null_mut(),
            dib_bits: std::ptr::null_mut(),
            src_w: 0,
            src_h: 0,
            dst_w: 0,
            dst_h: 0,
        });
        scratch.ensure_buffers(screen_dc, src_w, src_h, dst_w, dst_h)?;

        let pw_ok = PrintWindow(hwnd_ptr, scratch.full_dc, PW_RENDERFULLCONTENT);
        let mut out = Vec::new();

        if pw_ok != 0 && !closing.load(Ordering::Acquire) {
            SetStretchBltMode(scratch.dst_dc, HALFTONE);
            SetBrushOrgEx(scratch.dst_dc, 0, 0, std::ptr::null_mut());
            let blt_ok = StretchBlt(
                scratch.dst_dc,
                0,
                0,
                dst_w,
                dst_h,
                scratch.full_dc,
                0,
                0,
                src_w,
                src_h,
                SRCCOPY,
            );
            if blt_ok != 0 {
                let px_count = (dst_w as usize) * (dst_h as usize);
                let src_slice =
                    std::slice::from_raw_parts(scratch.dib_bits as *const u8, px_count * 4);
                out.resize(4 + px_count * 4, 0);
                let w_bytes = (dst_w as u16).to_le_bytes();
                let h_bytes = (dst_h as u16).to_le_bytes();
                out[0] = w_bytes[0];
                out[1] = w_bytes[1];
                out[2] = h_bytes[0];
                out[3] = h_bytes[1];
                let mut max_channel = 0u8;
                for i in 0..px_count {
                    let s = i * 4;
                    let d = 4 + s;
                    let r = src_slice[s + 2];
                    let g = src_slice[s + 1];
                    let b = src_slice[s];
                    max_channel = max_channel.max(r).max(g).max(b);
                    // GDI 32bpp DIB is BGRA; force opaque alpha so Canvas composite sees solid pixels.
                    out[d] = r;
                    out[d + 1] = g;
                    out[d + 2] = b;
                    out[d + 3] = 255;
                }
                if max_channel <= 2 {
                    out.clear();
                }
            }
        }

        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicIsize;

    #[test]
    fn deliver_or_cleanup_hwnd_destroys_late_hwnd_when_receiver_timed_out() {
        let (tx, rx) = mpsc::sync_channel::<Result<isize, String>>(1);
        drop(rx); // Simulate caller timeout dropping receiver

        let destroyed = AtomicIsize::new(0);
        deliver_or_cleanup_hwnd(&tx, Ok(0x1234), |hwnd| {
            destroyed.store(hwnd, Ordering::SeqCst);
        });
        assert_eq!(destroyed.load(Ordering::SeqCst), 0x1234);

        // Normal path delivers without calling cleanup
        let (tx2, rx2) = mpsc::sync_channel::<Result<isize, String>>(1);
        let destroyed2 = AtomicIsize::new(0);
        deliver_or_cleanup_hwnd(&tx2, Ok(0x5678), |hwnd| {
            destroyed2.store(hwnd, Ordering::SeqCst);
        });
        assert_eq!(destroyed2.load(Ordering::SeqCst), 0);
        assert_eq!(rx2.recv().unwrap().unwrap(), 0x5678);
    }
}
