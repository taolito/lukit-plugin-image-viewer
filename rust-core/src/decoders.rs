//! Pure-Rust extended image decoders for formats beyond standard browser native decoding,
//! plus a full multi-frame GIF87a/GIF89a decoder for frame-stepping & speed control:
//! - PSD (Adobe Photoshop 8-bit: Grayscale / RGB / RGBA / CMYK / Multichannel, Raw & PackBits RLE)
//! - TGA (Truevision Targa: Uncompressed & RLE, 8 / 15 / 16 / 24 / 32-bit, all origins)
//! - QOI (Quite OK Image)
//! - PNM / PPM / PGM / PBM (P1..P6 ASCII & Binary)
//! - HDR (Radiance RGBE with Reinhard tone mapping)
//! - GIF87a / GIF89a multi-frame LZW + disposal + transparency decoder

const MAX_DIM: u32 = 16_384;
const MAX_PIXELS: usize = 64 * 1024 * 1024;

pub struct DecodedImage {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

pub struct GifFrame {
    pub delay_ms: u32,
    pub rgba: Vec<u8>,
}

pub struct DecodedGif {
    pub width: u32,
    pub height: u32,
    pub frames: Vec<GifFrame>,
}

fn validate_dims(w: u32, h: u32) -> bool {
    if w == 0 || h == 0 || w > MAX_DIM || h > MAX_DIM {
        return false;
    }
    (w as usize)
        .checked_mul(h as usize)
        .map(|px| px <= MAX_PIXELS)
        .unwrap_or(false)
}

/// Auto-detect and decode extended formats (PSD / QOI / HDR / PNM / TGA) into RGBA8.
pub fn decode_extended(bytes: &[u8], hint_ext: &str) -> Option<DecodedImage> {
    if bytes.len() < 4 {
        return None;
    }
    if bytes.starts_with(b"8BPS") {
        return decode_psd(bytes);
    }
    if bytes.starts_with(b"qoif") {
        return decode_qoi(bytes);
    }
    if bytes.starts_with(b"#?RADIANCE") || bytes.starts_with(b"#?RGBE") {
        return decode_hdr(bytes);
    }
    if bytes[0] == b'P' && matches!(bytes[1], b'1'..=b'6') && bytes[2].is_ascii_whitespace() {
        return decode_pnm(bytes);
    }
    if hint_ext.eq_ignore_ascii_case("tga") || looks_like_tga(bytes) {
        return decode_tga(bytes);
    }
    None
}

// ==================== PSD (8-bit Composite Image) ====================

fn read_be_u16(b: &[u8], off: usize) -> Option<u16> {
    let s = b.get(off..off + 2)?;
    Some(u16::from_be_bytes([s[0], s[1]]))
}

fn read_be_u32(b: &[u8], off: usize) -> Option<u32> {
    let s = b.get(off..off + 4)?;
    Some(u32::from_be_bytes([s[0], s[1], s[2], s[3]]))
}

fn decode_packbits_row(src: &[u8], dst: &mut [u8]) {
    let mut si = 0usize;
    let mut di = 0usize;
    while si < src.len() && di < dst.len() {
        let n = src[si] as i8;
        si += 1;
        if n >= 0 {
            let count = (n as usize) + 1;
            let take = count.min(src.len() - si).min(dst.len() - di);
            dst[di..di + take].copy_from_slice(&src[si..si + take]);
            si += count.min(src.len() - si);
            di += take;
        } else if n != -128 {
            let count = ((-n) as usize) + 1;
            if si >= src.len() {
                break;
            }
            let val = src[si];
            si += 1;
            let take = count.min(dst.len() - di);
            dst[di..di + take].fill(val);
            di += take;
        }
    }
}

pub fn decode_psd(bytes: &[u8]) -> Option<DecodedImage> {
    if bytes.len() < 26 || &bytes[0..4] != b"8BPS" {
        return None;
    }
    let version = read_be_u16(bytes, 4)?;
    if version != 1 {
        return None; // Standard PSD v1
    }
    let channels = read_be_u16(bytes, 12)? as usize;
    let height = read_be_u32(bytes, 14)?;
    let width = read_be_u32(bytes, 18)?;
    let depth = read_be_u16(bytes, 22)?;
    let color_mode = read_be_u16(bytes, 24)?; // 1=Gray, 3=RGB, 4=CMYK, 7=Multichannel, 8=Duotone, 9=Lab

    if !validate_dims(width, height) || depth != 8 || channels == 0 || channels > 56 {
        return None;
    }

    let mut pos = 26usize;
    // Color Mode Data section
    let color_len = read_be_u32(bytes, pos)? as usize;
    pos = pos.checked_add(4)?.checked_add(color_len)?;
    // Image Resources section
    let res_len = read_be_u32(bytes, pos)? as usize;
    pos = pos.checked_add(4)?.checked_add(res_len)?;
    // Layer and Mask Information section
    let layer_len = read_be_u32(bytes, pos)? as usize;
    pos = pos.checked_add(4)?.checked_add(layer_len)?;

    let compression = read_be_u16(bytes, pos)?;
    pos += 2;

    let w = width as usize;
    let h = height as usize;
    let plane_size = w.checked_mul(h)?;
    let needed_planes = channels.min(5);
    let mut planes = vec![vec![0u8; plane_size]; needed_planes];

    match compression {
        0 => {
            // Raw uncompressed planar data
            for ch in 0..needed_planes {
                let end = pos.checked_add(plane_size)?;
                if end > bytes.len() {
                    return None;
                }
                planes[ch].copy_from_slice(&bytes[pos..end]);
                pos = end;
            }
        }
        1 => {
            // PackBits RLE: row byte counts table for all channels*height first
            let total_rows = channels.checked_mul(h)?;
            let table_bytes = total_rows.checked_mul(2)?;
            let mut row_lens = Vec::with_capacity(total_rows);
            if pos.checked_add(table_bytes)? > bytes.len() {
                return None;
            }
            for r in 0..total_rows {
                row_lens.push(read_be_u16(bytes, pos + r * 2)? as usize);
            }
            pos += table_bytes;

            for ch in 0..channels {
                for y in 0..h {
                    let rlen = row_lens[ch * h + y];
                    let end = pos.checked_add(rlen)?;
                    if end > bytes.len() {
                        return None;
                    }
                    if ch < needed_planes {
                        decode_packbits_row(&bytes[pos..end], &mut planes[ch][y * w..(y + 1) * w]);
                    }
                    pos = end;
                }
            }
        }
        _ => return None,
    }

    let mut rgba = vec![255u8; plane_size * 4];
    match color_mode {
        1 | 8 => {
            // Grayscale / Duotone
            let has_alpha = needed_planes >= 2;
            for i in 0..plane_size {
                let g = planes[0][i];
                let o = i * 4;
                rgba[o] = g;
                rgba[o + 1] = g;
                rgba[o + 2] = g;
                rgba[o + 3] = if has_alpha { planes[1][i] } else { 255 };
            }
        }
        3 => {
            // RGB (+ optional alpha)
            if needed_planes < 3 {
                return None;
            }
            let has_alpha = needed_planes >= 4;
            for i in 0..plane_size {
                let o = i * 4;
                rgba[o] = planes[0][i];
                rgba[o + 1] = planes[1][i];
                rgba[o + 2] = planes[2][i];
                rgba[o + 3] = if has_alpha { planes[3][i] } else { 255 };
            }
        }
        4 => {
            // CMYK (Photoshop stores inverted CMYK: 255 = 0% ink, 0 = 100% ink)
            if needed_planes < 4 {
                return None;
            }
            let has_alpha = needed_planes >= 5;
            for i in 0..plane_size {
                let c = planes[0][i] as u32;
                let m = planes[1][i] as u32;
                let y = planes[2][i] as u32;
                let k = planes[3][i] as u32;
                let o = i * 4;
                rgba[o] = ((c * k) / 255) as u8;
                rgba[o + 1] = ((m * k) / 255) as u8;
                rgba[o + 2] = ((y * k) / 255) as u8;
                rgba[o + 3] = if has_alpha { planes[4][i] } else { 255 };
            }
        }
        9 if needed_planes >= 3 => {
            // CIE Lab (8-bit PSD encoding: L* = p0*100/255, a* = p1-128, b* = p2-128)
            let has_alpha = needed_planes >= 4;
            for i in 0..plane_size {
                let l = planes[0][i] as f32 * (100.0 / 255.0);
                let a = planes[1][i] as f32 - 128.0;
                let b = planes[2][i] as f32 - 128.0;
                let fy = (l + 16.0) / 116.0;
                let fx = a / 500.0 + fy;
                let fz = fy - b / 200.0;
                let f_inv = |t: f32| {
                    if t > 0.206893 {
                        t * t * t
                    } else {
                        (t - 16.0 / 116.0) / 7.787
                    }
                };
                let x = 0.95047 * f_inv(fx);
                let y = f_inv(fy);
                let z = 1.08883 * f_inv(fz);
                let to_srgb = |c: f32| -> u8 {
                    let lin = c.clamp(0.0, 1.0);
                    let s = if lin <= 0.0031308 {
                        12.92 * lin
                    } else {
                        1.055 * lin.powf(1.0 / 2.4) - 0.055
                    };
                    (s.clamp(0.0, 1.0) * 255.0 + 0.5) as u8
                };
                let o = i * 4;
                rgba[o] = to_srgb(3.2406 * x - 1.5372 * y - 0.4986 * z);
                rgba[o + 1] = to_srgb(-0.9689 * x + 1.8758 * y + 0.0415 * z);
                rgba[o + 2] = to_srgb(0.0557 * x - 0.2040 * y + 1.0570 * z);
                rgba[o + 3] = if has_alpha { planes[3][i] } else { 255 };
            }
        }
        _ => {
            // Multichannel fallback: treat first 1..3 channels as gray or RGB
            for i in 0..plane_size {
                let o = i * 4;
                if needed_planes >= 3 {
                    rgba[o] = planes[0][i];
                    rgba[o + 1] = planes[1][i];
                    rgba[o + 2] = planes[2][i];
                } else {
                    let g = planes[0][i];
                    rgba[o] = g;
                    rgba[o + 1] = g;
                    rgba[o + 2] = g;
                }
                rgba[o + 3] = 255;
            }
        }
    }

    Some(DecodedImage {
        width,
        height,
        rgba,
    })
}

// ==================== QOI ====================

pub fn decode_qoi(bytes: &[u8]) -> Option<DecodedImage> {
    if bytes.len() < 22 || &bytes[0..4] != b"qoif" {
        return None;
    }
    let width = read_be_u32(bytes, 4)?;
    let height = read_be_u32(bytes, 8)?;
    let channels = bytes[12];
    if !validate_dims(width, height) || (channels != 3 && channels != 4) {
        return None;
    }

    let px_count = (width as usize).checked_mul(height as usize)?;
    let mut rgba = vec![0u8; px_count * 4];
    let mut index = [[0u8; 4]; 64];
    let mut px = [0u8, 0u8, 0u8, 255u8];
    let mut run = 0usize;
    let mut pos = 14usize;
    let end = bytes.len().saturating_sub(8);

    for i in 0..px_count {
        if run > 0 {
            run -= 1;
        } else if pos < end {
            let b1 = bytes[pos];
            pos += 1;
            if b1 == 0xFE {
                if pos + 3 > bytes.len() {
                    break;
                }
                px[0] = bytes[pos];
                px[1] = bytes[pos + 1];
                px[2] = bytes[pos + 2];
                pos += 3;
            } else if b1 == 0xFF {
                if pos + 4 > bytes.len() {
                    break;
                }
                px = [bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]];
                pos += 4;
            } else {
                match b1 & 0xC0 {
                    0x00 => {
                        px = index[(b1 & 0x3F) as usize];
                    }
                    0x40 => {
                        px[0] = px[0].wrapping_add(((b1 >> 4) & 0x03).wrapping_sub(2));
                        px[1] = px[1].wrapping_add(((b1 >> 2) & 0x03).wrapping_sub(2));
                        px[2] = px[2].wrapping_add((b1 & 0x03).wrapping_sub(2));
                    }
                    0x80 => {
                        if pos >= bytes.len() {
                            break;
                        }
                        let b2 = bytes[pos];
                        pos += 1;
                        let vg = (b1 & 0x3F).wrapping_sub(32);
                        px[0] = px[0]
                            .wrapping_add(vg.wrapping_sub(8).wrapping_add((b2 >> 4) & 0x0F));
                        px[1] = px[1].wrapping_add(vg);
                        px[2] = px[2]
                            .wrapping_add(vg.wrapping_sub(8).wrapping_add(b2 & 0x0F));
                    }
                    _ => {
                        run = (b1 & 0x3F) as usize;
                    }
                }
            }
            let hash = ((px[0] as usize) * 3
                + (px[1] as usize) * 5
                + (px[2] as usize) * 7
                + (px[3] as usize) * 11)
                & 63;
            index[hash] = px;
        }
        let o = i * 4;
        rgba[o..o + 4].copy_from_slice(&px);
    }

    Some(DecodedImage {
        width,
        height,
        rgba,
    })
}

// ==================== TGA ====================

fn looks_like_tga(bytes: &[u8]) -> bool {
    if bytes.len() < 18 {
        return false;
    }
    let image_type = bytes[2];
    let bpp = bytes[16];
    let w = u16::from_le_bytes([bytes[12], bytes[13]]);
    let h = u16::from_le_bytes([bytes[14], bytes[15]]);
    matches!(image_type, 2 | 3 | 10 | 11)
        && matches!(bpp, 8 | 15 | 16 | 24 | 32)
        && w > 0
        && h > 0
}

fn read_tga_pixel(bytes: &[u8], pos: &mut usize, bpp: u8, is_gray: bool) -> Option<[u8; 4]> {
    match bpp {
        8 => {
            let v = *bytes.get(*pos)?;
            *pos += 1;
            Some([v, v, v, 255])
        }
        15 | 16 => {
            let lo = *bytes.get(*pos)? as u16;
            let hi = *bytes.get(*pos + 1)? as u16;
            *pos += 2;
            let v = lo | (hi << 8);
            if is_gray {
                let g = (v & 0xFF) as u8;
                let a = (v >> 8) as u8;
                Some([g, g, g, a])
            } else {
                let r = (((v >> 10) & 0x1F) * 255 / 31) as u8;
                let g = (((v >> 5) & 0x1F) * 255 / 31) as u8;
                let b = ((v & 0x1F) * 255 / 31) as u8;
                let a = if bpp == 16 && (v & 0x8000) == 0 { 255 } else { 255 };
                Some([r, g, b, a])
            }
        }
        24 => {
            let b = *bytes.get(*pos)?;
            let g = *bytes.get(*pos + 1)?;
            let r = *bytes.get(*pos + 2)?;
            *pos += 3;
            Some([r, g, b, 255])
        }
        32 => {
            let b = *bytes.get(*pos)?;
            let g = *bytes.get(*pos + 1)?;
            let r = *bytes.get(*pos + 2)?;
            let a = *bytes.get(*pos + 3)?;
            *pos += 4;
            Some([r, g, b, a])
        }
        _ => None,
    }
}

pub fn decode_tga(bytes: &[u8]) -> Option<DecodedImage> {
    if bytes.len() < 18 {
        return None;
    }
    let id_len = bytes[0] as usize;
    let color_map_type = bytes[1];
    let image_type = bytes[2];
    let cmap_len = u16::from_le_bytes([bytes[5], bytes[6]]) as usize;
    let cmap_entry_bits = bytes[7] as usize;
    let width = u16::from_le_bytes([bytes[12], bytes[13]]) as u32;
    let height = u16::from_le_bytes([bytes[14], bytes[15]]) as u32;
    let bpp = bytes[16];
    let desc = bytes[17];

    if !validate_dims(width, height) || !matches!(image_type, 2 | 3 | 10 | 11) {
        return None;
    }

    let cmap_bytes = if color_map_type == 1 {
        cmap_len.checked_mul((cmap_entry_bits + 7) / 8)?
    } else {
        0
    };
    let mut pos = 18usize.checked_add(id_len)?.checked_add(cmap_bytes)?;
    if pos >= bytes.len() {
        return None;
    }

    let is_rle = image_type == 10 || image_type == 11;
    let is_gray = image_type == 3 || image_type == 11;
    let total = (width as usize).checked_mul(height as usize)?;
    let mut raw = vec![0u8; total * 4];

    if !is_rle {
        for i in 0..total {
            let px = read_tga_pixel(bytes, &mut pos, bpp, is_gray)?;
            raw[i * 4..i * 4 + 4].copy_from_slice(&px);
        }
    } else {
        let mut i = 0usize;
        while i < total && pos < bytes.len() {
            let hdr = bytes[pos];
            pos += 1;
            let count = ((hdr & 0x7F) as usize) + 1;
            if (hdr & 0x80) != 0 {
                let px = read_tga_pixel(bytes, &mut pos, bpp, is_gray)?;
                let take = count.min(total - i);
                for _ in 0..take {
                    raw[i * 4..i * 4 + 4].copy_from_slice(&px);
                    i += 1;
                }
            } else {
                let take = count.min(total - i);
                for _ in 0..take {
                    let px = read_tga_pixel(bytes, &mut pos, bpp, is_gray)?;
                    raw[i * 4..i * 4 + 4].copy_from_slice(&px);
                    i += 1;
                }
            }
        }
    }

    let top_origin = (desc & 0x20) != 0;
    let right_origin = (desc & 0x10) != 0;
    let w = width as usize;
    let h = height as usize;

    let rgba = if top_origin && !right_origin {
        raw
    } else {
        let mut out = vec![0u8; total * 4];
        for y in 0..h {
            let dy = if top_origin { y } else { h - 1 - y };
            for x in 0..w {
                let dx = if right_origin { w - 1 - x } else { x };
                let si = (y * w + x) * 4;
                let di = (dy * w + dx) * 4;
                out[di..di + 4].copy_from_slice(&raw[si..si + 4]);
            }
        }
        out
    };

    Some(DecodedImage {
        width,
        height,
        rgba,
    })
}

// ==================== PNM (P1..P6) ====================

fn next_pnm_token(bytes: &[u8], pos: &mut usize) -> Option<String> {
    while *pos < bytes.len() {
        let b = bytes[*pos];
        if b == b'#' {
            while *pos < bytes.len() && bytes[*pos] != b'\n' {
                *pos += 1;
            }
        } else if b.is_ascii_whitespace() {
            *pos += 1;
        } else {
            break;
        }
    }
    let start = *pos;
    while *pos < bytes.len() && !bytes[*pos].is_ascii_whitespace() && bytes[*pos] != b'#' {
        *pos += 1;
    }
    if *pos > start {
        Some(String::from_utf8_lossy(&bytes[start..*pos]).into_owned())
    } else {
        None
    }
}

pub fn decode_pnm(bytes: &[u8]) -> Option<DecodedImage> {
    let mut pos = 0usize;
    let magic = next_pnm_token(bytes, &mut pos)?;
    let width: u32 = next_pnm_token(bytes, &mut pos)?.parse().ok()?;
    let height: u32 = next_pnm_token(bytes, &mut pos)?.parse().ok()?;
    if !validate_dims(width, height) {
        return None;
    }
    let maxval: u32 = if magic == "P1" || magic == "P4" {
        1
    } else {
        next_pnm_token(bytes, &mut pos)?.parse().ok()?
    };
    if maxval == 0 || maxval > 65535 {
        return None;
    }
    // Skip single whitespace byte before binary payload
    if matches!(magic.as_str(), "P4" | "P5" | "P6") && pos < bytes.len() {
        pos += 1;
    }

    let w = width as usize;
    let h = height as usize;
    let px_count = w * h;
    let mut rgba = vec![255u8; px_count * 4];
    let scale = |v: u32| -> u8 { ((v.min(maxval) * 255) / maxval) as u8 };

    match magic.as_str() {
        "P1" => {
            for i in 0..px_count {
                let bit = next_pnm_token(bytes, &mut pos)?.parse::<u32>().ok()?;
                let v = if bit == 0 { 255 } else { 0 };
                rgba[i * 4..i * 4 + 3].fill(v);
            }
        }
        "P2" => {
            for i in 0..px_count {
                let v = scale(next_pnm_token(bytes, &mut pos)?.parse::<u32>().ok()?);
                rgba[i * 4..i * 4 + 3].fill(v);
            }
        }
        "P3" => {
            for i in 0..px_count {
                let r = scale(next_pnm_token(bytes, &mut pos)?.parse::<u32>().ok()?);
                let g = scale(next_pnm_token(bytes, &mut pos)?.parse::<u32>().ok()?);
                let b = scale(next_pnm_token(bytes, &mut pos)?.parse::<u32>().ok()?);
                let o = i * 4;
                rgba[o] = r;
                rgba[o + 1] = g;
                rgba[o + 2] = b;
            }
        }
        "P4" => {
            let row_bytes = (w + 7) / 8;
            for y in 0..h {
                for x in 0..w {
                    let byte = *bytes.get(pos + y * row_bytes + x / 8)?;
                    let bit = (byte >> (7 - (x % 8))) & 1;
                    let v = if bit == 0 { 255 } else { 0 };
                    let o = (y * w + x) * 4;
                    rgba[o..o + 3].fill(v);
                }
            }
        }
        "P5" => {
            let bpc = if maxval > 255 { 2 } else { 1 };
            for i in 0..px_count {
                let raw = if bpc == 1 {
                    *bytes.get(pos + i)? as u32
                } else {
                    read_be_u16(bytes, pos + i * 2)? as u32
                };
                rgba[i * 4..i * 4 + 3].fill(scale(raw));
            }
        }
        "P6" => {
            let bpc = if maxval > 255 { 2 } else { 1 };
            for i in 0..px_count {
                let base = pos + i * 3 * bpc;
                let (r, g, b) = if bpc == 1 {
                    (
                        *bytes.get(base)? as u32,
                        *bytes.get(base + 1)? as u32,
                        *bytes.get(base + 2)? as u32,
                    )
                } else {
                    (
                        read_be_u16(bytes, base)? as u32,
                        read_be_u16(bytes, base + 2)? as u32,
                        read_be_u16(bytes, base + 4)? as u32,
                    )
                };
                let o = i * 4;
                rgba[o] = scale(r);
                rgba[o + 1] = scale(g);
                rgba[o + 2] = scale(b);
            }
        }
        _ => return None,
    }

    Some(DecodedImage {
        width,
        height,
        rgba,
    })
}

// ==================== Radiance HDR (RGBE) ====================

pub fn decode_hdr(bytes: &[u8]) -> Option<DecodedImage> {
    // Find blank line separating header from resolution string
    let mut pos = 0usize;
    let mut found_empty = false;
    while pos < bytes.len() {
        let line_start = pos;
        while pos < bytes.len() && bytes[pos] != b'\n' {
            pos += 1;
        }
        let line = &bytes[line_start..pos];
        if pos < bytes.len() {
            pos += 1;
        }
        let trimmed = line
            .strip_suffix(b"\r")
            .unwrap_or(line);
        if trimmed.is_empty() {
            found_empty = true;
            break;
        }
    }
    if !found_empty {
        return None;
    }

    // Parse resolution line e.g. "-Y 512 +X 1024"
    let res_start = pos;
    while pos < bytes.len() && bytes[pos] != b'\n' {
        pos += 1;
    }
    let res_line = String::from_utf8_lossy(&bytes[res_start..pos]);
    if pos < bytes.len() {
        pos += 1;
    }
    let parts: Vec<&str> = res_line.split_whitespace().collect();
    if parts.len() < 4 {
        return None;
    }
    let height: u32 = parts[1].parse().ok()?;
    let width: u32 = parts[3].parse().ok()?;
    if !validate_dims(width, height) {
        return None;
    }

    let w = width as usize;
    let h = height as usize;
    let mut rgbe = vec![0u8; w * h * 4];
    let mut scan = vec![0u8; w * 4];

    for y in 0..h {
        if pos + 4 > bytes.len() {
            break;
        }
        let b0 = bytes[pos];
        let b1 = bytes[pos + 1];
        let b2 = bytes[pos + 2];
        let b3 = bytes[pos + 3];
        let is_new_rle =
            b0 == 2 && b1 == 2 && (b2 & 0x80) == 0 && (((b2 as usize) << 8) | b3 as usize) == w;
        if is_new_rle {
            pos += 4;
            for ch in 0..4 {
                let mut x = 0usize;
                while x < w && pos < bytes.len() {
                    let code = bytes[pos];
                    pos += 1;
                    if code > 128 {
                        let count = (code as usize) - 128;
                        if pos >= bytes.len() {
                            break;
                        }
                        let val = bytes[pos];
                        pos += 1;
                        let end_x = (x + count).min(w);
                        while x < end_x {
                            scan[x * 4 + ch] = val;
                            x += 1;
                        }
                    } else {
                        let count = code as usize;
                        let end_x = (x + count).min(w);
                        while x < end_x && pos < bytes.len() {
                            scan[x * 4 + ch] = bytes[pos];
                            pos += 1;
                            x += 1;
                        }
                    }
                }
            }
            rgbe[y * w * 4..(y + 1) * w * 4].copy_from_slice(&scan);
        } else {
            let need = w * 4;
            if pos + need > bytes.len() {
                break;
            }
            rgbe[y * need..(y + 1) * need].copy_from_slice(&bytes[pos..pos + need]);
            pos += need;
        }
    }

    // Tone-map RGBE -> sRGB RGBA8 using Reinhard global curve
    let mut rgba = vec![255u8; w * h * 4];
    for i in 0..(w * h) {
        let o = i * 4;
        let e = rgbe[o + 3];
        if e == 0 {
            rgba[o] = 0;
            rgba[o + 1] = 0;
            rgba[o + 2] = 0;
        } else {
            let f = 2.0f32.powi((e as i32) - 136);
            let map = |c: u8| -> u8 {
                let lin = (c as f32 + 0.5) * f;
                let tm = lin / (1.0 + lin);
                let srgb = tm.clamp(0.0, 1.0).powf(1.0 / 2.2);
                (srgb * 255.0 + 0.5) as u8
            };
            rgba[o] = map(rgbe[o]);
            rgba[o + 1] = map(rgbe[o + 1]);
            rgba[o + 2] = map(rgbe[o + 2]);
        }
        rgba[o + 3] = 255;
    }

    Some(DecodedImage {
        width,
        height,
        rgba,
    })
}

// ==================== GIF87a / GIF89a Multi-Frame Decoder ====================

fn read_gif_subblocks(bytes: &[u8], pos: &mut usize) -> Vec<u8> {
    let mut out = Vec::new();
    while *pos < bytes.len() {
        let len = bytes[*pos] as usize;
        *pos += 1;
        if len == 0 {
            break;
        }
        let end = (*pos + len).min(bytes.len());
        out.extend_from_slice(&bytes[*pos..end]);
        *pos = end;
    }
    out
}

fn lzw_decode_gif(data: &[u8], min_code_size: u8, expected: usize) -> Vec<u8> {
    if min_code_size < 2 || min_code_size > 11 {
        return Vec::new();
    }
    let clear_code = 1u16 << min_code_size;
    let eoi_code = clear_code + 1;

    let mut prefix = [0u16; 4096];
    let mut suffix = [0u8; 4096];
    let mut stack = [0u8; 4096];

    for i in 0..(clear_code as usize) {
        suffix[i] = i as u8;
    }

    let mut code_size = (min_code_size + 1) as u32;
    let mut next_code = eoi_code + 1;
    let mut prev_code: Option<u16> = None;
    let mut first_char = 0u8;

    let mut bit_buf: u32 = 0;
    let mut bit_count: u32 = 0;
    let mut byte_pos = 0usize;

    let mut out = Vec::with_capacity(expected.min(4 * 1024 * 1024));

    loop {
        while bit_count < code_size {
            if byte_pos >= data.len() {
                return out;
            }
            bit_buf |= (data[byte_pos] as u32) << bit_count;
            bit_count += 8;
            byte_pos += 1;
        }
        let code = (bit_buf & ((1u32 << code_size) - 1)) as u16;
        bit_buf >>= code_size;
        bit_count -= code_size;

        if code == clear_code {
            code_size = (min_code_size + 1) as u32;
            next_code = eoi_code + 1;
            prev_code = None;
            continue;
        }
        if code == eoi_code {
            break;
        }

        let mut stack_top = 0usize;
        let in_code = code;
        let mut cur = code;

        if cur >= next_code {
            let Some(pc) = prev_code else {
                break;
            };
            if cur > next_code || stack_top >= 4096 {
                break;
            }
            stack[stack_top] = first_char;
            stack_top += 1;
            cur = pc;
        }

        while cur >= clear_code && stack_top < 4096 {
            stack[stack_top] = suffix[cur as usize];
            stack_top += 1;
            cur = prefix[cur as usize];
        }
        first_char = suffix[cur as usize];
        if stack_top < 4096 {
            stack[stack_top] = first_char;
            stack_top += 1;
        }

        while stack_top > 0 {
            stack_top -= 1;
            out.push(stack[stack_top]);
            if out.len() >= expected {
                return out;
            }
        }

        if let Some(pc) = prev_code {
            if next_code < 4096 {
                prefix[next_code as usize] = pc;
                suffix[next_code as usize] = first_char;
                next_code += 1;
                if next_code == (1u16 << code_size) && code_size < 12 {
                    code_size += 1;
                }
            }
        }
        prev_code = Some(in_code);
    }

    out
}

/// Decode all frames of a GIF87a/GIF89a animation (capped at 400 frames for memory safety).
pub fn decode_gif_frames(bytes: &[u8], max_frames: usize) -> Option<DecodedGif> {
    if bytes.len() < 14 || (&bytes[0..6] != b"GIF87a" && &bytes[0..6] != b"GIF89a") {
        return None;
    }
    let width = u16::from_le_bytes([bytes[6], bytes[7]]) as u32;
    let height = u16::from_le_bytes([bytes[8], bytes[9]]) as u32;
    if !validate_dims(width, height) {
        return None;
    }

    let packed = bytes[10];
    let has_gct = (packed & 0x80) != 0;
    let gct_size = if has_gct {
        1usize << ((packed & 0x07) + 1)
    } else {
        0
    };

    let mut pos = 13usize;
    let gct = if has_gct {
        let end = pos.checked_add(gct_size * 3)?;
        if end > bytes.len() {
            return None;
        }
        let s = &bytes[pos..end];
        pos = end;
        Some(s)
    } else {
        None
    };

    let cw = width as usize;
    let ch = height as usize;
    let mut canvas = vec![0u8; cw * ch * 4];
    let mut frames = Vec::new();
    let frame_cap = max_frames.clamp(1, 400);

    let mut delay_ms: u32 = 100;
    let mut disposal: u8 = 0;
    let mut transparent_idx: Option<u8> = None;

    while pos < bytes.len() && frames.len() < frame_cap {
        let block = bytes[pos];
        pos += 1;
        match block {
            0x3B => break, // Trailer
            0x21 => {
                if pos >= bytes.len() {
                    break;
                }
                let label = bytes[pos];
                pos += 1;
                if label == 0xF9 && pos + 5 <= bytes.len() && bytes[pos] == 4 {
                    let gce_flags = bytes[pos + 1];
                    disposal = (gce_flags >> 2) & 0x07;
                    let has_trans = (gce_flags & 0x01) != 0;
                    let raw_delay = u16::from_le_bytes([bytes[pos + 2], bytes[pos + 3]]) as u32;
                    delay_ms = if raw_delay <= 1 { 100 } else { raw_delay * 10 };
                    transparent_idx = if has_trans { Some(bytes[pos + 4]) } else { None };
                    pos += 5;
                    if pos < bytes.len() && bytes[pos] == 0 {
                        pos += 1;
                    }
                } else {
                    let _ = read_gif_subblocks(bytes, &mut pos);
                }
            }
            0x2C => {
                if pos + 9 > bytes.len() {
                    break;
                }
                let fx = u16::from_le_bytes([bytes[pos], bytes[pos + 1]]) as usize;
                let fy = u16::from_le_bytes([bytes[pos + 2], bytes[pos + 3]]) as usize;
                let fw = u16::from_le_bytes([bytes[pos + 4], bytes[pos + 5]]) as usize;
                let fh = u16::from_le_bytes([bytes[pos + 6], bytes[pos + 7]]) as usize;
                let fpacked = bytes[pos + 8];
                pos += 9;

                let has_lct = (fpacked & 0x80) != 0;
                let interlaced = (fpacked & 0x40) != 0;
                let lct_size = if has_lct {
                    1usize << ((fpacked & 0x07) + 1)
                } else {
                    0
                };
                let lct = if has_lct {
                    let end = pos.checked_add(lct_size * 3)?;
                    if end > bytes.len() {
                        break;
                    }
                    let s = &bytes[pos..end];
                    pos = end;
                    Some(s)
                } else {
                    None
                };

                let palette = lct.or(gct);
                if pos >= bytes.len() {
                    break;
                }
                let min_code_size = bytes[pos];
                pos += 1;
                let compressed = read_gif_subblocks(bytes, &mut pos);

                let expected = fw.saturating_mul(fh);
                let indices = lzw_decode_gif(&compressed, min_code_size, expected);

                let prev_canvas = if disposal == 3 {
                    Some(canvas.clone())
                } else {
                    None
                };

                if let Some(pal) = palette {
                    let pal_len = pal.len() / 3;
                    let mut row_map = Vec::with_capacity(fh);
                    if interlaced {
                        for &(start, step) in &[(0usize, 8usize), (4, 8), (2, 4), (1, 2)] {
                            let mut r = start;
                            while r < fh {
                                row_map.push(r);
                                r += step;
                            }
                        }
                    } else {
                        for r in 0..fh {
                            row_map.push(r);
                        }
                    }

                    for (src_row, &dst_row) in row_map.iter().enumerate() {
                        let cy = fy + dst_row;
                        if cy >= ch {
                            continue;
                        }
                        for x in 0..fw {
                            let cx = fx + x;
                            if cx >= cw {
                                continue;
                            }
                            let idx_pos = src_row * fw + x;
                            if idx_pos >= indices.len() {
                                continue;
                            }
                            let ci = indices[idx_pos];
                            if transparent_idx == Some(ci) {
                                continue;
                            }
                            if (ci as usize) < pal_len {
                                let p = (ci as usize) * 3;
                                let o = (cy * cw + cx) * 4;
                                canvas[o] = pal[p];
                                canvas[o + 1] = pal[p + 1];
                                canvas[o + 2] = pal[p + 2];
                                canvas[o + 3] = 255;
                            }
                        }
                    }
                }

                frames.push(GifFrame {
                    delay_ms,
                    rgba: canvas.clone(),
                });

                // Apply disposal method for subsequent frame
                match disposal {
                    2 => {
                        for y in fy..(fy + fh).min(ch) {
                            for x in fx..(fx + fw).min(cw) {
                                let o = (y * cw + x) * 4;
                                canvas[o..o + 4].fill(0);
                            }
                        }
                    }
                    3 => {
                        if let Some(prev) = prev_canvas {
                            canvas = prev;
                        }
                    }
                    _ => {}
                }

                // Reset GCE per GIF89a spec
                delay_ms = 100;
                disposal = 0;
                transparent_idx = None;
            }
            _ => {}
        }
    }

    if frames.is_empty() {
        return None;
    }
    Some(DecodedGif {
        width,
        height,
        frames,
    })
}
