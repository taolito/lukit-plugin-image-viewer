//! Multi-container pure-Rust EXIF, GPS (DMS + signed altitude below sea level),
//! and embedded comment parser matching JPEGView (sylikc) capabilities:
//! Supports JPEG (APP1/COM), PNG (eXIf/tEXt/iTXt), WebP (EXIF chunk),
//! TIFF (II*/MM*), and ISO-BMFF containers (HEIC/HEIF/AVIF/JXL).

use std::fmt::Write as _;

#[derive(Default)]
struct ParsedMeta {
    format: String,
    width: Option<u32>,
    height: Option<u32>,
    orientation: u16,
    make: Option<String>,
    model: Option<String>,
    lens: Option<String>,
    software: Option<String>,
    date_time: Option<String>,
    exposure_time: Option<String>,
    f_number: Option<String>,
    iso: Option<u32>,
    focal_length: Option<String>,
    focal_35mm: Option<u32>,
    exposure_bias: Option<String>,
    metering_mode: Option<String>,
    flash: Option<String>,
    white_balance: Option<String>,
    color_space: Option<String>,
    artist: Option<String>,
    copyright: Option<String>,
    comment: Option<String>,
    gps_lat_ref: Option<String>,
    gps_lat: Option<[f64; 3]>,
    gps_lon_ref: Option<String>,
    gps_lon: Option<[f64; 3]>,
    gps_alt_ref: Option<u8>,
    gps_alt: Option<f64>,
}

fn read_u16(b: &[u8], off: usize, le: bool) -> Option<u16> {
    let s = b.get(off..off + 2)?;
    Some(if le {
        u16::from_le_bytes([s[0], s[1]])
    } else {
        u16::from_be_bytes([s[0], s[1]])
    })
}

fn read_u32(b: &[u8], off: usize, le: bool) -> Option<u32> {
    let s = b.get(off..off + 4)?;
    Some(if le {
        u32::from_le_bytes([s[0], s[1], s[2], s[3]])
    } else {
        u32::from_be_bytes([s[0], s[1], s[2], s[3]])
    })
}

fn read_i32(b: &[u8], off: usize, le: bool) -> Option<i32> {
    let s = b.get(off..off + 4)?;
    Some(if le {
        i32::from_le_bytes([s[0], s[1], s[2], s[3]])
    } else {
        i32::from_be_bytes([s[0], s[1], s[2], s[3]])
    })
}

fn read_rational_u(b: &[u8], off: usize, le: bool) -> Option<(u32, u32)> {
    let n = read_u32(b, off, le)?;
    let d = read_u32(b, off + 4, le)?;
    if d == 0 {
        None
    } else {
        Some((n, d))
    }
}

fn read_rational_i(b: &[u8], off: usize, le: bool) -> Option<(i32, i32)> {
    let n = read_i32(b, off, le)?;
    let d = read_i32(b, off + 4, le)?;
    if d == 0 {
        None
    } else {
        Some((n, d))
    }
}

fn read_ascii(b: &[u8], off: usize, count: usize) -> Option<String> {
    let end = off.checked_add(count.min(1024))?;
    let slice = b.get(off..end)?;
    let nul = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
    let s = String::from_utf8_lossy(&slice[..nul]).trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

fn parse_tiff_block(tiff: &[u8], meta: &mut ParsedMeta) {
    if tiff.len() < 8 {
        return;
    }
    let le = match &tiff[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return,
    };
    if read_u16(tiff, 2, le) != Some(42) {
        return;
    }
    let Some(ifd0_off) = read_u32(tiff, 4, le).map(|v| v as usize) else {
        return;
    };

    let mut exif_ifd: Option<usize> = None;
    let mut gps_ifd: Option<usize> = None;
    parse_ifd(tiff, ifd0_off, le, false, meta, &mut exif_ifd, &mut gps_ifd);
    if let Some(off) = exif_ifd {
        let mut d1 = None;
        let mut d2 = None;
        parse_ifd(tiff, off, le, false, meta, &mut d1, &mut d2);
    }
    if let Some(off) = gps_ifd {
        let mut d1 = None;
        let mut d2 = None;
        parse_ifd(tiff, off, le, true, meta, &mut d1, &mut d2);
    }
}

fn parse_ifd(
    tiff: &[u8],
    ifd_off: usize,
    le: bool,
    is_gps: bool,
    meta: &mut ParsedMeta,
    exif_ifd: &mut Option<usize>,
    gps_ifd: &mut Option<usize>,
) {
    let Some(count) = read_u16(tiff, ifd_off, le).map(|v| v as usize) else {
        return;
    };
    for i in 0..count.min(160) {
        let off = ifd_off + 2 + i * 12;
        if off + 12 > tiff.len() {
            break;
        }
        let tag = read_u16(tiff, off, le).unwrap_or(0);
        let ty = read_u16(tiff, off + 2, le).unwrap_or(0);
        let cnt = read_u32(tiff, off + 4, le).unwrap_or(0) as usize;
        let val_off = read_u32(tiff, off + 8, le).unwrap_or(0) as usize;

        if is_gps {
            match tag {
                0x0001 if ty == 2 => {
                    let start = if cnt <= 4 { off + 8 } else { val_off };
                    meta.gps_lat_ref = read_ascii(tiff, start, cnt);
                }
                0x0002 if ty == 5 && cnt >= 3 => {
                    if let (Some((d1, d2)), Some((m1, m2)), Some((s1, s2))) = (
                        read_rational_u(tiff, val_off, le),
                        read_rational_u(tiff, val_off + 8, le),
                        read_rational_u(tiff, val_off + 16, le),
                    ) {
                        meta.gps_lat = Some([
                            d1 as f64 / d2 as f64,
                            m1 as f64 / m2 as f64,
                            s1 as f64 / s2 as f64,
                        ]);
                    }
                }
                0x0003 if ty == 2 => {
                    let start = if cnt <= 4 { off + 8 } else { val_off };
                    meta.gps_lon_ref = read_ascii(tiff, start, cnt);
                }
                0x0004 if ty == 5 && cnt >= 3 => {
                    if let (Some((d1, d2)), Some((m1, m2)), Some((s1, s2))) = (
                        read_rational_u(tiff, val_off, le),
                        read_rational_u(tiff, val_off + 8, le),
                        read_rational_u(tiff, val_off + 16, le),
                    ) {
                        meta.gps_lon = Some([
                            d1 as f64 / d2 as f64,
                            m1 as f64 / m2 as f64,
                            s1 as f64 / s2 as f64,
                        ]);
                    }
                }
                0x0005 => {
                    // GPSAltitudeRef: 0 = above sea level, 1 = below sea level (negative)
                    meta.gps_alt_ref = tiff.get(off + 8).copied();
                }
                0x0006 if ty == 5 => {
                    if let Some((n, d)) = read_rational_u(tiff, val_off, le) {
                        meta.gps_alt = Some(n as f64 / d as f64);
                    }
                }
                _ => {}
            }
            continue;
        }

        match tag {
            0x0100 if meta.width.is_none() => {
                meta.width = if ty == 3 {
                    read_u16(tiff, off + 8, le).map(|v| v as u32)
                } else {
                    Some(val_off as u32)
                };
            }
            0x0101 if meta.height.is_none() => {
                meta.height = if ty == 3 {
                    read_u16(tiff, off + 8, le).map(|v| v as u32)
                } else {
                    Some(val_off as u32)
                };
            }
            0x010E if ty == 2 && meta.comment.is_none() => {
                let start = if cnt <= 4 { off + 8 } else { val_off };
                meta.comment = read_ascii(tiff, start, cnt);
            }
            0x010F if ty == 2 => {
                let start = if cnt <= 4 { off + 8 } else { val_off };
                meta.make = read_ascii(tiff, start, cnt);
            }
            0x0110 if ty == 2 => {
                let start = if cnt <= 4 { off + 8 } else { val_off };
                meta.model = read_ascii(tiff, start, cnt);
            }
            0x0112 => {
                if let Some(o) = read_u16(tiff, off + 8, le) {
                    if (1..=8).contains(&o) {
                        meta.orientation = o;
                    }
                }
            }
            0x0131 if ty == 2 => {
                let start = if cnt <= 4 { off + 8 } else { val_off };
                meta.software = read_ascii(tiff, start, cnt);
            }
            0x0132 if ty == 2 && meta.date_time.is_none() => {
                let start = if cnt <= 4 { off + 8 } else { val_off };
                meta.date_time = read_ascii(tiff, start, cnt);
            }
            0x013B if ty == 2 => {
                let start = if cnt <= 4 { off + 8 } else { val_off };
                meta.artist = read_ascii(tiff, start, cnt);
            }
            0x8298 if ty == 2 => {
                let start = if cnt <= 4 { off + 8 } else { val_off };
                meta.copyright = read_ascii(tiff, start, cnt);
            }
            0x8769 => *exif_ifd = Some(val_off),
            0x8825 => *gps_ifd = Some(val_off),
            0x829A if ty == 5 => {
                if let Some((n, d)) = read_rational_u(tiff, val_off, le) {
                    let s = if n == 0 {
                        "0 s".to_string()
                    } else if n < d {
                        let denom = ((d as f64) / (n as f64)).round() as u64;
                        format!("1/{denom} s")
                    } else {
                        let secs = n as f64 / d as f64;
                        if (secs - secs.round()).abs() < 0.05 {
                            format!("{} s", secs.round() as u64)
                        } else {
                            format!("{secs:.1} s")
                        }
                    };
                    meta.exposure_time = Some(s);
                }
            }
            0x829D if ty == 5 => {
                if let Some((n, d)) = read_rational_u(tiff, val_off, le) {
                    let f = n as f64 / d as f64;
                    meta.f_number = Some(format!("f/{f:.1}"));
                }
            }
            0x8827 => {
                meta.iso = read_u16(tiff, off + 8, le).map(|v| v as u32);
            }
            0x9003 if ty == 2 => {
                let start = if cnt <= 4 { off + 8 } else { val_off };
                meta.date_time = read_ascii(tiff, start, cnt);
            }
            0x9204 if ty == 10 => {
                if let Some((n, d)) = read_rational_i(tiff, val_off, le) {
                    let ev = n as f64 / d as f64;
                    meta.exposure_bias = Some(if ev > 0.01 {
                        format!("+{ev:.1} EV")
                    } else if ev < -0.01 {
                        format!("{ev:.1} EV")
                    } else {
                        "0.0 EV".to_string()
                    });
                }
            }
            0x9207 => {
                if let Some(m) = read_u16(tiff, off + 8, le) {
                    meta.metering_mode = Some(
                        match m {
                            1 => "Average",
                            2 => "Center-Weighted",
                            3 => "Spot",
                            4 => "Multi-Spot",
                            5 => "Pattern / Matrix",
                            6 => "Partial",
                            _ => "Other",
                        }
                        .to_string(),
                    );
                }
            }
            0x9209 => {
                if let Some(fl) = read_u16(tiff, off + 8, le) {
                    meta.flash = Some(if (fl & 1) != 0 {
                        "Fired".to_string()
                    } else {
                        "Did not fire".to_string()
                    });
                }
            }
            0x920A if ty == 5 => {
                if let Some((n, d)) = read_rational_u(tiff, val_off, le) {
                    let mm = n as f64 / d as f64;
                    meta.focal_length = Some(if (mm - mm.round()).abs() < 0.05 {
                        format!("{} mm", mm.round() as u32)
                    } else {
                        format!("{mm:.1} mm")
                    });
                }
            }
            0xA001 => {
                if let Some(cs) = read_u16(tiff, off + 8, le) {
                    meta.color_space = Some(match cs {
                        1 => "sRGB".to_string(),
                        2 => "Adobe RGB".to_string(),
                        0xFFFF => "Uncalibrated".to_string(),
                        _ => format!("ColorSpace {cs}"),
                    });
                }
            }
            0xA403 => {
                if let Some(wb) = read_u16(tiff, off + 8, le) {
                    meta.white_balance = Some(if wb == 0 { "Auto" } else { "Manual" }.to_string());
                }
            }
            0xA405 => {
                meta.focal_35mm = read_u16(tiff, off + 8, le)
                    .filter(|&v| v > 0)
                    .map(|v| v as u32);
            }
            0xA434 if ty == 2 => {
                let start = if cnt <= 4 { off + 8 } else { val_off };
                meta.lens = read_ascii(tiff, start, cnt);
            }
            _ => {}
        }
    }
}

fn scan_embedded_tiff(bytes: &[u8], meta: &mut ParsedMeta) {
    let limit = bytes.len().min(512 * 1024);
    let mut i = 0usize;
    while i + 8 <= limit {
        if (&bytes[i..i + 4] == b"II*\0") || (&bytes[i..i + 4] == b"MM\0*") {
            parse_tiff_block(&bytes[i..limit], meta);
            if meta.make.is_some()
                || meta.model.is_some()
                || meta.date_time.is_some()
                || meta.gps_lat.is_some()
                || meta.orientation > 0
            {
                return;
            }
        }
        i += 1;
    }
}

fn parse_jpeg(bytes: &[u8], meta: &mut ParsedMeta) {
    meta.format = "JPEG".to_string();
    let mut i = 2usize;
    while i + 4 <= bytes.len() {
        if bytes[i] != 0xFF {
            i += 1;
            continue;
        }
        while i < bytes.len() && bytes[i] == 0xFF {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let marker = bytes[i];
        i += 1;
        if marker == 0xD9 || marker == 0xDA {
            break;
        }
        if marker == 0x01 || (0xD0..=0xD8).contains(&marker) {
            continue;
        }
        if i + 2 > bytes.len() {
            break;
        }
        let seg_len = u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
        if seg_len < 2 || i + seg_len > bytes.len() {
            break;
        }
        let seg = &bytes[i + 2..i + seg_len];
        if matches!(marker, 0xC0 | 0xC1 | 0xC2) && seg.len() >= 5 && meta.width.is_none() {
            meta.height = Some(u16::from_be_bytes([seg[1], seg[2]]) as u32);
            meta.width = Some(u16::from_be_bytes([seg[3], seg[4]]) as u32);
        } else if marker == 0xE1 && seg.len() > 14 && &seg[0..6] == b"Exif\0\0" {
            parse_tiff_block(&seg[6..], meta);
        } else if marker == 0xFE && meta.comment.is_none() && !seg.is_empty() {
            let s = String::from_utf8_lossy(seg).trim().to_string();
            if !s.is_empty() {
                meta.comment = Some(s.chars().take(240).collect());
            }
        }
        i += seg_len;
    }
}

fn parse_png(bytes: &[u8], meta: &mut ParsedMeta) {
    meta.format = "PNG".to_string();
    let mut pos = 8usize;
    while pos + 12 <= bytes.len() {
        let len = u32::from_be_bytes([bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]])
            as usize;
        let tag = &bytes[pos + 4..pos + 8];
        let data_start = pos + 8;
        let Some(data_end) = data_start.checked_add(len) else {
            break;
        };
        if data_end > bytes.len() {
            break;
        }
        let chunk = &bytes[data_start..data_end];
        if tag == b"IHDR" && chunk.len() >= 8 {
            meta.width = Some(u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
            meta.height = Some(u32::from_be_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]));
        } else if tag == b"eXIf" {
            parse_tiff_block(chunk, meta);
        } else if tag == b"tEXt" && chunk.len() <= 2048 {
            if let Some(nul) = chunk.iter().position(|&b| b == 0) {
                let key = String::from_utf8_lossy(&chunk[..nul]).to_string();
                let val = String::from_utf8_lossy(&chunk[nul + 1..]).trim().to_string();
                if !val.is_empty() {
                    if key.eq_ignore_ascii_case("Software") && meta.software.is_none() {
                        meta.software = Some(val);
                    } else if (key.eq_ignore_ascii_case("Comment")
                        || key.eq_ignore_ascii_case("Description")
                        || key.eq_ignore_ascii_case("parameters"))
                        && meta.comment.is_none()
                    {
                        meta.comment = Some(val.chars().take(240).collect());
                    } else if key.eq_ignore_ascii_case("Author") && meta.artist.is_none() {
                        meta.artist = Some(val);
                    }
                }
            }
        } else if tag == b"IEND" {
            break;
        }
        pos = data_end.saturating_add(4);
    }
}

fn parse_webp(bytes: &[u8], meta: &mut ParsedMeta) {
    meta.format = "WEBP".to_string();
    let mut pos = 12usize;
    while pos + 8 <= bytes.len() {
        let tag = &bytes[pos..pos + 4];
        let size = u32::from_le_bytes([
            bytes[pos + 4],
            bytes[pos + 5],
            bytes[pos + 6],
            bytes[pos + 7],
        ]) as usize;
        let data_start = pos + 8;
        let Some(data_end) = data_start.checked_add(size) else {
            break;
        };
        if data_end > bytes.len() {
            break;
        }
        let chunk = &bytes[data_start..data_end];
        if tag == b"VP8X" && chunk.len() >= 10 {
            meta.width = Some(1 + u32::from_le_bytes([chunk[4], chunk[5], chunk[6], 0]));
            meta.height = Some(1 + u32::from_le_bytes([chunk[7], chunk[8], chunk[9], 0]));
        } else if tag == b"EXIF" {
            if chunk.starts_with(b"Exif\0\0") {
                parse_tiff_block(&chunk[6..], meta);
            } else {
                parse_tiff_block(chunk, meta);
            }
        }
        pos = data_end + (size & 1);
    }
}

fn escape_json_str(s: &str, out: &mut String) {
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

fn format_dms(dms: [f64; 3], pos_hemi: &str, neg_hemi: &str, ref_opt: Option<&str>) -> (String, f64) {
    let mut deg = dms[0];
    let mut min = dms[1];
    let mut sec = dms[2];
    // Normalize fractional degrees/minutes cleanly (e.g. 31.23° 0' 0")
    let total_deg = deg + min / 60.0 + sec / 3600.0;
    deg = total_deg.floor();
    let rem_min = (total_deg - deg) * 60.0;
    min = rem_min.floor();
    sec = (rem_min - min) * 60.0;

    let is_neg = ref_opt
        .map(|r| r.eq_ignore_ascii_case(neg_hemi))
        .unwrap_or(false);
    let hemi = if is_neg { neg_hemi } else { pos_hemi };
    let signed = if is_neg { -total_deg } else { total_deg };
    (format!("{}°{}'{:.1}\" {}", deg as u32, min as u32, sec, hemi), signed)
}

/// Parse EXIF/GPS/comment metadata from image bytes and serialize to a JSON string.
pub fn parse_metadata_json(bytes: &[u8]) -> String {
    let mut meta = ParsedMeta {
        orientation: 1,
        ..Default::default()
    };

    if bytes.starts_with(b"\xFF\xD8\xFF") {
        parse_jpeg(bytes, &mut meta);
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        parse_png(bytes, &mut meta);
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        parse_webp(bytes, &mut meta);
    } else if bytes.len() >= 8 && (&bytes[0..4] == b"II*\0" || &bytes[0..4] == b"MM\0*") {
        meta.format = "TIFF".to_string();
        parse_tiff_block(bytes, &mut meta);
    } else if bytes.starts_with(b"8BPS") && bytes.len() >= 26 {
        meta.format = "PSD".to_string();
        meta.height = Some(u32::from_be_bytes([bytes[14], bytes[15], bytes[16], bytes[17]]));
        meta.width = Some(u32::from_be_bytes([bytes[18], bytes[19], bytes[20], bytes[21]]));
        scan_embedded_tiff(bytes, &mut meta);
    } else if bytes.starts_with(b"qoif") && bytes.len() >= 14 {
        meta.format = "QOI".to_string();
        meta.width = Some(u32::from_be_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]));
        meta.height = Some(u32::from_be_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]));
    } else if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        let brand = &bytes[8..12];
        meta.format = if matches!(brand, b"avif" | b"avis") {
            "AVIF".to_string()
        } else if matches!(brand, b"jxl ") {
            "JXL".to_string()
        } else {
            "HEIC".to_string()
        };
        scan_embedded_tiff(bytes, &mut meta);
    } else {
        scan_embedded_tiff(bytes, &mut meta);
    }

    struct JsonWriter {
        out: String,
        first: bool,
    }
    impl JsonWriter {
        fn push_str(&mut self, k: &str, v: &str) {
            if !self.first {
                self.out.push(',');
            }
            self.first = false;
            escape_json_str(k, &mut self.out);
            self.out.push(':');
            escape_json_str(v, &mut self.out);
        }
        fn push_num(&mut self, k: &str, v: String) {
            if !self.first {
                self.out.push(',');
            }
            self.first = false;
            escape_json_str(k, &mut self.out);
            self.out.push(':');
            self.out.push_str(&v);
        }
    }

    let mut w = JsonWriter {
        out: String::with_capacity(512),
        first: true,
    };
    w.out.push('{');

    if !meta.format.is_empty() {
        w.push_str("format", &meta.format);
    }
    if let Some(width) = meta.width {
        w.push_num("width", width.to_string());
    }
    if let Some(height) = meta.height {
        w.push_num("height", height.to_string());
    }
    w.push_num("orientation", meta.orientation.to_string());

    if let Some(ref v) = meta.make {
        w.push_str("make", v);
    }
    if let Some(ref v) = meta.model {
        w.push_str("model", v);
    }
    if let Some(ref v) = meta.lens {
        w.push_str("lens", v);
    }
    if let Some(ref v) = meta.software {
        w.push_str("software", v);
    }
    if let Some(ref v) = meta.date_time {
        w.push_str("dateTime", v);
    }
    if let Some(ref v) = meta.exposure_time {
        w.push_str("exposureTime", v);
    }
    if let Some(ref v) = meta.f_number {
        w.push_str("fNumber", v);
    }
    if let Some(iso) = meta.iso {
        w.push_num("iso", iso.to_string());
    }
    if let Some(ref v) = meta.focal_length {
        w.push_str("focalLength", v);
    }
    if let Some(f35) = meta.focal_35mm {
        w.push_num("focalLength35mm", f35.to_string());
    }
    if let Some(ref v) = meta.exposure_bias {
        w.push_str("exposureBias", v);
    }
    if let Some(ref v) = meta.metering_mode {
        w.push_str("meteringMode", v);
    }
    if let Some(ref v) = meta.flash {
        w.push_str("flash", v);
    }
    if let Some(ref v) = meta.white_balance {
        w.push_str("whiteBalance", v);
    }
    if let Some(ref v) = meta.color_space {
        w.push_str("colorSpace", v);
    }
    if let Some(ref v) = meta.artist {
        w.push_str("artist", v);
    }
    if let Some(ref v) = meta.copyright {
        w.push_str("copyright", v);
    }
    if let Some(ref v) = meta.comment {
        w.push_str("comment", v);
    }

    if let (Some(lat), Some(lon)) = (meta.gps_lat, meta.gps_lon) {
        let (lat_dms, lat_dec) = format_dms(lat, "N", "S", meta.gps_lat_ref.as_deref());
        let (lon_dms, lon_dec) = format_dms(lon, "E", "W", meta.gps_lon_ref.as_deref());
        w.push_str("gpsDms", &format!("{lat_dms}, {lon_dms}"));
        w.push_num("gpsLat", format!("{lat_dec:.6}"));
        w.push_num("gpsLon", format!("{lon_dec:.6}"));
    }
    if let Some(alt) = meta.gps_alt {
        let signed_alt = if meta.gps_alt_ref == Some(1) { -alt } else { alt };
        w.push_num("gpsAltitude", format!("{signed_alt:.1}"));
    }

    w.out.push('}');
    w.out
}
