//! Smoothing for partially observed fields. Pixels outside the page carry
//! zero weight. Dividing by the filtered support normalizes the edge.
use rayon::prelude::*;

pub(super) fn blur(mut a: Vec<f32>, w: usize, h: usize, r: usize, passes: usize) -> Vec<f32> {
    if r == 0 {
        return a;
    }
    let mut b = vec![0f32; w * h];
    let scale = 1. / (2 * r + 1) as f64;
    let block = w * 128;
    for _ in 0..passes {
        b.par_chunks_mut(block)
            .zip(a.par_chunks(block))
            .for_each(|(dest, src)| {
                for (dst, line) in dest.chunks_exact_mut(w).zip(src.chunks_exact(w)) {
                    let mut sum = (0..w.min(r + 1)).map(|k| f64::from(line[k])).sum::<f64>();
                    for (i, p) in dst.iter_mut().enumerate() {
                        *p = (sum * scale) as f32;
                        if i + r + 1 < w {
                            sum += f64::from(line[i + r + 1]);
                        }
                        if i >= r {
                            sum -= f64::from(line[i - r]);
                        }
                    }
                }
            });
        a.par_chunks_mut(block).enumerate().for_each_init(
            || vec![0f64; w],
            |sum, (k, strip)| {
                let first = k * 128;
                sum.fill(0.);
                for row in first.saturating_sub(r)..h.min(first + r + 1) {
                    for (s, &v) in sum.iter_mut().zip(&b[row * w..]) {
                        *s += f64::from(v);
                    }
                }
                for (j, dst) in strip.chunks_exact_mut(w).enumerate() {
                    let y = first + j;
                    for (d, &v) in dst.iter_mut().zip(&*sum) {
                        *d = (v * scale) as f32;
                    }
                    if y + r + 1 < h {
                        for (s, &v) in sum.iter_mut().zip(&b[(y + r + 1) * w..]) {
                            *s += f64::from(v);
                        }
                    }
                    if y >= r {
                        for (s, &v) in sum.iter_mut().zip(&b[(y - r) * w..]) {
                            *s -= f64::from(v);
                        }
                    }
                }
            },
        );
    }
    a
}
pub(super) fn mask_blur(weight: &[u8], w: usize, h: usize, r: usize, passes: usize) -> Vec<f32> {
    blur(
        weight.iter().map(|&v| f32::from(v)).collect(),
        w,
        h,
        r,
        passes,
    )
}
pub(super) fn mean(
    value: &[f32],
    weight: &[u8],
    w: usize,
    h: usize,
    r: usize,
    enough: f64,
    passes: usize,
) -> (Vec<f32>, Vec<u8>) {
    let product = value
        .iter()
        .zip(weight)
        .map(|(&v, &k)| if k == 0 { 0. } else { v })
        .collect();
    let (mut top, support) = rayon::join(
        || blur(product, w, h, r, passes),
        || mask_blur(weight, w, h, r, passes),
    );
    let mut have = vec![0u8; w * h];
    for (i, item) in top.iter_mut().enumerate() {
        if f64::from(support[i]) >= enough {
            *item /= support[i];
            have[i] = 1;
        } else {
            *item = 0.;
        }
    }
    (top, have)
}

pub(super) fn propagate(
    value: &mut [f32],
    fixed: &[u8],
    w: usize,
    h: usize,
    wall: Option<&[u8]>,
    settled: f64,
    only: Option<&[u8]>,
) {
    let blocked = |i: usize| wall.is_some_and(|v| v[i] != 0);
    let mut open: Vec<_> = (0..w * h)
        .filter(|&i| fixed[i] == 0 && !blocked(i))
        .collect();
    if open.is_empty() {
        return;
    }
    if w > 3 || h > 3 {
        let (cw, ch) = (w.div_ceil(2), h.div_ceil(2));
        let mut v = vec![0f32; cw * ch];
        let mut pinned = vec![0u8; cw * ch];
        let mut walls = wall.map(|_| vec![0u8; cw * ch]);
        let parent = |i: usize| i / w / 2 * cw + i % w / 2;
        for i in 0..w * h {
            let j = parent(i);
            if blocked(i) {
                if let Some(b) = walls.as_mut() {
                    b[j] = 1;
                }
            } else if fixed[i] != 0 {
                v[j] += value[i];
                pinned[j] += 1;
            }
        }
        for j in 0..cw * ch {
            if pinned[j] == 0 || walls.as_ref().is_some_and(|a| a[j] != 0) {
                pinned[j] = 0;
                continue;
            }
            v[j] /= f32::from(pinned[j]);
            pinned[j] = 1;
        }
        propagate(&mut v, &pinned, cw, ch, walls.as_deref(), settled, None);
        for &i in &open {
            let j = parent(i);
            if !walls.as_ref().is_some_and(|a| a[j] != 0) {
                value[i] = v[j];
            }
        }
    } else {
        let mut sum = 0.;
        let mut count = 0;
        for i in 0..w * h {
            if fixed[i] != 0 && !blocked(i) {
                sum += f64::from(value[i]);
                count += 1;
            }
        }
        for &i in &open {
            value[i] = (sum / f64::from(count.max(1))) as f32;
        }
    }
    if let Some(mask) = only {
        open.retain(|&i| mask[i] != 0);
    }
    let rounds = if wall.is_some() { 96 } else { 24 };
    for k in 0..rounds {
        let mut moved = 0f64;
        for j in 0..open.len() {
            let i = open[if k % 2 == 0 { j } else { open.len() - j - 1 }];
            let x = i % w;
            let mut sum = 0.;
            let mut count = 0;
            let mut add = |j| {
                if !blocked(j) {
                    sum += f64::from(value[j]);
                    count += 1;
                }
            };
            if x > 0 {
                add(i - 1);
            }
            if x + 1 < w {
                add(i + 1);
            }
            if i >= w {
                add(i - w);
            }
            if i + w < w * h {
                add(i + w);
            }
            if count != 0 {
                let change = 1.5 * (sum / f64::from(count) - f64::from(value[i]));
                value[i] = (f64::from(value[i]) + change) as f32;
                moved = moved.max(change.abs());
            }
        }
        if moved < settled {
            break;
        }
    }
}
