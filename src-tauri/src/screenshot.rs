#![cfg(windows)]

use flate2::write::ZlibEncoder;
use flate2::Compression;
use std::io::Write;
use windows_sys::Win32::Foundation::{HWND, POINT, RECT};
use windows_sys::Win32::Graphics::Gdi::{
    BitBlt, ClientToScreen, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject,
    GetDC, GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    DIB_RGB_COLORS, HDC, RGBQUAD, SRCCOPY,
};
use windows_sys::Win32::UI::WindowsAndMessaging::GetClientRect;

extern "system" {
    fn PrintWindow(hwnd: HWND, hdc_blt: HDC, n_flags: u32) -> i32;
}

const PW_CLIENTONLY: u32 = 0x0000_0001;
const PW_RENDERFULLCONTENT: u32 = 0x0000_0002;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedWindowScreenshot {
    pub data_url: String,
    pub width: u32,
    pub height: u32,
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &b in bytes {
        crc ^= b as u32;
        for _ in 0..8 {
            if crc & 1 != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

fn write_png_chunk(out: &mut Vec<u8>, chunk_type: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(chunk_type);
    out.extend_from_slice(data);
    let mut crc_input = Vec::with_capacity(4 + data.len());
    crc_input.extend_from_slice(chunk_type);
    crc_input.extend_from_slice(data);
    out.extend_from_slice(&crc32(&crc_input).to_be_bytes());
}

fn encode_rgba_png(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>, String> {
    let stride = (width as usize) * 4;
    let mut raw = Vec::with_capacity((stride + 1) * (height as usize));
    for y in 0..(height as usize) {
        raw.push(0); // Filter type 0 (None)
        let row_start = y * stride;
        raw.extend_from_slice(&rgba[row_start..row_start + stride]);
    }
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::fast());
    encoder
        .write_all(&raw)
        .map_err(|e| format!("PNG compress failed: {e}"))?;
    let idat = encoder
        .finish()
        .map_err(|e| format!("PNG finish failed: {e}"))?;

    let mut png = Vec::with_capacity(64 + idat.len());
    png.extend_from_slice(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]);
    let mut ihdr = [0u8; 13];
    ihdr[0..4].copy_from_slice(&width.to_be_bytes());
    ihdr[4..8].copy_from_slice(&height.to_be_bytes());
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    write_png_chunk(&mut png, b"IHDR", &ihdr);
    write_png_chunk(&mut png, b"IDAT", &idat);
    write_png_chunk(&mut png, b"IEND", &[]);
    Ok(png)
}

fn base64_encode(input: &[u8]) -> String {
    const ALPHA: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as usize;
        let b1 = if chunk.len() > 1 {
            chunk[1] as usize
        } else {
            0
        };
        let b2 = if chunk.len() > 2 {
            chunk[2] as usize
        } else {
            0
        };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(ALPHA[(triple >> 18) & 0x3F] as char);
        out.push(ALPHA[(triple >> 12) & 0x3F] as char);
        out.push(if chunk.len() > 1 {
            ALPHA[(triple >> 6) & 0x3F] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            ALPHA[triple & 0x3F] as char
        } else {
            '='
        });
    }
    out
}

pub fn capture_hwnd_png_data_url(hwnd_raw: isize) -> Result<CapturedWindowScreenshot, String> {
    if hwnd_raw == 0 {
        return Err("Invalid window handle".to_string());
    }
    let hwnd = hwnd_raw as HWND;
    let mut client = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    let mut origin = POINT { x: 0, y: 0 };
    unsafe {
        if GetClientRect(hwnd, &mut client) == 0 {
            return Err("GetClientRect failed".to_string());
        }
        if ClientToScreen(hwnd, &mut origin) == 0 {
            return Err("ClientToScreen failed".to_string());
        }
    }
    let w = (client.right - client.left).max(0) as u32;
    let h = (client.bottom - client.top).max(0) as u32;
    if w < 16 || h < 16 || w > 7680 || h > 4320 {
        return Err("Window dimensions out of bounds for screenshot".to_string());
    }

    let (rgba, width, height) = unsafe {
        let screen_dc = GetDC(std::ptr::null_mut());
        if screen_dc.is_null() {
            return Err("GetDC failed".to_string());
        }
        let mem_dc = CreateCompatibleDC(screen_dc);
        if mem_dc.is_null() {
            ReleaseDC(std::ptr::null_mut(), screen_dc);
            return Err("CreateCompatibleDC failed".to_string());
        }
        let bitmap = CreateCompatibleBitmap(screen_dc, w as i32, h as i32);
        if bitmap.is_null() {
            DeleteDC(mem_dc);
            ReleaseDC(std::ptr::null_mut(), screen_dc);
            return Err("CreateCompatibleBitmap failed".to_string());
        }
        let old_obj = SelectObject(mem_dc, bitmap);

        let mut bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w as i32,
                biHeight: -(h as i32), // top-down DIB
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                biSizeImage: 0,
                biXPelsPerMeter: 0,
                biYPelsPerMeter: 0,
                biClrUsed: 0,
                biClrImportant: 0,
            },
            bmiColors: [RGBQUAD {
                rgbBlue: 0,
                rgbGreen: 0,
                rgbRed: 0,
                rgbReserved: 0,
            }; 1],
        };
        let mut bgra = vec![0u8; (w as usize) * (h as usize) * 4];

        // Attempt BitBlt from the screen DC first when the window is visible so
        // native mpv video overlays and WebView2 UI composite accurately together.
        let blitted = BitBlt(
            mem_dc, 0, 0, w as i32, h as i32, screen_dc, origin.x, origin.y, SRCCOPY,
        ) != 0;

        let mut lines = if blitted {
            GetDIBits(
                mem_dc,
                bitmap,
                0,
                h,
                bgra.as_mut_ptr() as *mut _,
                &mut bmi,
                DIB_RGB_COLORS,
            )
        } else {
            0
        };

        let has_non_black_sample = lines > 0
            && bgra
                .as_chunks::<4>()
                .0
                .iter()
                .step_by(64)
                .any(|px| px[0] != 0 || px[1] != 0 || px[2] != 0);

        // Fall back to PrintWindow if BitBlt failed or produced an all-black frame
        // (for example, occluded/offscreen window).
        if !has_non_black_sample {
            let printed = PrintWindow(hwnd, mem_dc, PW_CLIENTONLY | PW_RENDERFULLCONTENT) != 0;
            if printed {
                let pw_lines = GetDIBits(
                    mem_dc,
                    bitmap,
                    0,
                    h,
                    bgra.as_mut_ptr() as *mut _,
                    &mut bmi,
                    DIB_RGB_COLORS,
                );
                if pw_lines > 0 {
                    lines = pw_lines;
                }
            }
        }

        SelectObject(mem_dc, old_obj);
        DeleteObject(bitmap);
        DeleteDC(mem_dc);
        ReleaseDC(std::ptr::null_mut(), screen_dc);

        if lines == 0 {
            return Err("GetDIBits returned 0 lines".to_string());
        }

        // Convert BGRA -> opaque RGBA
        for px in bgra.as_chunks_mut::<4>().0 {
            px.swap(0, 2);
            px[3] = 255;
        }
        (bgra, w, h)
    };

    let png = encode_rgba_png(&rgba, width, height)?;
    let b64 = base64_encode(&png);
    Ok(CapturedWindowScreenshot {
        data_url: format!("data:image/png;base64,{b64}"),
        width,
        height,
    })
}
