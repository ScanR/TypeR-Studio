use super::{Render, reset, wrap};
#[derive(Default)]
pub(super) struct Scratch {
    best: Vec<f32>,
    offsets: Vec<usize>,
    crossings: Vec<f64>,
    pub owner: Vec<i32>,
    pub inside: Vec<u8>,
    pub turn: Vec<f32>,
}
impl Render<'_> {
    pub(super) fn contour(&mut self) -> bool {
        let f = &self.area;
        let (w, h) = (f.w, f.h);
        let b = &self.model;
        let p = &self.shape;
        let n = p.count;
        let s = &mut self.scratch;
        reset(&mut s.best, w * h, 1e20);
        reset(&mut s.owner, w * h, -1);
        reset(&mut s.turn, n, 0.);
        let radius = (b.band.max(b.inner) + 2.).ceil();
        let sign = if p.invert { -1. } else { 1. };
        // Every cell near the contour remembers the closest sample. The
        // comparison is f64 against stored f32, including at a tie.
        for k in 0..n {
            let turn = |i: usize| wrap(p.angle[(k + i) % n] - p.angle[(k + n - i) % n]) * sign;
            let wide = turn(7);
            let close = turn(3);
            let corner = if close > wide * 0.6 { wide as f32 } else { 0. };
            s.turn[k] = corner;
            let reach = if corner as f64 > 0.45 {
                (b.band * (1. / (corner as f64 * 0.5).min(1.2).cos()).min(4.5) + 2.).ceil()
            } else {
                radius
            };
            let (qx, qy) = (p.x[k], p.y[k]);
            let x0 = (qx - reach - f.left).floor() as usize;
            let x1 = ((qx + reach - f.left).ceil() as isize + 1).clamp(0, w as isize) as usize;
            let y0 = (qy - reach - f.top).floor() as usize;
            let y1 = ((qy + reach - f.top).ceil() as isize + 1).clamp(0, h as isize) as usize;
            if x0 >= x1 || y0 >= y1 {
                continue;
            }
            for y in y0..y1 {
                let dy = y as f64 + f.top + 0.5 - qy;
                let start = y * w;
                for x in x0..x1 {
                    let dx = x as f64 + f.left + 0.5 - qx;
                    let d = dx * dx + dy * dy;
                    let i = start + x;
                    if d < s.best[i] as f64 {
                        s.best[i] = d as f32;
                        s.owner[i] = k as i32;
                    }
                }
            }
        }
        // Scanline crossings, stored compactly by row. Fill from the end
        // so the counts become start offsets without a second index.
        reset(&mut s.inside, w * h, 0);
        reset(&mut s.offsets, h + 1, 0);
        let end = |k: usize| ((p.y[k] - f.top - 0.5).ceil() as usize).min(h);
        let mut b = end(n - 1);
        let mut total = 0usize;
        for i in 0..n {
            let a = end(i);
            total += a.abs_diff(b);
            if total > 16 * 1024 * 1024 {
                return false;
            }
            for y in a.min(b)..a.max(b) {
                s.offsets[y] += 1;
            }
            b = a;
        }
        let mut sum = 0;
        for i in &mut s.offsets {
            sum += *i;
            *i = sum;
        }
        s.crossings.resize(sum, 0.);
        for i in 0..n {
            let j = p.previous(i);
            let a = end(i);
            for y in a.min(b)..a.max(b) {
                let x = p.x[i]
                    + (p.x[j] - p.x[i]) * (y as f64 + f.top + 0.5 - p.y[i]) / (p.y[j] - p.y[i]);
                s.offsets[y] -= 1;
                s.crossings[s.offsets[y]] = x;
            }
            b = a;
        }
        for y in 0..h {
            let row = &mut s.crossings[s.offsets[y]..s.offsets[y + 1]];
            row.sort_unstable_by(f64::total_cmp);
            for pair in row.as_chunks::<2>().0 {
                let a = (pair[0] - f.left - 0.5).ceil() as usize;
                let b =
                    ((pair[1] - f.left - 0.5).floor() as isize + 1).clamp(0, w as isize) as usize;
                if a < b {
                    s.inside[y * w + a..y * w + b].fill(1);
                }
            }
        }
        true
    }
}
