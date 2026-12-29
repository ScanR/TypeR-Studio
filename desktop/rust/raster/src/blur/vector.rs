//! Run four independent rows or columns together. Keep each multiply and
//! addition in the original order, rounding only between the two passes.
use super::Gaussian;
use core::arch::wasm32::*;
use std::ops::{Add, Mul, Sub};

#[derive(Clone, Copy)]
struct Four(v128, v128);
impl Four {
    #[inline]
    fn splat(v: f64) -> Self {
        let d = f64x2_splat(v);
        Self(d, d)
    }
    #[inline]
    fn new(a: f32, b: f32, c: f32, d: f32) -> Self {
        Self(f64x2(a as f64, b as f64), f64x2(c as f64, d as f64))
    }
    #[inline]
    fn pixels(self) -> [f32; 4] {
        let a = f32x4_demote_f64x2_zero(self.0);
        let b = f32x4_demote_f64x2_zero(self.1);
        [
            f32x4_extract_lane::<0>(a),
            f32x4_extract_lane::<1>(a),
            f32x4_extract_lane::<0>(b),
            f32x4_extract_lane::<1>(b),
        ]
    }
}
impl Add for Four {
    type Output = Self;
    #[inline]
    fn add(self, b: Self) -> Self {
        Self(f64x2_add(self.0, b.0), f64x2_add(self.1, b.1))
    }
}
impl Sub for Four {
    type Output = Self;
    #[inline]
    fn sub(self, b: Self) -> Self {
        Self(f64x2_sub(self.0, b.0), f64x2_sub(self.1, b.1))
    }
}
impl Mul for Four {
    type Output = Self;
    #[inline]
    fn mul(self, b: Self) -> Self {
        Self(f64x2_mul(self.0, b.0), f64x2_mul(self.1, b.1))
    }
}
struct Strip<'a> {
    values: Vec<Four>,
    scratch: Vec<Four>,
    taps: &'a [Four],
    clamp: bool,
}
impl Strip<'_> {
    fn line(&mut self, n: usize) {
        let data = &mut self.values[..n];
        let zero = Four::splat(0.);
        let first = if self.clamp { data[0] } else { zero };
        let last = if self.clamp { data[n - 1] } else { zero };
        if let &[a, b, c, d, e, f, g, h, q, r, s, t, left, right] = self.taps {
            let tmp = &mut self.scratch[..n];
            let [mut x1, mut x2, mut x3] = [first; 3];
            let [mut y1, mut y2, mut y3, mut y4] = [first * left; 4];
            for (dest, &x) in tmp.iter_mut().zip(data.iter()) {
                let y = a * x + b * x1 + c * x2 + d * x3 - q * y1 - r * y2 - s * y3 - t * y4;
                *dest = y;
                (x1, x2, x3) = (x, x1, x2);
                (y1, y2, y3, y4) = (y, y1, y2, y3);
            }
            (x1, x2, x3) = (last, last, last);
            let mut x4 = last;
            [y1, y2, y3, y4] = [last * right; 4];
            for (v, &causal) in data.iter_mut().zip(tmp.iter()).rev() {
                let y = e * x1 + f * x2 + g * x3 + h * x4 - q * y1 - r * y2 - s * y3 - t * y4;
                (x1, x2, x3, x4) = (*v, x1, x2, x3);
                (y1, y2, y3, y4) = (y, y1, y2, y3);
                *v = causal + y;
            }
        } else {
            let k = self.taps;
            let radius = k.len() / 2;
            let padded = &mut self.scratch[..n + 2 * radius];
            padded[..radius].fill(first);
            padded[radius..radius + n].copy_from_slice(data);
            padded[radius + n..].fill(last);
            for (dest, window) in data.iter_mut().zip(padded.windows(k.len())) {
                *dest = k.iter().zip(window).fold(zero, |sum, (&a, &b)| sum + a * b);
            }
        }
    }
}

pub(super) fn filter(filter: &mut Gaussian<'_>, data: &mut [f32], w: usize, h: usize) {
    let size = w.max(h);
    let taps = filter
        .taps
        .iter()
        .map(|&v| Four::splat(v))
        .collect::<Vec<_>>();
    let mut work = Strip {
        values: vec![Four::splat(0.); size],
        scratch: vec![Four::splat(0.); size + taps.len()],
        taps: &taps,
        clamp: filter.clamp,
    };
    let mut batches = data.chunks_exact_mut(4 * w);
    for lines in &mut batches {
        let (a, rest) = lines.split_at_mut(w);
        let (b, rest) = rest.split_at_mut(w);
        let (c, d) = rest.split_at_mut(w);
        for (i, p) in work.values[..w].iter_mut().enumerate() {
            *p = Four::new(a[i], b[i], c[i], d[i]);
        }
        work.line(w);
        for (i, p) in work.values[..w].iter().enumerate() {
            [a[i], b[i], c[i], d[i]] = p.pixels();
        }
    }
    for line in batches.into_remainder().chunks_exact_mut(w) {
        filter.line(line);
    }
    let end = w / 4 * 4;
    for x in (0..end).step_by(4) {
        for (line, p) in data.chunks_exact(w).zip(&mut work.values) {
            let row = &line[x..x + 4];
            *p = Four::new(row[0], row[1], row[2], row[3]);
        }
        work.line(h);
        for (line, p) in data.chunks_exact_mut(w).zip(&work.values) {
            line[x..x + 4].copy_from_slice(&p.pixels());
        }
    }
    if end != w {
        let mut column = vec![0.; h];
        for i in end..w {
            for (row, v) in data.chunks_exact(w).zip(&mut column) {
                *v = row[i];
            }
            filter.line(&mut column);
            for (row, &v) in data.chunks_exact_mut(w).zip(&column) {
                row[i] = v;
            }
        }
    }
}
