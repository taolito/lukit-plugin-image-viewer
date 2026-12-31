//! Pure-Rust image encoders for BMP, QOI, and TGA exports.

/// Encode RGBA8 to 32-bit BGRA BMP (top-down, universally readable on Windows/macOS/Linux).
pub fn encode_bmp_rgba(rgba: &[u8], w: u32, h: u32) -> Vec<u8> {
    let pixel_bytes = (w as usize).saturating_mul(h as usize).saturating_mul(4);
    let file_size = 54 + pixel_bytes;
    let mut out = Vec::with_capacity(file_size);

    // BITMAPFILEHEADER (14 bytes)
    out.extend_from_slice(b"BM");
    out.extend_from_slice(&(file_size as u32).to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&54u32.to_le_bytes());

    // BITMAPINFOHEADER (40 bytes)
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&(w as i32).to_le_bytes());
    out.extend_from_slice(&(-(h as i32)).to_le_bytes()); // top-down
    out.extend_from_slice(&1u16.to_le_bytes()); // planes
    out.extend_from_slice(&32u16.to_le_bytes()); // bpp
    out.extend_from_slice(&0u32.to_le_bytes()); // BI_RGB
    out.extend_from_slice(&(pixel_bytes as u32).to_le_bytes());
    out.extend_from_slice(&2835i32.to_le_bytes()); // 72 DPI
    out.extend_from_slice(&2835i32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());

    for px in rgba[..pixel_bytes].chunks_exact(4) {
        out.push(px[2]); // B
        out.push(px[1]); // G
        out.push(px[0]); // R
        out.push(px[3]); // A
    }
    out
}

/// Encode RGBA8 to QOI (Quite OK Image, lossless fast format).
pub fn encode_qoi_rgba(rgba: &[u8], w: u32, h: u32) -> Vec<u8> {
    let px_count = (w as usize).saturating_mul(h as usize);
    let mut out = Vec::with_capacity(14 + px_count * 2 + 8);

    out.extend_from_slice(b"qoif");
    out.extend_from_slice(&w.to_be_bytes());
    out.extend_from_slice(&h.to_be_bytes());
    out.push(4); // channels: RGBA
    out.push(0); // colorspace: sRGB with linear alpha

    let mut index = [[0u8; 4]; 64];
    let mut prev = [0u8, 0u8, 0u8, 255u8];
    let mut run = 0u8;

    for i in 0..px_count {
        let o = i * 4;
        let px = [rgba[o], rgba[o + 1], rgba[o + 2], rgba[o + 3]];

        if px == prev {
            run += 1;
            if run == 62 || i + 1 == px_count {
                out.push(0xC0 | (run - 1));
                run = 0;
            }
            continue;
        }

        if run > 0 {
            out.push(0xC0 | (run - 1));
            run = 0;
        }

        let hash = ((px[0] as usize) * 3
            + (px[1] as usize) * 5
            + (px[2] as usize) * 7
            + (px[3] as usize) * 11)
            & 63;

        if index[hash] == px {
            out.push(hash as u8);
        } else {
            index[hash] = px;
            if px[3] == prev[3] {
                let vr = px[0].wrapping_sub(prev[0]) as i8;
                let vg = px[1].wrapping_sub(prev[1]) as i8;
                let vb = px[2].wrapping_sub(prev[2]) as i8;
                let vg_r = vr.wrapping_sub(vg);
                let vg_b = vb.wrapping_sub(vg);

                if (-2..=1).contains(&vr) && (-2..=1).contains(&vg) && (-2..=1).contains(&vb) {
                    out.push(
                        0x40
                            | (((vr + 2) as u8) << 4)
                            | (((vg + 2) as u8) << 2)
                            | ((vb + 2) as u8),
                    );
                } else if (-32..=31).contains(&vg)
                    && (-8..=7).contains(&vg_r)
                    && (-8..=7).contains(&vg_b)
                {
                    out.push(0x80 | ((vg + 32) as u8));
                    out.push((((vg_r + 8) as u8) << 4) | ((vg_b + 8) as u8));
                } else {
                    out.push(0xFE);
                    out.push(px[0]);
                    out.push(px[1]);
                    out.push(px[2]);
                }
            } else {
                out.push(0xFF);
                out.extend_from_slice(&px);
            }
        }
        prev = px;
    }

    out.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 1]);
    out
}

/// Encode RGBA8 to 32-bit uncompressed top-down TGA.
pub fn encode_tga_rgba(rgba: &[u8], w: u32, h: u32) -> Vec<u8> {
    let pixel_bytes = (w as usize).saturating_mul(h as usize).saturating_mul(4);
    let mut out = Vec::with_capacity(18 + pixel_bytes);

    let mut header = [0u8; 18];
    header[2] = 2; // uncompressed true-color
    header[12..14].copy_from_slice(&(w as u16).to_le_bytes());
    header[14..16].copy_from_slice(&(h as u16).to_le_bytes());
    header[16] = 32; // 32 bpp
    header[17] = 0x28; // top-left origin + 8 alpha bits
    out.extend_from_slice(&header);

    for px in rgba[..pixel_bytes].chunks_exact(4) {
        out.push(px[2]); // B
        out.push(px[1]); // G
        out.push(px[0]); // R
        out.push(px[3]); // A
    }
    out
}
