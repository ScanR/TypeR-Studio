// Keep the same float32 intermediate results as the web renderer. Rows are
// independent. Vertical passes accumulate a strip of columns together so the
// inner loop reads contiguous memory even on very wide images.
use crate::byte;
use rayon::prelude::*;

pub(crate) fn horizontal(src: &[f32], dst: &mut [f32], w: usize, r: usize) {
    let count = (2 * r + 1) as f64;
    dst.par_chunks_exact_mut(w)
        .zip(src.par_chunks_exact(w))
        .for_each(|(out, line)| {
            let mut sum = line[0] as f64 * (r + 1) as f64;
            for i in 1..=r {
                sum += line[i.min(w - 1)] as f64;
            }
            for (x, value) in out.iter_mut().enumerate() {
                *value = (sum / count) as f32;
                sum += line[(x + r + 1).min(w - 1)] as f64 - line[x.saturating_sub(r)] as f64;
            }
        });
}
pub(crate) fn vertical(src: &[f32], dst: &mut [f32], w: usize, h: usize, r: usize) {
    let count = (2 * r + 1) as f64;
    let rows = (r * 3 + 32).clamp(64, 256);
    dst.par_chunks_mut(w * rows).enumerate().for_each_init(
        || vec![0.0_f64; w],
        |sums, (strip, lines)| {
            let y = strip * rows;
            sums.fill(0.);
            for k in 0..2 * r + 1 {
                let at = (y + k).saturating_sub(r).min(h - 1) * w;
                for (sum, &v) in sums.iter_mut().zip(&src[at..at + w]) {
                    *sum += v as f64;
                }
            }
            for (dy, line) in lines.chunks_exact_mut(w).enumerate() {
                let above = (y + dy).saturating_sub(r) * w;
                let below = (y + dy + r + 1).min(h - 1) * w;
                let high = &src[above..above + w];
                let low = &src[below..below + w];
                for (((dst, sum), lo), hi) in
                    line.iter_mut().zip(sums.iter_mut()).zip(low).zip(high)
                {
                    *dst = (*sum / count) as f32;
                    *sum += *lo as f64 - *hi as f64;
                }
            }
        },
    );
}
pub fn unsharp(w: usize, h: usize, out: &mut [u8], sigma: f64, threshold: f64, strength: f64) {
    if strength == 0.0 {
        return;
    }
    let small = (((4. * sigma * sigma + 1.).sqrt() - 1.) / 2.).floor();
    let large =
        ((sigma * sigma - small * (small + 1.)) / (2. * (small + 1.) / 3.)).round() as usize;
    if small == 0. && large == 0 {
        return;
    }
    // A constant alpha survives all six box passes exactly. Keep the
    // colour scale unchanged to preserve Float32 rounding at every pass.
    let opacity = out[3];
    let uniform = out.as_chunks::<4>().0.iter().all(|p| p[3] == opacity);
    if uniform && opacity == 0 {
        return;
    }
    let gray = crate::grayscale(out);
    let mut tmp = vec![0_f32; w * h];
    let mut plane = vec![0_f32; w * h];
    let mut alpha = Vec::new();
    let channels = if gray { 1 } else { 3 };
    for channel in (!uniform).then_some(3).into_iter().chain(0..channels) {
        plane
            .par_chunks_mut(4096)
            .zip(out.par_chunks(16384))
            .for_each(|(block, src)| {
                for (value, p) in block.iter_mut().zip(src.as_chunks::<4>().0) {
                    *value = if channel == 3 {
                        p[3] as f32
                    } else {
                        p[channel] as f32 * p[3] as f32
                    };
                }
            });
        for i in 0..3 {
            let r = small as usize + usize::from(i < large);
            if r > 0 {
                horizontal(&plane, &mut tmp, w, r);
                vertical(&tmp, &mut plane, w, h, r);
            }
        }
        if channel == 3 {
            alpha = std::mem::replace(&mut plane, vec![0.; w * h]);
            continue;
        }
        let apply = |p: &mut [u8; 4], low: f32, a: f32| {
            if p[3] == 0 || a == 0. {
                return;
            }
            let color = p[channel] as f64;
            let d = color - low as f64 / a as f64;
            if d.abs() > threshold {
                p[channel] = byte(color + d * strength / 100.);
                if gray {
                    p[1] = p[0];
                    p[2] = p[0];
                }
            }
        };
        let pairs = out.par_chunks_mut(16384).zip(plane.par_chunks(4096));
        if uniform {
            pairs.for_each(|(block, colors)| {
                for (p, &low) in block.as_chunks_mut::<4>().0.iter_mut().zip(colors) {
                    apply(p, low, opacity as f32);
                }
            });
        } else {
            pairs
                .zip(alpha.par_chunks(4096))
                .for_each(|((block, colors), weights)| {
                    for ((p, &low), &a) in block
                        .as_chunks_mut::<4>()
                        .0
                        .iter_mut()
                        .zip(colors)
                        .zip(weights)
                    {
                        apply(p, low, a);
                    }
                });
        }
    }
}
