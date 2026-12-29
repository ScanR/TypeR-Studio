use super::{Pixel, Rect, Settings, Tiles, Tool, mix};

#[derive(Default)]
pub(super) struct Scratch {
    src: Vec<Pixel>,
    temp: Vec<Pixel>,
    blurred: Vec<Pixel>,
}
// Keep the running sums in doubles between float stores. The edge
// extension and the two passes match the editor's feathering at page edges.
fn boxes(src: &[Pixel], out: &mut [Pixel], w: usize, h: usize, r: usize, vertical: bool) {
    let (n, lines, step, across) = if vertical { (h, w, w, 1) } else { (w, h, 1, w) };
    let norm = 1. / (2 * r + 1) as f64;
    for line in 0..lines {
        let base = line * across;
        let mut sums = src[base].map(|v| v as f64 * r as f64);
        for k in 0..=r {
            let p = src[base + k.min(n - 1) * step];
            for i in 0..4 {
                sums[i] += p[i] as f64;
            }
        }
        for k in 0..n {
            out[base + k * step] = sums.map(|v| (v * norm) as f32);
            let add = src[base + (k + r + 1).min(n - 1) * step];
            let sub = src[base + k.saturating_sub(r) * step];
            for i in 0..4 {
                sums[i] += add[i] as f64 - sub[i] as f64;
            }
        }
    }
}

impl Scratch {
    pub fn filter(&mut self, tiles: &mut Tiles, rect: Rect, weights: &[f32], opts: &Settings) {
        let all = tiles.expand(rect, opts.halo());
        let (w, h) = (all.w, all.h);
        let n = w * h;
        self.src.resize(n, [0.; 4]);
        self.temp.resize(n, [0.; 4]);
        self.blurred.resize(n, [0.; 4]);
        tiles.read(all, &mut self.src);
        boxes(&self.src, &mut self.temp, w, h, opts.radius, false);
        boxes(&self.temp, &mut self.blurred, w, h, opts.radius, true);
        boxes(&self.blurred, &mut self.temp, w, h, opts.radius, false);
        boxes(&self.temp, &mut self.blurred, w, h, opts.radius, true);
        let sharp = opts.tool == Tool::Sharpen;
        if sharp {
            // The last blur pass has released temp. Reuse it for the
            // unassociated colours. Ignore fully transparent neighbours.
            for (p, v) in self.src.iter().zip(&mut self.temp) {
                let s = if p[3] > 0. {
                    1. / p[3] as f64
                } else {
                    f64::NAN
                };
                *v = p.map(|x| (x as f64 * s) as f32);
            }
        }
        let base = (rect.top - all.top) * w + rect.left - all.left;
        tiles.modify(rect, weights, |i, p, k| {
            if k <= 0. {
                return;
            }
            let j = base + (i / rect.w) * w + i % rect.w;
            let soft = self.blurred[j];
            if !sharp {
                *p = mix(*p, soft, k, opts.lock).map(|v| v as f32);
            } else if p[3] > 0. {
                let (x, y) = (j % w, j / w);
                let mut lo = self.temp[j];
                let mut hi = lo;
                for yy in y.saturating_sub(1)..=(y + 1).min(h - 1) {
                    for xx in x.saturating_sub(1)..=(x + 1).min(w - 1) {
                        let neighbour = self.temp[yy * w + xx];
                        for c in 0..3 {
                            if neighbour[c] < lo[c] {
                                lo[c] = neighbour[c];
                            } else if neighbour[c] > hi[c] {
                                hi[c] = neighbour[c];
                            }
                        }
                    }
                }
                for c in 0..3 {
                    let v = self.temp[j][c] as f64;
                    let blurred = if soft[3] > 0. {
                        soft[c] as f64 / soft[3] as f64
                    } else {
                        v
                    };
                    let high = (v + (v - blurred)).clamp(lo[c] as f64, hi[c] as f64);
                    p[c] = ((v + (high - v) * k) * p[3] as f64) as f32;
                }
            }
        })
    }
}
