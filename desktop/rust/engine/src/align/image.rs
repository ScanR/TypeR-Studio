use super::math::Size;
use rayon::prelude::*;
use std::borrow::Cow;

#[derive(Clone)]
pub(super) struct Gray {
    pub w: usize,
    pub h: usize,
    pub d: Vec<f32>,
    pub v: Vec<u8>,
}

struct Axis {
    weights: Vec<f32>,
    spans: Vec<(usize, usize, usize)>,
}
impl Axis {
    fn new(n: usize, m: usize) -> Self {
        let k = n as f64 / m as f64;
        let mut weights = Vec::with_capacity(n + m);
        let mut spans = Vec::with_capacity(m);
        for i in 0..m {
            let a = i as f64 * k;
            let b = (n as f64).min((i + 1) as f64 * k);
            let start = a.floor() as usize;
            let from = weights.len();
            for j in start..n.min((b - 1e-9).ceil() as usize) {
                weights.push(((b.min((j + 1) as f64) - a.max(j as f64)) / k) as f32);
            }
            spans.push((start, from, weights.len()));
        }
        Self { weights, spans }
    }
    fn span(&self, i: usize) -> (usize, &[f32]) {
        let (start, a, b) = self.spans[i];
        (start, &self.weights[a..b])
    }
}

impl Gray {
    pub fn from_rgba(data: &[u8], [w, h]: Size) -> Self {
        let mut d = Vec::with_capacity(w * h);
        let mut v = Vec::with_capacity(w * h);
        for p in data.as_chunks::<4>().0 {
            let a = f64::from(p[3]) / 255.;
            let l = (0.299 * f64::from(p[0]) + 0.587 * f64::from(p[1]) + 0.114 * f64::from(p[2]))
                / 255.;
            d.push((a * l + (1. - a)) as f32);
            v.push(u8::from(p[3] >= 128));
        }
        Self { w, h, d, v }
    }
    pub fn size(&self) -> Size {
        [self.w, self.h]
    }
    pub fn resized(&self, size: Size) -> Cow<'_, Self> {
        if self.size() == size {
            return Cow::Borrowed(self);
        }
        let [w, h] = size;
        let x = Axis::new(self.w, w);
        let y = Axis::new(self.h, h);
        let mut tmp = vec![[0f32; 2]; w * self.h];
        tmp.par_chunks_exact_mut(w)
            .enumerate()
            .for_each(|(j, row)| {
                for (i, dst) in row.iter_mut().enumerate() {
                    let (start, weights) = x.span(i);
                    let mut d = 0.;
                    let mut v = 0.;
                    for (offset, &weight) in weights.iter().enumerate() {
                        let at = j * self.w + start + offset;
                        d += f64::from(self.d[at]) * f64::from(weight);
                        v += f64::from(self.v[at]) * f64::from(weight);
                    }
                    *dst = [d as f32, v as f32];
                }
            });
        let mut d = vec![0f32; w * h];
        let mut v = vec![0; w * h];
        d.par_chunks_exact_mut(w)
            .zip(v.par_chunks_exact_mut(w))
            .enumerate()
            .for_each(|(j, (row, valid))| {
                let (start, weights) = y.span(j);
                for i in 0..w {
                    let mut value = 0f32;
                    let mut cover = 0f32;
                    for (offset, &weight) in weights.iter().enumerate() {
                        let [gray, alpha] = tmp[(start + offset) * w + i];
                        value = (f64::from(value) + f64::from(gray) * f64::from(weight)) as f32;
                        cover = (f64::from(cover) + f64::from(alpha) * f64::from(weight)) as f32;
                    }
                    row[i] = value;
                    valid[i] = u8::from(f64::from(cover) > 0.999);
                }
            });
        Cow::Owned(Self { w, h, d, v })
    }
    pub fn smooth(&self, sigma: f64) -> Self {
        Self {
            d: blur(&self.d, self.size(), sigma),
            v: self.v.clone(),
            w: self.w,
            h: self.h,
        }
    }
    pub fn gradients(&self) -> (Vec<f32>, Vec<f32>) {
        let w = self.w;
        let h = self.h;
        let data = &self.d;
        let mut gx = vec![0.; w * h];
        let mut gy = vec![0.; w * h];
        for y in 0..h {
            let prev = y.saturating_sub(1) * w;
            let next = (y + 1).min(h - 1) * w;
            let fy = if y > 0 && y < h - 1 { 0.5 } else { 1. };
            for x in 0..w {
                let k = y * w + x;
                let left = k - usize::from(x > 0);
                let right = k + usize::from(x < w - 1);
                gx[k] = (data[right] - data[left]) * if x > 0 && x < w - 1 { 0.5 } else { 1. };
                gy[k] = (data[next + x] - data[prev + x]) * fy;
            }
        }
        (gx, gy)
    }
}
pub(super) fn kernel(sigma: f64) -> Vec<f64> {
    let radius = ((sigma * 3.).ceil() as i32).max(1);
    let mut sum = 0.;
    let mut out = (-radius..=radius)
        .map(|i| {
            let weight = (-f64::from(i * i) / (2. * sigma * sigma)).exp();
            sum += weight;
            f64::from(weight as f32)
        })
        .collect::<Vec<_>>();
    for v in &mut out {
        *v = f64::from((*v / sum) as f32);
    }
    out
}
pub(super) fn blur(src: &[f32], [w, h]: Size, sigma: f64) -> Vec<f32> {
    if sigma <= 0.1 {
        return src.to_owned();
    }
    let weights = kernel(sigma);
    let r = weights.len() / 2;
    let mut tmp = vec![0f32; w * h];
    let mut dst = vec![0f32; w * h];
    tmp.par_chunks_exact_mut(w)
        .zip(src.par_chunks_exact(w))
        .for_each(|(out, row)| {
            for (x, dst) in out.iter_mut().enumerate() {
                let mut s = 0.;
                if x >= r && x + r < w {
                    for (&v, &weight) in row[x - r..=x + r].iter().zip(&weights) {
                        s += f64::from(v) * weight;
                    }
                } else {
                    for (i, &weight) in weights.iter().enumerate() {
                        s += f64::from(row[(x + i).saturating_sub(r).min(w - 1)]) * weight;
                    }
                }
                *dst = s as f32;
            }
        });
    dst.par_chunks_exact_mut(w).enumerate().for_each_init(
        || vec![0f64; w],
        |sums, (y, row)| {
            sums.fill(0.);
            for (j, &weight) in weights.iter().enumerate() {
                let k = (y + j).saturating_sub(r).min(h - 1) * w;
                for (dst, &v) in sums.iter_mut().zip(&tmp[k..k + w]) {
                    *dst += f64::from(v) * weight;
                }
            }
            for (d, &v) in row.iter_mut().zip(sums.iter()) {
                *d = v as f32;
            }
        },
    );
    dst
}
