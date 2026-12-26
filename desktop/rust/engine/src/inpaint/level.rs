use super::{HALF, Level, Match};
use std::array;

pub(super) fn dilate(src: &[u8], w: usize, h: usize, r: usize) -> Vec<u8> {
    let mut tmp = vec![0u8; w * h];
    for y in 0..h {
        let row = y * w;
        for x in 0..w {
            if src[row + x] != 0 {
                tmp[row + x.saturating_sub(r)..row + w.min(x + r + 1)].fill(1);
            }
        }
    }
    let mut out = vec![0u8; w * h];
    for y in 0..h {
        let to = &mut out[y * w..(y + 1) * w];
        for yy in y.saturating_sub(r)..h.min(y + r + 1) {
            for (dst, &v) in to.iter_mut().zip(&tmp[yy * w..]) {
                *dst |= v;
            }
        }
    }
    out
}

impl Level {
    fn empty(w: usize, h: usize) -> Self {
        let n = w * h;
        Self {
            w,
            h,
            rgb: vec![[0.; 3]; n],
            hole: vec![0; n],
            known: vec![0; n],
            half: 0,
            band: vec![],
            sources: vec![],
            valid: vec![],
            nearest: vec![],
            grad: vec![],
            luma: vec![],
            conf: vec![],
        }
    }
    pub(super) fn new(w: usize, h: usize, data: &[u8], mask: &[u8], source: &[u8]) -> Self {
        let mut level = Self::empty(w, h);
        for (i, p) in data.as_chunks::<4>().0.iter().enumerate() {
            level.rgb[i] = [p[0] as f32, p[1] as f32, p[2] as f32];
            level.hole[i] = u8::from(mask[i] != 0);
            level.known[i] = u8::from(mask[i] == 0 && source[i] != 0 && p[3] >= 128);
        }
        level
    }
    pub(super) fn bounds(&self) -> Option<[usize; 4]> {
        let mut b = [self.w, 0, self.h, 0];
        for (i, &v) in self.hole.iter().enumerate() {
            if v == 0 {
                continue;
            }
            let (x, y) = (i % self.w, i / self.w);
            b[0] = b[0].min(x);
            b[1] = b[1].max(x);
            b[2] = b[2].min(y);
            b[3] = b[3].max(y);
        }
        (b[0] <= b[1]).then_some(b)
    }
    pub(super) fn coarser(&self) -> Self {
        const TAPS: [f64; 4] = [1., 3., 3., 1.];
        let mut out = Self::empty(self.w.div_ceil(2), self.h.div_ceil(2));
        for y in 0..out.h {
            for x in 0..out.w {
                let target = y * out.w + x;
                let mut sum = [0.; 3];
                let mut scale = 0.;
                let mut known = 0;
                let mut hole = 0;
                for fy in (2 * y).saturating_sub(1)..self.h.min(2 * y + 3) {
                    let dy = fy + 1 - 2 * y;
                    for fx in (2 * x).saturating_sub(1)..self.w.min(2 * x + 3) {
                        let dx = fx + 1 - 2 * x;
                        let i = fy * self.w + fx;
                        if (1..=2).contains(&dy) && (1..=2).contains(&dx) {
                            hole |= self.hole[i];
                            known |= self.known[i];
                        }
                        if self.hole[i] != 0 {
                            continue;
                        }
                        let k = TAPS[dx] * TAPS[dy];
                        for (v, c) in sum.iter_mut().zip(self.rgb[i]) {
                            *v += f64::from(c) * k;
                        }
                        scale += k;
                    }
                }
                if scale > 0. {
                    out.rgb[target] = sum.map(|v| (v / scale) as f32);
                }
                out.hole[target] = hole;
                out.known[target] = known & (1 - hole);
            }
        }
        out
    }

    pub(super) fn prepare(&mut self) {
        let (w, h) = (self.w, self.h);
        let stride = w + 1;
        let mut integral = vec![0u32; stride * (h + 1)];
        for y in 0..h {
            let mut row = 0;
            for x in 0..w {
                row += u32::from(1 - self.known[y * w + x]);
                integral[(y + 1) * stride + x + 1] = integral[y * stride + x + 1] + row;
            }
        }
        self.valid = vec![0; w * h];
        for r in (1..=HALF).rev() {
            let side = 2 * r + 1;
            self.half = r;
            for y in r..h.saturating_sub(r) {
                for x in r..w.saturating_sub(r) {
                    let a = (y - r) * stride + x - r;
                    let b = a + side * stride;
                    if integral[b + side] - integral[a + side] == integral[b] - integral[a] {
                        self.valid[y * w + x] = 1;
                        self.sources.push((y * w + x) as u32);
                    }
                }
            }
            if !self.sources.is_empty() {
                break;
            }
        }
        drop(integral);
        let r = self.half;
        let near = dilate(&self.hole, w, h, r);
        for y in r..h.saturating_sub(r) {
            for x in r..w.saturating_sub(r) {
                let i = y * w + x;
                if near[i] != 0 {
                    self.band.push(i as u32);
                }
            }
        }
        self.nearest = vec![Match::default(); w * h];
        self.grad = vec![[0.; 2]; w * h];
        self.luma = vec![0.; w * h];
        self.conf = self
            .known
            .iter()
            .map(|&v| if v == 1 { 1. } else { 0.05 })
            .collect();
    }
    pub(super) fn update_all(&mut self) {
        self.update(0, self.w - 1, 0, self.h - 1);
    }
    pub(super) fn update(&mut self, x0: usize, x1: usize, y0: usize, y1: usize) {
        let (w, h) = (self.w, self.h);
        for y in y0..=y1 {
            for i in y * w + x0..=y * w + x1 {
                let [r, g, b] = self.rgb[i].map(f64::from);
                self.luma[i] = (0.299 * r + 0.587 * g + 0.114 * b) as f32;
            }
        }
        for y in y0.saturating_sub(1)..=(h - 1).min(y1 + 1) {
            let top = y.saturating_sub(1) * w;
            let bottom = (y + 1).min(h - 1) * w;
            for x in x0.saturating_sub(1)..=(w - 1).min(x1 + 1) {
                let left = y * w + x.saturating_sub(1);
                let right = y * w + (x + 1).min(w - 1);
                self.grad[y * w + x] = [
                    (self.luma[right] - self.luma[left]) * 0.5,
                    (self.luma[bottom + x] - self.luma[top + x]) * 0.5,
                ];
            }
        }
    }

    pub(super) fn diffuse(&mut self) {
        let (w, h) = (self.w, self.h);
        let near = dilate(&self.hole, w, h, 1);
        let mut sum = [0.; 3];
        let mut list = vec![];
        let mut n = 0usize;
        for (i, &v) in near.iter().enumerate() {
            if self.hole[i] != 0 {
                list.push(i);
                continue;
            }
            if v == 0 {
                continue;
            }
            for (s, c) in sum.iter_mut().zip(self.rgb[i]) {
                *s += f64::from(c);
            }
            n += 1;
        }
        if n == 0 {
            return;
        }
        let mean = sum.map(|v| (v / n as f64) as f32);
        for &i in &list {
            self.rgb[i] = mean;
        }
        let mut next = vec![[0f32; 3]; list.len()];
        for _ in 0..120 {
            let mut moved = 0f64;
            for (&i, p) in list.iter().zip(&mut next) {
                let (x, y) = (i % w, i / w);
                let prev = if x == 0 { i } else { i - 1 };
                let after = if x + 1 < w { i + 1 } else { i };
                let up = if y == 0 { i } else { i - w };
                let down = if y + 1 < h { i + w } else { i };
                for (c, v) in p.iter_mut().enumerate() {
                    let value = (f64::from(self.rgb[prev][c])
                        + f64::from(self.rgb[after][c])
                        + f64::from(self.rgb[up][c])
                        + f64::from(self.rgb[down][c]))
                        * 0.25;
                    moved = moved.max((value - f64::from(self.rgb[i][c])).abs());
                    *v = value as f32;
                }
            }
            for (&i, &p) in list.iter().zip(&next) {
                self.rgb[i] = p;
            }
            if moved < 0.1 {
                break;
            }
        }
    }

    pub(super) fn refine(&mut self, coarse: &Self) {
        let parent = |at: usize, limit: usize| {
            let p = (at as f64 * 0.5 - 0.25).clamp(0., (limit - 1) as f64);
            (p as usize, (p as usize + 1).min(limit - 1), p.fract())
        };
        for y in 0..self.h {
            let (y0, y1, fy) = parent(y, coarse.h);
            for x in 0..self.w {
                let i = y * self.w + x;
                if self.hole[i] == 0 {
                    continue;
                }
                let (x0, x1, fx) = parent(x, coarse.w);
                self.rgb[i] = array::from_fn(|c| {
                    let row = |ty: usize| {
                        f64::from(coarse.rgb[ty * coarse.w + x0][c]) * (1. - fx)
                            + f64::from(coarse.rgb[ty * coarse.w + x1][c]) * fx
                    };
                    (row(y0) * (1. - fy) + row(y1) * fy) as f32
                });
                self.conf[i] = coarse.conf[(y / 2) * coarse.w + x / 2] * 0.5;
            }
        }
        for &t in &self.band {
            let t = t as usize;
            let (x, y) = (t % self.w, t / self.w);
            let parent = coarse.nearest[(y / 2) * coarse.w + x / 2];
            if parent.x < 0 {
                continue;
            }
            let qx = parent.x as usize * 2 + ((x & 1) ^ usize::from(parent.mirror));
            let qy = parent.y as usize * 2 + (y & 1);
            if qx >= self.w || qy >= self.h || self.valid[qy * self.w + qx] == 0 {
                continue;
            }
            self.nearest[t] = Match {
                x: qx as i32,
                y: qy as i32,
                mirror: parent.mirror,
                d: f32::INFINITY,
            };
        }
    }
}
