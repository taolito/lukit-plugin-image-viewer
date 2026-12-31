//! Fast 256-bin R / G / B / Rec.709 Luminance histogram & exposure clipping metrics.

pub const HISTOGRAM_OUT_U32S: usize = 256 * 4 + 4;

/// Computes R[256], G[256], B[256], Luma[256], plus 4 summary u32 values:
/// - `[1024]`: mean_luma (0..25500, i.e. 100x fixed-point)
/// - `[1025]`: shadow_clip_ppm (pixels with luma <= 2, in parts-per-million 0..1_000_000)
/// - `[1026]`: highlight_clip_ppm (pixels with luma >= 253, in parts-per-million)
/// - `[1027]`: sampled_pixels
pub fn compute_histogram(rgba: &[u8], w: usize, h: usize, out: &mut [u32]) {
    if out.len() < HISTOGRAM_OUT_U32S {
        return;
    }
    for v in &mut out[..HISTOGRAM_OUT_U32S] {
        *v = 0;
    }
    let total_px = w.saturating_mul(h);
    if total_px == 0 || rgba.len() < total_px * 4 {
        return;
    }

    // Stride large images cleanly while maintaining statistical accuracy
    let step = (total_px / 262_144).max(1);
    let mut sum_luma = 0u64;
    let mut shadows = 0u64;
    let mut highlights = 0u64;
    let mut sampled = 0u64;

    let mut idx = 0usize;
    while idx < total_px {
        let o = idx * 4;
        if rgba[o + 3] >= 8 {
            let r = rgba[o] as usize;
            let g = rgba[o + 1] as usize;
            let b = rgba[o + 2] as usize;
            let l = ((54 * r + 183 * g + 19 * b) >> 8).min(255);
            out[r] += 1;
            out[256 + g] += 1;
            out[512 + b] += 1;
            out[768 + l] += 1;
            sum_luma += l as u64;
            if l <= 2 {
                shadows += 1;
            }
            if l >= 253 {
                highlights += 1;
            }
            sampled += 1;
        }
        idx += step;
    }

    if sampled > 0 {
        out[1024] = ((sum_luma * 100) / sampled) as u32;
        out[1025] = ((shadows * 1_000_000) / sampled) as u32;
        out[1026] = ((highlights * 1_000_000) / sampled) as u32;
        out[1027] = sampled as u32;
    }
}
