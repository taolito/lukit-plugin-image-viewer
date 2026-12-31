//! JPEGView-inspired real-time image DSP pipeline:
//! - Auto Contrast & Color Correction (ACC, F5)
//! - Local Density Correction (LDC, F6): fast separable luminance envelope for shadow lift & highlight recovery
//! - Landscape Enhancement Mode (L)
//! - Brightness / Contrast / Gamma / Saturation / 3-axis CYM-RGB Color Balance (fused 3x256 LUT)
//! - Thresholded Unsharp Mask (USM) sharpening
//! - Channel inspection (Grayscale / R / G / B / Invert)

#[derive(Debug, Clone, Copy)]
pub struct ProcessParams {
    pub brightness: f32,      // -1.0 .. 1.0
    pub contrast: f32,        // -1.0 .. 1.0
    pub gamma: f32,           // 0.2 .. 3.0 (default 1.0)
    pub saturation: f32,      // -1.0 .. 1.0
    pub cyan_red: f32,        // -1.0 .. 1.0
    pub magenta_green: f32,   // -1.0 .. 1.0
    pub yellow_blue: f32,     // -1.0 .. 1.0
    pub ldc_shadows: f32,     // 0.0 .. 1.0 (Lighten Shadows)
    pub ldc_highlights: f32,  // 0.0 .. 1.0 (Darken Highlights)
    pub sharpness: f32,       // 0.0 .. 2.0 (USM strength)
    pub sharpen_radius: f32,  // 1.0 .. 3.0
    pub auto_correct: bool,   // F5: Auto Contrast & Color Correction
    pub landscape: bool,      // L: Landscape Enhancement preset
    pub channel_mode: u8,     // 0=normal, 1=gray, 2=R, 3=G, 4=B, 5=invert
}

impl Default for ProcessParams {
    fn default() -> Self {
        Self {
            brightness: 0.0,
            contrast: 0.0,
            gamma: 1.0,
            saturation: 0.0,
            cyan_red: 0.0,
            magenta_green: 0.0,
            yellow_blue: 0.0,
            ldc_shadows: 0.0,
            ldc_highlights: 0.0,
            sharpness: 0.0,
            sharpen_radius: 1.2,
            auto_correct: false,
            landscape: false,
            channel_mode: 0,
        }
    }
}

impl ProcessParams {
    pub fn from_slice(s: &[f32]) -> Self {
        let g = |i: usize, def: f32| -> f32 {
            s.get(i)
                .copied()
                .filter(|v| v.is_finite())
                .unwrap_or(def)
        };
        Self {
            brightness: g(0, 0.0).clamp(-1.0, 1.0),
            contrast: g(1, 0.0).clamp(-1.0, 1.0),
            gamma: g(2, 1.0).clamp(0.2, 3.0),
            saturation: g(3, 0.0).clamp(-1.0, 1.0),
            cyan_red: g(4, 0.0).clamp(-1.0, 1.0),
            magenta_green: g(5, 0.0).clamp(-1.0, 1.0),
            yellow_blue: g(6, 0.0).clamp(-1.0, 1.0),
            ldc_shadows: g(7, 0.0).clamp(0.0, 1.0),
            ldc_highlights: g(8, 0.0).clamp(0.0, 1.0),
            sharpness: g(9, 0.0).clamp(0.0, 2.0),
            sharpen_radius: g(10, 1.2).clamp(1.0, 3.0),
            auto_correct: g(11, 0.0) >= 0.5,
            landscape: g(12, 0.0) >= 0.5,
            channel_mode: g(13, 0.0).clamp(0.0, 5.0) as u8,
        }
    }

    pub fn is_identity(&self) -> bool {
        !self.auto_correct
            && !self.landscape
            && self.channel_mode == 0
            && self.brightness.abs() < 1e-4
            && self.contrast.abs() < 1e-4
            && (self.gamma - 1.0).abs() < 1e-4
            && self.saturation.abs() < 1e-4
            && self.cyan_red.abs() < 1e-4
            && self.magenta_green.abs() < 1e-4
            && self.yellow_blue.abs() < 1e-4
            && self.ldc_shadows < 1e-4
            && self.ldc_highlights < 1e-4
            && self.sharpness < 1e-4
    }
}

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

/// Compute per-channel auto-levels (0.5% - 99.5%) blended with luminance bounds
/// to achieve JPEGView-style smart Auto Contrast & Color Correction without extreme color casts.
fn compute_acc_bounds(rgba: &[u8], w: usize, h: usize) -> [(f32, f32); 3] {
    let total_px = w.saturating_mul(h);
    if total_px == 0 {
        return [(0.0, 255.0); 3];
    }
    let step = (total_px / 65_536).max(1);
    let mut hr = [0u32; 256];
    let mut hg = [0u32; 256];
    let mut hb = [0u32; 256];
    let mut hl = [0u32; 256];
    let mut sampled = 0u32;

    let mut idx = 0usize;
    while idx < total_px {
        let o = idx * 4;
        if o + 3 >= rgba.len() {
            break;
        }
        if rgba[o + 3] >= 16 {
            let r = rgba[o];
            let g = rgba[o + 1];
            let b = rgba[o + 2];
            let l = ((54u32 * r as u32 + 183u32 * g as u32 + 19u32 * b as u32) >> 8) as usize;
            hr[r as usize] += 1;
            hg[g as usize] += 1;
            hb[b as usize] += 1;
            hl[l] += 1;
            sampled += 1;
        }
        idx += step;
    }

    if sampled < 32 {
        return [(0.0, 255.0); 3];
    }

    let find_pct = |hist: &[u32; 256], frac: f32| -> f32 {
        let target = ((sampled as f32) * frac).round() as u32;
        let mut acc = 0u32;
        for (bin, &cnt) in hist.iter().enumerate() {
            acc += cnt;
            if acc >= target {
                return bin as f32;
            }
        }
        255.0
    };

    let l_lo = find_pct(&hl, 0.005);
    let l_hi = find_pct(&hl, 0.995);

    let mut out = [(0.0f32, 255.0f32); 3];
    let hists = [&hr, &hg, &hb];
    for c in 0..3 {
        let c_lo = find_pct(hists[c], 0.004);
        let c_hi = find_pct(hists[c], 0.996);
        // 65% luminance-preserving contrast + 35% per-channel color cast removal
        let lo = (l_lo * 0.65 + c_lo * 0.35).clamp(0.0, 120.0);
        let hi = (l_hi * 0.65 + c_hi * 0.35).clamp(lo + 32.0, 255.0);
        out[c] = (lo, hi);
    }
    out
}

/// Build 3x256 fused LUT for ACC + Brightness + Contrast + Gamma + 3-axis Color Balance.
fn build_tone_luts(
    rgba: &[u8],
    w: usize,
    h: usize,
    eff_bright: f32,
    eff_contrast: f32,
    eff_gamma: f32,
    cyan_red: f32,
    magenta_green: f32,
    yellow_blue: f32,
    auto_correct: bool,
) -> [[u8; 256]; 3] {
    let acc = if auto_correct {
        compute_acc_bounds(rgba, w, h)
    } else {
        [(0.0, 255.0); 3]
    };

    // Smooth contrast factor (exp-based for natural response across -1..+1)
    let contrast_k = if eff_contrast >= 0.0 {
        1.0 + eff_contrast * 1.45
    } else {
        1.0 + eff_contrast * 0.72
    };
    let inv_gamma = 1.0 / eff_gamma.clamp(0.2, 3.0);

    // JPEGView-style complementary 3-axis color balance
    let cb_shift = [
        (cyan_red - 0.32 * magenta_green - 0.32 * yellow_blue) * 0.24,
        (magenta_green - 0.32 * cyan_red - 0.32 * yellow_blue) * 0.24,
        (yellow_blue - 0.32 * cyan_red - 0.32 * magenta_green) * 0.24,
    ];

    let mut luts = [[0u8; 256]; 3];
    for c in 0..3 {
        let (lo, hi) = acc[c];
        let span = (hi - lo).max(1.0);
        let shift = cb_shift[c];
        for i in 0..256 {
            let mut v = if auto_correct {
                ((i as f32 - lo) / span).clamp(0.0, 1.0)
            } else {
                i as f32 / 255.0
            };

            // Brightness (exposure-like soft lift/offset)
            v += eff_bright * 0.42;

            // Color balance (midtone-weighted so pure black/white stay clean)
            let mid_w = 4.0 * v.clamp(0.0, 1.0) * (1.0 - v.clamp(0.0, 1.0));
            v += shift * (0.35 + 0.65 * mid_w);

            // Contrast around 0.5 pivot
            v = (v - 0.5) * contrast_k + 0.5;
            v = v.clamp(0.0, 1.0);

            // Gamma
            if (inv_gamma - 1.0).abs() > 1e-4 {
                v = v.powf(inv_gamma);
            }

            luts[c][i] = clamp_u8(v * 255.0);
        }
    }
    luts
}

/// Fast O(N) 1D sliding-window box blur on float slice.
fn box_blur_1d(src: &[f32], dst: &mut [f32], len: usize, stride: usize, radius: usize) {
    if len == 0 || radius == 0 {
        for i in 0..len {
            dst[i * stride] = src[i * stride];
        }
        return;
    }
    let r = radius.min(len.saturating_sub(1));
    let inv = 1.0 / (2 * r + 1) as f32;
    let first = src[0];
    let last = src[(len - 1) * stride];

    let mut sum = first * (r as f32 + 1.0);
    for i in 1..=r {
        sum += src[i.min(len - 1) * stride];
    }
    dst[0] = sum * inv;

    for i in 1..len {
        let add_idx = (i + r).min(len - 1);
        let sub_idx = i.saturating_sub(r + 1);
        let add_v = if i + r >= len { last } else { src[add_idx * stride] };
        let sub_v = if i <= r { first } else { src[sub_idx * stride] };
        sum += add_v - sub_v;
        dst[i * stride] = sum * inv;
    }
}

/// Build a smooth low-resolution luminance envelope (max 256px on long side)
/// for Local Density Correction (LDC) shadow/highlight recovery.
fn build_ldc_envelope(rgba: &[u8], w: usize, h: usize) -> (usize, usize, Vec<f32>) {
    let max_dim = w.max(h).max(1);
    let scale = if max_dim > 256 {
        256.0 / max_dim as f32
    } else {
        1.0
    };
    let mw = ((w as f32 * scale).round() as usize).clamp(4, 256).min(w.max(1));
    let mh = ((h as f32 * scale).round() as usize).clamp(4, 256).min(h.max(1));

    let mut map = vec![0.0f32; mw * mh];
    for my in 0..mh {
        let sy = ((my * h) / mh).min(h - 1);
        for mx in 0..mw {
            let sx = ((mx * w) / mw).min(w - 1);
            let o = (sy * w + sx) * 4;
            let lum = (0.2126 * rgba[o] as f32
                + 0.7152 * rgba[o + 1] as f32
                + 0.0722 * rgba[o + 2] as f32)
                / 255.0;
            map[my * mw + mx] = lum;
        }
    }

    // 3-pass separable box blur ≈ smooth Gaussian envelope
    let rad = (mw.max(mh) / 14).clamp(2, 18);
    let mut tmp = vec![0.0f32; mw * mh];
    for _ in 0..3 {
        for y in 0..mh {
            let row = y * mw;
            box_blur_1d(&map[row..row + mw], &mut tmp[row..row + mw], mw, 1, rad);
        }
        for x in 0..mw {
            box_blur_1d(&tmp[x..], &mut map[x..], mh, mw, rad);
        }
    }
    (mw, mh, map)
}

#[inline]
fn sample_bilinear(map: &[f32], mw: usize, mh: usize, fx: f32, fy: f32) -> f32 {
    let x0 = (fx.floor() as isize).clamp(0, (mw - 1) as isize) as usize;
    let y0 = (fy.floor() as isize).clamp(0, (mh - 1) as isize) as usize;
    let x1 = (x0 + 1).min(mw - 1);
    let y1 = (y0 + 1).min(mh - 1);
    let tx = (fx - x0 as f32).clamp(0.0, 1.0);
    let ty = (fy - y0 as f32).clamp(0.0, 1.0);

    let a = map[y0 * mw + x0];
    let b = map[y0 * mw + x1];
    let c = map[y1 * mw + x0];
    let d = map[y1 * mw + x1];
    let top = a + (b - a) * tx;
    let bot = c + (d - c) * tx;
    top + (bot - top) * ty
}

/// Apply Local Density Correction (shadow lift + highlight recovery) in-place.
fn apply_ldc(rgba: &mut [u8], w: usize, h: usize, shadows: f32, highlights: f32) {
    let (mw, mh, env) = build_ldc_envelope(rgba, w, h);
    let sx_scale = if w > 1 { (mw - 1) as f32 / (w - 1) as f32 } else { 0.0 };
    let sy_scale = if h > 1 { (mh - 1) as f32 / (h - 1) as f32 } else { 0.0 };

    for y in 0..h {
        let fy = y as f32 * sy_scale;
        let row = y * w;
        for x in 0..w {
            let fx = x as f32 * sx_scale;
            let local_lum = sample_bilinear(&env, mw, mh, fx, fy).clamp(0.0, 1.0);

            // Compute smooth adaptive gain from local neighborhood luminance
            let mut gain = 1.0f32;
            if shadows > 1e-4 && local_lum < 0.55 {
                let dark_w = (0.55 - local_lum) / 0.55;
                gain += shadows * 1.15 * dark_w * dark_w;
            }
            if highlights > 1e-4 && local_lum > 0.45 {
                let bright_w = (local_lum - 0.45) / 0.55;
                gain -= highlights * 0.46 * bright_w * bright_w;
            }

            if (gain - 1.0).abs() > 1e-4 {
                let o = (row + x) * 4;
                let r = rgba[o] as f32 / 255.0;
                let g = rgba[o + 1] as f32 / 255.0;
                let b = rgba[o + 2] as f32 / 255.0;

                // Soft knee compression near 1.0 so bright details don't hard-clip
                let map_ch = |v: f32| -> u8 {
                    let s = v * gain;
                    let out = if s > 0.85 && gain > 1.0 {
                        0.85 + (s - 0.85) / (1.0 + (s - 0.85) * 2.2)
                    } else {
                        s
                    };
                    clamp_u8(out.clamp(0.0, 1.0) * 255.0)
                };
                rgba[o] = map_ch(r);
                rgba[o + 1] = map_ch(g);
                rgba[o + 2] = map_ch(b);
            }
        }
    }
}

/// Fast separable thresholded Unsharp Mask on luminance channel to preserve chroma purity.
fn apply_usm_sharpen(rgba: &mut [u8], w: usize, h: usize, amount: f32, radius_f: f32) {
    if w < 3 || h < 3 || amount <= 1e-4 {
        return;
    }
    let n = w * h;
    let mut lum = vec![0.0f32; n];
    for i in 0..n {
        let o = i * 4;
        lum[i] = 0.2126 * rgba[o] as f32 + 0.7152 * rgba[o + 1] as f32 + 0.0722 * rgba[o + 2] as f32;
    }

    let rad = (radius_f.round() as usize).clamp(1, 3);
    let mut tmp = vec![0.0f32; n];
    let mut blur = vec![0.0f32; n];

    // 2-pass separable box blur ≈ smooth Gaussian kernel for USM
    for y in 0..h {
        let row = y * w;
        box_blur_1d(&lum[row..row + w], &mut tmp[row..row + w], w, 1, rad);
    }
    for x in 0..w {
        box_blur_1d(&tmp[x..], &mut blur[x..], h, w, rad);
    }
    for y in 0..h {
        let row = y * w;
        box_blur_1d(&blur[row..row + w], &mut tmp[row..row + w], w, 1, rad);
    }
    for x in 0..w {
        box_blur_1d(&tmp[x..], &mut blur[x..], h, w, rad);
    }

    let strength = amount * 1.35;
    let threshold = 2.0f32;

    for i in 0..n {
        let diff = lum[i] - blur[i];
        if diff.abs() <= threshold {
            continue;
        }
        let signed = if diff > 0.0 {
            diff - threshold
        } else {
            diff + threshold
        };
        let delta = (signed * strength).clamp(-64.0, 64.0);
        let o = i * 4;
        rgba[o] = clamp_u8(rgba[o] as f32 + delta);
        rgba[o + 1] = clamp_u8(rgba[o + 1] as f32 + delta);
        rgba[o + 2] = clamp_u8(rgba[o + 2] as f32 + delta);
    }
}

/// Full real-time JPEGView DSP pipeline: reads `src`, writes processed pixels into `dst`.
pub fn process_rgba(src: &[u8], dst: &mut [u8], w: usize, h: usize, params: &ProcessParams) {
    let expected = w.saturating_mul(h).saturating_mul(4);
    if expected == 0 || src.len() < expected || dst.len() < expected {
        return;
    }

    if params.is_identity() {
        dst[..expected].copy_from_slice(&src[..expected]);
        return;
    }

    // Merge Landscape Enhancement Mode (JPEGView IDM_LANDSCAPE_MODE) cleanly
    let eff_auto = params.auto_correct || params.landscape;
    let eff_bright = params.brightness;
    let eff_contrast = (params.contrast + if params.landscape { 0.08 } else { 0.0 }).clamp(-1.0, 1.0);
    let eff_gamma = params.gamma;
    let eff_sat = (params.saturation + if params.landscape { 0.22 } else { 0.0 }).clamp(-1.0, 1.0);
    let eff_ldc_s = if params.landscape {
        params.ldc_shadows.max(0.32)
    } else {
        params.ldc_shadows
    };
    let eff_ldc_h = if params.landscape {
        params.ldc_highlights.max(0.28)
    } else {
        params.ldc_highlights
    };
    let eff_sharp = if params.landscape {
        params.sharpness.max(0.35)
    } else {
        params.sharpness
    };

    let luts = build_tone_luts(
        &src[..expected],
        w,
        h,
        eff_bright,
        eff_contrast,
        eff_gamma,
        params.cyan_red,
        params.magenta_green,
        params.yellow_blue,
        eff_auto,
    );

    let need_sat = eff_sat.abs() > 1e-4;
    let sat_k = 1.0 + eff_sat;

    // Pass 1: Fused LUT + Saturation
    for i in (0..expected).step_by(4) {
        let r0 = luts[0][src[i] as usize];
        let g0 = luts[1][src[i + 1] as usize];
        let b0 = luts[2][src[i + 2] as usize];
        let a0 = src[i + 3];

        if need_sat {
            let rf = r0 as f32;
            let gf = g0 as f32;
            let bf = b0 as f32;
            let lum = 0.2126 * rf + 0.7152 * gf + 0.0722 * bf;
            dst[i] = clamp_u8(lum + (rf - lum) * sat_k);
            dst[i + 1] = clamp_u8(lum + (gf - lum) * sat_k);
            dst[i + 2] = clamp_u8(lum + (bf - lum) * sat_k);
        } else {
            dst[i] = r0;
            dst[i + 1] = g0;
            dst[i + 2] = b0;
        }
        dst[i + 3] = a0;
    }

    // Pass 2: Local Density Correction (Shadow Lift + Highlight Recovery)
    if eff_ldc_s > 1e-4 || eff_ldc_h > 1e-4 {
        apply_ldc(&mut dst[..expected], w, h, eff_ldc_s, eff_ldc_h);
    }

    // Pass 3: Unsharp Mask Sharpening
    if eff_sharp > 1e-4 {
        apply_usm_sharpen(&mut dst[..expected], w, h, eff_sharp, params.sharpen_radius);
    }

    // Pass 4: Channel / Grayscale / Invert Inspection
    match params.channel_mode {
        1 => {
            for px in dst[..expected].chunks_exact_mut(4) {
                let y = ((54u32 * px[0] as u32 + 183u32 * px[1] as u32 + 19u32 * px[2] as u32) >> 8)
                    as u8;
                px[0] = y;
                px[1] = y;
                px[2] = y;
            }
        }
        2 => {
            for px in dst[..expected].chunks_exact_mut(4) {
                px[1] = px[0];
                px[2] = px[0];
            }
        }
        3 => {
            for px in dst[..expected].chunks_exact_mut(4) {
                px[0] = px[1];
                px[2] = px[1];
            }
        }
        4 => {
            for px in dst[..expected].chunks_exact_mut(4) {
                px[0] = px[2];
                px[1] = px[2];
            }
        }
        5 => {
            for px in dst[..expected].chunks_exact_mut(4) {
                px[0] = 255 - px[0];
                px[1] = 255 - px[1];
                px[2] = 255 - px[2];
            }
        }
        _ => {}
    }
}
