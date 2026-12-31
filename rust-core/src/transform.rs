//! Geometry transformations and high-quality resampling:
//! - Exact 90° CW / CCW / 180° rotations & H / V flips
//! - Free-angle rotation (-45°..+45°) with optional inscribed auto-crop
//! - Perspective / Keystone trapezoid correction (horizontal & vertical)
//! - Pixel crop & Catmull-Rom bicubic resize

#[inline]
fn clamp_u8(v: f32) -> u8 {
    if v <= 0.0 {
        0
    } else if v >= 255.0 {
        255
    } else {
        (v + 0.5) as u8
    }
}

pub fn rotate_90_cw(src: &[u8], w: usize, h: usize) -> Vec<u8> {
    let mut dst = vec![0u8; w * h * 4];
    let nw = h;
    for y in 0..h {
        for x in 0..w {
            let si = (y * w + x) * 4;
            let nx = h - 1 - y;
            let ny = x;
            let di = (ny * nw + nx) * 4;
            dst[di..di + 4].copy_from_slice(&src[si..si + 4]);
        }
    }
    dst
}

pub fn rotate_90_ccw(src: &[u8], w: usize, h: usize) -> Vec<u8> {
    let mut dst = vec![0u8; w * h * 4];
    let nw = h;
    for y in 0..h {
        for x in 0..w {
            let si = (y * w + x) * 4;
            let nx = y;
            let ny = w - 1 - x;
            let di = (ny * nw + nx) * 4;
            dst[di..di + 4].copy_from_slice(&src[si..si + 4]);
        }
    }
    dst
}

pub fn rotate_180(src: &[u8], w: usize, h: usize) -> Vec<u8> {
    let total = w * h;
    let mut dst = vec![0u8; total * 4];
    for i in 0..total {
        let si = i * 4;
        let di = (total - 1 - i) * 4;
        dst[di..di + 4].copy_from_slice(&src[si..si + 4]);
    }
    dst
}

pub fn flip_horizontal_inplace(buf: &mut [u8], w: usize, h: usize) {
    for y in 0..h {
        let row = y * w;
        for x in 0..(w / 2) {
            let a = (row + x) * 4;
            let b = (row + (w - 1 - x)) * 4;
            for c in 0..4 {
                buf.swap(a + c, b + c);
            }
        }
    }
}

pub fn flip_vertical_inplace(buf: &mut [u8], w: usize, h: usize) {
    let row_bytes = w * 4;
    for y in 0..(h / 2) {
        let top = y * row_bytes;
        let bot = (h - 1 - y) * row_bytes;
        for i in 0..row_bytes {
            buf.swap(top + i, bot + i);
        }
    }
}

pub fn crop_rgba(
    src: &[u8],
    w: usize,
    h: usize,
    rx: usize,
    ry: usize,
    rw: usize,
    rh: usize,
) -> (usize, usize, Vec<u8>) {
    if w == 0 || h == 0 {
        return (0, 0, Vec::new());
    }
    let sx = rx.min(w.saturating_sub(1));
    let sy = ry.min(h.saturating_sub(1));
    let ew = rw.min(w - sx).max(1);
    let eh = rh.min(h - sy).max(1);
    let mut out = vec![0u8; ew * eh * 4];
    let row_len = ew * 4;
    for y in 0..eh {
        let si = ((sy + y) * w + sx) * 4;
        let di = y * row_len;
        if si + row_len <= src.len() {
            out[di..di + row_len].copy_from_slice(&src[si..si + row_len]);
        }
    }
    (ew, eh, out)
}

#[inline]
fn sample_rgba_bilinear(src: &[u8], w: usize, h: usize, fx: f32, fy: f32) -> [u8; 4] {
    if fx < -0.5 || fy < -0.5 || fx > w as f32 - 0.5 || fy > h as f32 - 0.5 {
        return [0, 0, 0, 0];
    }
    let x = fx.clamp(0.0, (w - 1) as f32);
    let y = fy.clamp(0.0, (h - 1) as f32);
    let x0 = x.floor() as usize;
    let y0 = y.floor() as usize;
    let x1 = (x0 + 1).min(w - 1);
    let y1 = (y0 + 1).min(h - 1);
    let tx = x - x0 as f32;
    let ty = y - y0 as f32;

    let i00 = (y0 * w + x0) * 4;
    let i10 = (y0 * w + x1) * 4;
    let i01 = (y1 * w + x0) * 4;
    let i11 = (y1 * w + x1) * 4;

    let w00 = (1.0 - tx) * (1.0 - ty);
    let w10 = tx * (1.0 - ty);
    let w01 = (1.0 - tx) * ty;
    let w11 = tx * ty;

    let mut out = [0u8; 4];
    for c in 0..4 {
        let v = src[i00 + c] as f32 * w00
            + src[i10 + c] as f32 * w10
            + src[i01 + c] as f32 * w01
            + src[i11 + c] as f32 * w11;
        out[c] = clamp_u8(v);
    }
    out
}

/// Compute scale factor for largest centered aspect-preserving inscribed rectangle
/// inside a rectangle rotated by `rad` radians (auto-crop rotated borders).
fn inscribed_crop_scale(w: f32, h: f32, rad: f32) -> f32 {
    let s = rad.abs().sin();
    let c = rad.abs().cos();
    if s < 1e-5 {
        return 1.0;
    }
    let scale_x = w / (w * c + h * s);
    let scale_y = h / (w * s + h * c);
    scale_x.min(scale_y).clamp(0.25, 1.0)
}

/// Apply fine free-angle rotation (-45°..+45°) + horizontal/vertical perspective keystone correction
/// in a single bilinear resampling pass.
pub fn apply_free_rotate_perspective(
    src: &[u8],
    dst: &mut [u8],
    w: usize,
    h: usize,
    angle_deg: f32,
    persp_h: f32,
    persp_v: f32,
    auto_crop: bool,
) {
    let expected = w.saturating_mul(h).saturating_mul(4);
    if expected == 0 || src.len() < expected || dst.len() < expected {
        return;
    }
    let rad = angle_deg.clamp(-45.0, 45.0).to_radians();
    let ph = persp_h.clamp(-0.45, 0.45);
    let pv = persp_v.clamp(-0.45, 0.45);

    if rad.abs() < 1e-5 && ph.abs() < 1e-5 && pv.abs() < 1e-5 {
        dst[..expected].copy_from_slice(&src[..expected]);
        return;
    }

    let wf = w as f32;
    let hf = h as f32;
    let cx = (wf - 1.0) * 0.5;
    let cy = (hf - 1.0) * 0.5;
    let cos_a = (-rad).cos();
    let sin_a = (-rad).sin();
    let zoom = if auto_crop {
        let rot_s = inscribed_crop_scale(wf, hf, rad);
        let persp_s = (1.0 - ph.abs() * 0.55) * (1.0 - pv.abs() * 0.55);
        (rot_s * persp_s).clamp(0.3, 1.0)
    } else {
        1.0
    };

    for y in 0..h {
        let ny = (y as f32 - cy) / (hf * 0.5).max(1.0);
        let row = y * w;
        for x in 0..w {
            let nx = (x as f32 - cx) / (wf * 0.5).max(1.0);

            // Inverse projective keystone tilt (maps screen normalized coords -> source normalized coords)
            let denom = (1.0 + ph * nx + pv * ny).max(0.2);
            let kx = (nx * zoom) / denom;
            let ky = (ny * zoom) / denom;

            // Convert back to pixel offsets and apply inverse rotation
            let dx = kx * (wf * 0.5);
            let dy = ky * (hf * 0.5);
            let sx = dx * cos_a - dy * sin_a + cx;
            let sy = dx * sin_a + dy * cos_a + cy;

            let px = sample_rgba_bilinear(src, w, h, sx, sy);
            let o = (row + x) * 4;
            dst[o..o + 4].copy_from_slice(&px);
        }
    }
}

#[inline]
fn catmull_rom(t: f32) -> f32 {
    let x = t.abs();
    if x <= 1.0 {
        1.5 * x * x * x - 2.5 * x * x + 1.0
    } else if x < 2.0 {
        -0.5 * x * x * x + 2.5 * x * x - 4.0 * x + 2.0
    } else {
        0.0
    }
}

/// High-quality Catmull-Rom bicubic image resampling (separable horizontal + vertical).
pub fn resize_bicubic(src: &[u8], sw: usize, sh: usize, dw: usize, dh: usize) -> Vec<u8> {
    if sw == 0 || sh == 0 || dw == 0 || dh == 0 {
        return Vec::new();
    }
    if sw == dw && sh == dh {
        return src[..sw * sh * 4].to_vec();
    }

    let mut horiz = vec![0.0f32; dw * sh * 4];
    let x_ratio = sw as f32 / dw as f32;
    let y_ratio = sh as f32 / dh as f32;

    for y in 0..sh {
        let srow = y * sw;
        let drow = y * dw;
        for x in 0..dw {
            let center = (x as f32 + 0.5) * x_ratio - 0.5;
            let base = center.floor() as isize;
            let mut acc = [0.0f32; 4];
            let mut wsum = 0.0f32;
            for k in -1..=2 {
                let sx = (base + k).clamp(0, sw as isize - 1) as usize;
                let wt = catmull_rom(center - (base + k) as f32);
                let si = (srow + sx) * 4;
                for c in 0..4 {
                    acc[c] += src[si + c] as f32 * wt;
                }
                wsum += wt;
            }
            let inv = if wsum.abs() > 1e-6 { 1.0 / wsum } else { 1.0 };
            let di = (drow + x) * 4;
            for c in 0..4 {
                horiz[di + c] = acc[c] * inv;
            }
        }
    }

    let mut out = vec![0u8; dw * dh * 4];
    for y in 0..dh {
        let center = (y as f32 + 0.5) * y_ratio - 0.5;
        let base = center.floor() as isize;
        let drow = y * dw;
        for x in 0..dw {
            let mut acc = [0.0f32; 4];
            let mut wsum = 0.0f32;
            for k in -1..=2 {
                let sy = (base + k).clamp(0, sh as isize - 1) as usize;
                let wt = catmull_rom(center - (base + k) as f32);
                let hi = (sy * dw + x) * 4;
                for c in 0..4 {
                    acc[c] += horiz[hi + c] * wt;
                }
                wsum += wt;
            }
            let inv = if wsum.abs() > 1e-6 { 1.0 / wsum } else { 1.0 };
            let di = (drow + x) * 4;
            for c in 0..4 {
                out[di + c] = clamp_u8(acc[c] * inv);
            }
        }
    }

    out
}
