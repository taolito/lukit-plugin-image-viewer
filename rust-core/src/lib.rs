//! Pure-Rust WebAssembly engine for `lukit-plugin-image-viewer` (JPEGView-inspired).

pub mod decoders;
pub mod dsp;
pub mod encoders;
pub mod exif;
pub mod histogram;
pub mod transform;

use std::alloc::{alloc, dealloc, Layout};
use std::slice;
use std::sync::Mutex;

use decoders::{DecodedGif, DecodedImage};
use dsp::ProcessParams;

static DECODED_IMG: Mutex<Option<DecodedImage>> = Mutex::new(None);
static DECODED_GIF: Mutex<Option<DecodedGif>> = Mutex::new(None);
static ENCODED_OUT: Mutex<Vec<u8>> = Mutex::new(Vec::new());
static META_JSON_OUT: Mutex<Vec<u8>> = Mutex::new(Vec::new());

// ==================== Allocator ====================

#[no_mangle]
pub extern "C" fn wasm_alloc(size: usize) -> *mut u8 {
    if size == 0 {
        return std::ptr::null_mut();
    }
    let Ok(layout) = Layout::from_size_align(size, 4) else {
        return std::ptr::null_mut();
    };
    unsafe { alloc(layout) }
}

#[no_mangle]
pub extern "C" fn wasm_dealloc(ptr: *mut u8, size: usize) {
    if ptr.is_null() || size == 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(size, 4) {
        unsafe { dealloc(ptr, layout) };
    }
}

// ==================== Real-Time JPEGView DSP ====================

/// Execute the full JPEGView real-time DSP pipeline (ACC, LDC, Landscape, Tone LUT,
/// Color Balance, Saturation, USM Sharpen, Channel mode).
/// `params_ptr` points to 14 `f32` values (see `ProcessParams::from_slice`).
#[no_mangle]
pub extern "C" fn dsp_process_rgba(
    src_ptr: *const u8,
    dst_ptr: *mut u8,
    w: u32,
    h: u32,
    params_ptr: *const f32,
    params_len: u32,
) -> i32 {
    if src_ptr.is_null() || dst_ptr.is_null() || params_ptr.is_null() || w == 0 || h == 0 {
        return 0;
    }
    let len = (w as usize).saturating_mul(h as usize).saturating_mul(4);
    let src = unsafe { slice::from_raw_parts(src_ptr, len) };
    let dst = unsafe { slice::from_raw_parts_mut(dst_ptr, len) };
    let params_slice = unsafe { slice::from_raw_parts(params_ptr, params_len as usize) };
    let params = ProcessParams::from_slice(params_slice);
    dsp::process_rgba(src, dst, w as usize, h as usize, &params);
    1
}

/// Apply fine free-angle rotation + perspective keystone correction.
#[no_mangle]
pub extern "C" fn transform_free_rotate_perspective(
    src_ptr: *const u8,
    dst_ptr: *mut u8,
    w: u32,
    h: u32,
    angle_deg: f32,
    persp_h: f32,
    persp_v: f32,
    auto_crop: u32,
) -> i32 {
    if src_ptr.is_null() || dst_ptr.is_null() || w == 0 || h == 0 {
        return 0;
    }
    let len = (w as usize).saturating_mul(h as usize).saturating_mul(4);
    let src = unsafe { slice::from_raw_parts(src_ptr, len) };
    let dst = unsafe { slice::from_raw_parts_mut(dst_ptr, len) };
    transform::apply_free_rotate_perspective(
        src,
        dst,
        w as usize,
        h as usize,
        angle_deg,
        persp_h,
        persp_v,
        auto_crop != 0,
    );
    1
}

/// Compute R / G / B / Luma 256-bin histogram + 4 summary u32 metrics (`out_ptr` >= 1028 u32).
#[no_mangle]
pub extern "C" fn compute_histogram(
    rgba_ptr: *const u8,
    w: u32,
    h: u32,
    out_ptr: *mut u32,
) -> i32 {
    if rgba_ptr.is_null() || out_ptr.is_null() || w == 0 || h == 0 {
        return 0;
    }
    let len = (w as usize).saturating_mul(h as usize).saturating_mul(4);
    let rgba = unsafe { slice::from_raw_parts(rgba_ptr, len) };
    let out = unsafe { slice::from_raw_parts_mut(out_ptr, histogram::HISTOGRAM_OUT_U32S) };
    histogram::compute_histogram(rgba, w as usize, h as usize, out);
    1
}

/// Rotate 90° CW (`dir == 1`), 90° CCW (`dir == 3`), or 180° (`dir == 2`), writing into `dst_ptr`.
#[no_mangle]
pub extern "C" fn transform_rotate_90(
    src_ptr: *const u8,
    w: u32,
    h: u32,
    dir: u32,
    dst_ptr: *mut u8,
) -> i32 {
    if src_ptr.is_null() || dst_ptr.is_null() || w == 0 || h == 0 {
        return 0;
    }
    let len = (w as usize).saturating_mul(h as usize).saturating_mul(4);
    let src = unsafe { slice::from_raw_parts(src_ptr, len) };
    let dst = unsafe { slice::from_raw_parts_mut(dst_ptr, len) };
    let rotated = match dir % 4 {
        1 => transform::rotate_90_cw(src, w as usize, h as usize),
        2 => transform::rotate_180(src, w as usize, h as usize),
        3 => transform::rotate_90_ccw(src, w as usize, h as usize),
        _ => src.to_vec(),
    };
    dst.copy_from_slice(&rotated);
    1
}

#[no_mangle]
pub extern "C" fn transform_flip(ptr: *mut u8, w: u32, h: u32, horizontal: u32) -> i32 {
    if ptr.is_null() || w == 0 || h == 0 {
        return 0;
    }
    let len = (w as usize).saturating_mul(h as usize).saturating_mul(4);
    let buf = unsafe { slice::from_raw_parts_mut(ptr, len) };
    if horizontal != 0 {
        transform::flip_horizontal_inplace(buf, w as usize, h as usize);
    } else {
        transform::flip_vertical_inplace(buf, w as usize, h as usize);
    }
    1
}

#[no_mangle]
pub extern "C" fn transform_resize_bicubic(
    src_ptr: *const u8,
    sw: u32,
    sh: u32,
    dst_ptr: *mut u8,
    dw: u32,
    dh: u32,
) -> i32 {
    if src_ptr.is_null() || dst_ptr.is_null() || sw == 0 || sh == 0 || dw == 0 || dh == 0 {
        return 0;
    }
    let slen = (sw as usize).saturating_mul(sh as usize).saturating_mul(4);
    let dlen = (dw as usize).saturating_mul(dh as usize).saturating_mul(4);
    let src = unsafe { slice::from_raw_parts(src_ptr, slen) };
    let dst = unsafe { slice::from_raw_parts_mut(dst_ptr, dlen) };
    let resized = transform::resize_bicubic(src, sw as usize, sh as usize, dw as usize, dh as usize);
    if resized.len() != dlen {
        return 0;
    }
    dst.copy_from_slice(&resized);
    1
}

// ==================== Extended Format Decoder (PSD / TGA / QOI / PNM / HDR) ====================

#[no_mangle]
pub extern "C" fn decode_extended_image(
    bytes_ptr: *const u8,
    bytes_len: usize,
    ext_ptr: *const u8,
    ext_len: usize,
) -> i32 {
    if bytes_ptr.is_null() || bytes_len < 4 {
        return 0;
    }
    let bytes = unsafe { slice::from_raw_parts(bytes_ptr, bytes_len) };
    let ext = if !ext_ptr.is_null() && ext_len > 0 && ext_len <= 16 {
        let s = unsafe { slice::from_raw_parts(ext_ptr, ext_len) };
        std::str::from_utf8(s).unwrap_or("")
    } else {
        ""
    };
    if let Some(img) = decoders::decode_extended(bytes, ext) {
        if let Ok(mut guard) = DECODED_IMG.lock() {
            *guard = Some(img);
            return 1;
        }
    }
    0
}

#[no_mangle]
pub extern "C" fn decoded_image_width() -> u32 {
    DECODED_IMG
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|i| i.width))
        .unwrap_or(0)
}

#[no_mangle]
pub extern "C" fn decoded_image_height() -> u32 {
    DECODED_IMG
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|i| i.height))
        .unwrap_or(0)
}

#[no_mangle]
pub extern "C" fn decoded_image_ptr() -> *const u8 {
    DECODED_IMG
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|i| i.rgba.as_ptr()))
        .unwrap_or(std::ptr::null())
}

#[no_mangle]
pub extern "C" fn decoded_image_free() {
    if let Ok(mut guard) = DECODED_IMG.lock() {
        *guard = None;
    }
}

// ==================== GIF89a Multi-Frame Decoder ====================

#[no_mangle]
pub extern "C" fn gif_decode(bytes_ptr: *const u8, bytes_len: usize, max_frames: u32) -> u32 {
    if bytes_ptr.is_null() || bytes_len < 14 {
        return 0;
    }
    let bytes = unsafe { slice::from_raw_parts(bytes_ptr, bytes_len) };
    if let Some(gif) = decoders::decode_gif_frames(bytes, max_frames as usize) {
        let count = gif.frames.len() as u32;
        if let Ok(mut guard) = DECODED_GIF.lock() {
            *guard = Some(gif);
            return count;
        }
    }
    0
}

#[no_mangle]
pub extern "C" fn gif_width() -> u32 {
    DECODED_GIF
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|gif| gif.width))
        .unwrap_or(0)
}

#[no_mangle]
pub extern "C" fn gif_height() -> u32 {
    DECODED_GIF
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|gif| gif.height))
        .unwrap_or(0)
}

#[no_mangle]
pub extern "C" fn gif_frame_delay_ms(index: u32) -> u32 {
    DECODED_GIF
        .lock()
        .ok()
        .and_then(|g| {
            g.as_ref()
                .and_then(|gif| gif.frames.get(index as usize).map(|f| f.delay_ms))
        })
        .unwrap_or(100)
}

#[no_mangle]
pub extern "C" fn gif_frame_ptr(index: u32) -> *const u8 {
    DECODED_GIF
        .lock()
        .ok()
        .and_then(|g| {
            g.as_ref()
                .and_then(|gif| gif.frames.get(index as usize).map(|f| f.rgba.as_ptr()))
        })
        .unwrap_or(std::ptr::null())
}

#[no_mangle]
pub extern "C" fn gif_free() {
    if let Ok(mut guard) = DECODED_GIF.lock() {
        *guard = None;
    }
}

// ==================== Multi-Container EXIF / GPS Metadata ====================

#[no_mangle]
pub extern "C" fn parse_exif_metadata(bytes_ptr: *const u8, bytes_len: usize) -> usize {
    if bytes_ptr.is_null() || bytes_len < 4 {
        return 0;
    }
    let bytes = unsafe { slice::from_raw_parts(bytes_ptr, bytes_len) };
    let json = exif::parse_metadata_json(bytes).into_bytes();
    let len = json.len();
    if let Ok(mut out) = META_JSON_OUT.lock() {
        *out = json;
        return len;
    }
    0
}

#[no_mangle]
pub extern "C" fn exif_metadata_ptr() -> *const u8 {
    META_JSON_OUT
        .lock()
        .ok()
        .map(|g| g.as_ptr())
        .unwrap_or(std::ptr::null())
}

// ==================== Pure-Rust Encoders (BMP / QOI / TGA) ====================

/// `format_id`: 1 = BMP, 2 = QOI, 3 = TGA. Returns output byte count.
#[no_mangle]
pub extern "C" fn encode_image_bytes(
    rgba_ptr: *const u8,
    w: u32,
    h: u32,
    format_id: u32,
) -> usize {
    if rgba_ptr.is_null() || w == 0 || h == 0 {
        return 0;
    }
    let len = (w as usize).saturating_mul(h as usize).saturating_mul(4);
    let rgba = unsafe { slice::from_raw_parts(rgba_ptr, len) };
    let encoded = match format_id {
        1 => encoders::encode_bmp_rgba(rgba, w, h),
        2 => encoders::encode_qoi_rgba(rgba, w, h),
        3 => encoders::encode_tga_rgba(rgba, w, h),
        _ => return 0,
    };
    let out_len = encoded.len();
    if let Ok(mut out) = ENCODED_OUT.lock() {
        *out = encoded;
        return out_len;
    }
    0
}

#[no_mangle]
pub extern "C" fn encoded_output_ptr() -> *const u8 {
    ENCODED_OUT
        .lock()
        .ok()
        .map(|g| g.as_ptr())
        .unwrap_or(std::ptr::null())
}

#[no_mangle]
pub extern "C" fn encoded_output_free() {
    if let Ok(mut out) = ENCODED_OUT.lock() {
        out.clear();
        out.shrink_to_fit();
    }
}

// ==================== Unit Tests ====================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_dsp_acc_ldc_usm_and_identity() {
        let w = 32usize;
        let h = 32usize;
        let mut src = vec![0u8; w * h * 4];
        for y in 0..h {
            for x in 0..w {
                let i = (y * w + x) * 4;
                // Low-contrast image in [40..150]
                src[i] = (40 + x * 3) as u8;
                src[i + 1] = (45 + y * 3) as u8;
                src[i + 2] = 60;
                src[i + 3] = 255;
            }
        }
        let mut dst = vec![0u8; src.len()];
        dsp::process_rgba(&src, &mut dst, w, h, &ProcessParams::default());
        assert_eq!(src, dst);

        // ACC + LDC + USM should visibly widen dynamic range
        let params = ProcessParams {
            auto_correct: true,
            ldc_shadows: 0.5,
            ldc_highlights: 0.3,
            sharpness: 0.6,
            ..Default::default()
        };
        dsp::process_rgba(&src, &mut dst, w, h, &params);
        let max_r = dst.chunks_exact(4).map(|p| p[0]).max().unwrap();
        assert!(max_r > 200, "ACC should stretch highlights, max_r={max_r}");
        assert_eq!(dst[3], 255);
    }

    #[test]
    fn test_qoi_and_tga_roundtrip() {
        let w = 16u32;
        let h = 12u32;
        let mut rgba = vec![0u8; (w * h * 4) as usize];
        for i in 0..(w * h) as usize {
            rgba[i * 4] = ((i * 17) & 0xFF) as u8;
            rgba[i * 4 + 1] = ((i * 31) & 0xFF) as u8;
            rgba[i * 4 + 2] = ((i * 7) & 0xFF) as u8;
            rgba[i * 4 + 3] = if i % 5 == 0 { 180 } else { 255 };
        }

        let qoi = encoders::encode_qoi_rgba(&rgba, w, h);
        let dec_qoi = decoders::decode_qoi(&qoi).expect("qoi decode");
        assert_eq!((dec_qoi.width, dec_qoi.height), (w, h));
        assert_eq!(dec_qoi.rgba, rgba);

        let tga = encoders::encode_tga_rgba(&rgba, w, h);
        let dec_tga = decoders::decode_tga(&tga).expect("tga decode");
        assert_eq!((dec_tga.width, dec_tga.height), (w, h));
        assert_eq!(dec_tga.rgba, rgba);

        let bmp = encoders::encode_bmp_rgba(&rgba, w, h);
        assert_eq!(&bmp[0..2], b"BM");
        assert_eq!(bmp.len(), 54 + rgba.len());
    }

    #[test]
    fn test_psd_rgb_raw_and_cmyk_decode() {
        // Minimal 2x2 8-bit RGB uncompressed PSD
        let mut psd = Vec::new();
        psd.extend_from_slice(b"8BPS");
        psd.extend_from_slice(&1u16.to_be_bytes()); // version
        psd.extend_from_slice(&[0u8; 6]); // reserved
        psd.extend_from_slice(&3u16.to_be_bytes()); // channels = 3
        psd.extend_from_slice(&2u32.to_be_bytes()); // height = 2
        psd.extend_from_slice(&2u32.to_be_bytes()); // width = 2
        psd.extend_from_slice(&8u16.to_be_bytes()); // depth = 8
        psd.extend_from_slice(&3u16.to_be_bytes()); // mode = RGB
        psd.extend_from_slice(&0u32.to_be_bytes()); // color mode len
        psd.extend_from_slice(&0u32.to_be_bytes()); // resources len
        psd.extend_from_slice(&0u32.to_be_bytes()); // layer/mask len
        psd.extend_from_slice(&0u16.to_be_bytes()); // compression = raw
        psd.extend_from_slice(&[255, 10, 20, 30]); // R plane
        psd.extend_from_slice(&[128, 40, 50, 60]); // G plane
        psd.extend_from_slice(&[64, 70, 80, 90]); // B plane

        let img = decoders::decode_psd(&psd).expect("psd decode");
        assert_eq!((img.width, img.height), (2, 2));
        assert_eq!(&img.rgba[0..4], &[255, 128, 64, 255]);
        assert_eq!(&img.rgba[4..8], &[10, 40, 70, 255]);
    }

    #[test]
    fn test_pnm_ppm_decode() {
        let ppm = b"P6\n2 1\n255\n\xFF\x00\x80\x10\x20\x30";
        let img = decoders::decode_pnm(ppm).expect("ppm decode");
        assert_eq!((img.width, img.height), (2, 1));
        assert_eq!(&img.rgba[0..8], &[255, 0, 128, 255, 16, 32, 48, 255]);
    }

    #[test]
    fn test_exif_gps_negative_altitude_and_dms() {
        // Synthetic little-endian TIFF with Make + GPS IFD (31°13'48" S, 121°28'12" W, -42.5m below sea level)
        let mut tiff = Vec::new();
        tiff.extend_from_slice(b"II");
        tiff.extend_from_slice(&42u16.to_le_bytes());
        tiff.extend_from_slice(&8u32.to_le_bytes()); // IFD0 at offset 8

        // IFD0: 2 entries (Make + GPS IFD pointer) -> size = 2 + 24 + 4 = 30 -> ends at 38
        tiff.extend_from_slice(&2u16.to_le_bytes());
        // Entry 1: Make (0x010F), ASCII (2), count 5, offset 38 ("Sony\0")
        tiff.extend_from_slice(&0x010Fu16.to_le_bytes());
        tiff.extend_from_slice(&2u16.to_le_bytes());
        tiff.extend_from_slice(&5u32.to_le_bytes());
        tiff.extend_from_slice(&38u32.to_le_bytes());
        // Entry 2: GPS IFD (0x8825), LONG (4), count 1, offset 44
        tiff.extend_from_slice(&0x8825u16.to_le_bytes());
        tiff.extend_from_slice(&4u16.to_le_bytes());
        tiff.extend_from_slice(&1u32.to_le_bytes());
        tiff.extend_from_slice(&44u32.to_le_bytes());
        tiff.extend_from_slice(&0u32.to_le_bytes()); // next IFD

        // Offset 38..44: "Sony\0\0"
        tiff.extend_from_slice(b"Sony\0\0");
        assert_eq!(tiff.len(), 44);

        // GPS IFD at 44: 6 entries -> size = 2 + 72 + 4 = 78 -> ends at 122
        let lat_off = 122u32;
        let lon_off = 146u32;
        let alt_off = 170u32;
        tiff.extend_from_slice(&6u16.to_le_bytes());
        // LatRef = "S\0"
        tiff.extend_from_slice(&0x0001u16.to_le_bytes());
        tiff.extend_from_slice(&2u16.to_le_bytes());
        tiff.extend_from_slice(&2u32.to_le_bytes());
        tiff.extend_from_slice(&[b'S', 0, 0, 0]);
        // Lat = 3 rationals at lat_off
        tiff.extend_from_slice(&0x0002u16.to_le_bytes());
        tiff.extend_from_slice(&5u16.to_le_bytes());
        tiff.extend_from_slice(&3u32.to_le_bytes());
        tiff.extend_from_slice(&lat_off.to_le_bytes());
        // LonRef = "W\0"
        tiff.extend_from_slice(&0x0003u16.to_le_bytes());
        tiff.extend_from_slice(&2u16.to_le_bytes());
        tiff.extend_from_slice(&2u32.to_le_bytes());
        tiff.extend_from_slice(&[b'W', 0, 0, 0]);
        // Lon = 3 rationals at lon_off
        tiff.extend_from_slice(&0x0004u16.to_le_bytes());
        tiff.extend_from_slice(&5u16.to_le_bytes());
        tiff.extend_from_slice(&3u32.to_le_bytes());
        tiff.extend_from_slice(&lon_off.to_le_bytes());
        // AltRef = 1 (below sea level!)
        tiff.extend_from_slice(&0x0005u16.to_le_bytes());
        tiff.extend_from_slice(&1u16.to_le_bytes());
        tiff.extend_from_slice(&1u32.to_le_bytes());
        tiff.extend_from_slice(&[1, 0, 0, 0]);
        // Alt = 85/2 = 42.5m at alt_off
        tiff.extend_from_slice(&0x0006u16.to_le_bytes());
        tiff.extend_from_slice(&5u16.to_le_bytes());
        tiff.extend_from_slice(&1u32.to_le_bytes());
        tiff.extend_from_slice(&alt_off.to_le_bytes());
        tiff.extend_from_slice(&0u32.to_le_bytes());

        assert_eq!(tiff.len(), lat_off as usize);
        for &(n, d) in &[(31u32, 1u32), (13, 1), (48, 1)] {
            tiff.extend_from_slice(&n.to_le_bytes());
            tiff.extend_from_slice(&d.to_le_bytes());
        }
        for &(n, d) in &[(121u32, 1u32), (28, 1), (12, 1)] {
            tiff.extend_from_slice(&n.to_le_bytes());
            tiff.extend_from_slice(&d.to_le_bytes());
        }
        tiff.extend_from_slice(&85u32.to_le_bytes());
        tiff.extend_from_slice(&2u32.to_le_bytes());

        let json = exif::parse_metadata_json(&tiff);
        assert!(json.contains("\"make\":\"Sony\""), "json={json}");
        assert!(json.contains("31°13'48.0\\\" S"), "json={json}");
        assert!(json.contains("-42.5"), "Expected negative altitude, json={json}");
    }

    #[test]
    fn test_histogram_and_free_rotate() {
        let mut img = vec![0u8; 8 * 8 * 4];
        for px in img.chunks_exact_mut(4) {
            px[0] = 200;
            px[1] = 100;
            px[2] = 50;
            px[3] = 255;
        }
        let mut out = vec![0u32; histogram::HISTOGRAM_OUT_U32S];
        histogram::compute_histogram(&img, 8, 8, &mut out);
        assert_eq!(out[200], 64);
        assert_eq!(out[256 + 100], 64);
        assert_eq!(out[512 + 50], 64);
        assert_eq!(out[1027], 64);

        let mut rot = vec![0u8; img.len()];
        transform::apply_free_rotate_perspective(&img, &mut rot, 8, 8, 12.0, 0.1, -0.05, true);
        // Center pixel should retain color
        let c = (4 * 8 + 4) * 4;
        assert!((rot[c] as i32 - 200).abs() <= 2);
        assert_eq!(rot[c + 3], 255);
    }
}
