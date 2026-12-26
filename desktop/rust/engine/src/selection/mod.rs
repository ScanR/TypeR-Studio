//! Quick Selection. Precompute contrast on a reduced page, cut a growing
//! window around the brush and refine just the boundary at print resolution.
mod graph;
mod stroke;

use graph::Graph;
use rayon::prelude::*;
use std::{f64::consts::SQRT_2, sync::LazyLock};
use stroke::Stroke;

pub struct Page {
    pixels: Vec<u8>,
    width: usize,
    height: usize,
    base: usize,
    step: usize,
    cw: usize,
    ch: usize,
    apart: Vec<[f32; 4]>,
    edge: Vec<f32>,
}
#[derive(Clone, Copy)]
struct Rect {
    x: usize,
    y: usize,
    w: usize,
    h: usize,
}
impl Rect {
    fn corners(x: usize, y: usize, x1: usize, y1: usize) -> Self {
        Self {
            x,
            y,
            w: x1 - x,
            h: y1 - y,
        }
    }
    fn index(self, x: usize, y: usize) -> Option<usize> {
        let x = x.wrapping_sub(self.x);
        let y = y.wrapping_sub(self.y);
        (x < self.w && y < self.h).then(|| y * self.w + x)
    }
}
struct Cut {
    rect: Rect,
    chosen: Vec<u8>,
    away: Vec<f32>,
}
struct Band {
    fine: usize,
    per: usize,
    map: Vec<usize>,
    cells: Vec<usize>,
    side: Vec<u8>,
    foot: Rect,
    brushed: Vec<u8>,
}
pub struct Selection {
    pub left: usize,
    pub top: usize,
    pub width: usize,
    pub height: usize,
    pub rough: bool,
    pub mask: Vec<u8>,
}
const DIR: [(isize, isize); 8] = [
    (1, 0),
    (1, 1),
    (0, 1),
    (-1, 1),
    (-1, 0),
    (-1, -1),
    (0, -1),
    (1, -1),
];
const OUT: usize = usize::MAX;
const MOST: usize = 2_500_000;
const LIVE: usize = 120_000;
const PER_STEP: f64 = 4095. / 1.7320508075688772;
static WEIGHTS: LazyLock<[f32; 4096]> = LazyLock::new(|| {
    std::array::from_fn(|i| {
        (0.018847 + 1. / (1. + (i as f64 / PER_STEP / 0.04845).powf(1.98549))) as f32
    })
});
fn weight(d: f64, ratio: f64, k: usize) -> f64 {
    WEIGHTS[4095.min((d * PER_STEP) as usize)] as f64 * ratio / if k & 1 != 0 { SQRT_2 } else { 1. }
}
fn cost(d: f64, ratio: f64) -> f64 {
    ratio * ratio * 0.004079 * (1. + 0.002651 * d.powf(0.98885))
}
fn distance(a: [f64; 3], b: [f64; 3]) -> f64 {
    let [x, y, z] = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    (x * x + y * y + z * z).sqrt()
}

impl Page {
    pub fn prepare(width: usize, height: usize, pixels: Vec<u8>) -> Option<Self> {
        let count = width.checked_mul(height)?;
        if count == 0
            || count > 256 * 1024 * 1024
            || width.max(height) > 300_000
            || count * 4 != pixels.len()
        {
            return None;
        }
        let base = if count <= 512 * 512 { 1 } else { 2 };
        let step = (((count as f64 / 450_000.).sqrt() / base as f64).ceil() as usize).max(1) * base;
        let (cw, ch) = (width.div_ceil(step), height.div_ceil(step));
        let mut page = Self {
            width,
            height,
            pixels,
            cw,
            ch,
            base,
            step,
            apart: Vec::new(),
            edge: Vec::new(),
        };
        let mut small = vec![[0f32; 3]; cw * ch];
        small.par_chunks_mut(cw).enumerate().for_each(|(cy, line)| {
            for (cx, a) in line.iter_mut().enumerate() {
                let (sum, n) = page.sums(cx, cy, step);
                let share = 1. / (255. * n);
                *a = sum.map(|c| (c * share) as f32);
            }
        });
        let pass = |input: &[[f32; 3]], stride: usize, size: usize| -> Vec<[f32; 3]> {
            input
                .par_iter()
                .enumerate()
                .map(|(i, center)| {
                    let x = (i / stride) % size;
                    let left = if x > 0 { &input[i - stride] } else { center };
                    let right = if x + 1 < size {
                        &input[i + stride]
                    } else {
                        center
                    };
                    std::array::from_fn(|c| {
                        ((left[c] as f64 + 2. * center[c] as f64 + right[c] as f64) / 4.) as f32
                    })
                })
                .collect()
        };
        let smooth = pass(&pass(&small, 1, cw), cw, ch);
        page.apart = vec![[0.; 4]; cw * ch];
        page.apart
            .par_chunks_mut(cw)
            .enumerate()
            .for_each(|(y, line)| {
                for (x, a) in line.iter_mut().enumerate() {
                    let i = y * cw + x;
                    for (k, &(dx, dy)) in DIR[..4].iter().enumerate() {
                        let nx = x.wrapping_add_signed(dx);
                        let ny = y.wrapping_add_signed(dy);
                        if nx >= cw || ny >= ch {
                            continue;
                        }
                        let j = ny * cw + nx;
                        let diff = |src: &[[f32; 3]]| {
                            distance(src[i].map(f64::from), src[j].map(f64::from))
                        };
                        a[k] = diff(&small).min(2. * diff(&smooth)) as f32;
                    }
                }
            });
        page.edge = vec![0f32; cw * ch];
        for (i, a) in page.apart.iter().enumerate() {
            for (k, &d) in a.iter().enumerate() {
                if d == 0. {
                    continue;
                }
                let (dx, dy) = DIR[k];
                let j = i.wrapping_add_signed(dy * cw as isize + dx);
                page.edge[i] = page.edge[i].max(d);
                page.edge[j] = page.edge[j].max(d);
            }
        }
        Some(page)
    }
    fn sums(&self, x: usize, y: usize, scale: usize) -> ([f64; 3], f64) {
        let x0 = x * scale;
        let y0 = y * scale;
        let x1 = (x0 + scale).min(self.width);
        let y1 = (y0 + scale).min(self.height);
        let mut sums = [0u32; 3];
        for y in y0..y1 {
            let offset = (y * self.width + x0) * 4;
            for p in self.pixels[offset..offset + 4 * (x1 - x0)]
                .as_chunks::<4>()
                .0
            {
                for i in 0..3 {
                    sums[i] += p[i] as u32;
                }
            }
        }
        (sums.map(f64::from), ((y1 - y0) * (x1 - x0)) as f64)
    }
    fn read(&self, x: usize, y: usize, fine: usize) -> [f64; 3] {
        if fine == 1 {
            let p = &self.pixels[(y * self.width + x) * 4..];
            return [p[0] as f64, p[1] as f64, p[2] as f64];
        }
        let (sum, n) = self.sums(x, y, fine);
        sum.map(|c| c / n)
    }
    fn window(&self, stroke: &Stroke, rect: Rect) -> Option<Cut> {
        let Rect { x: x0, y: y0, w, h } = rect;
        let n = w * h;
        let seeds = stroke.stamp(rect);
        if !seeds.contains(&1) {
            return None;
        }
        let away = distances(&seeds, w, h);
        let mut graph = Graph::new(n);
        let ratio = self.step as f64 / self.base as f64;
        for i in 0..n {
            if seeds[i] == 0 {
                graph.cost(i, cost(away[i] as f64 * ratio, ratio));
            }
            let x = i % w;
            let y = i / w;
            let apart = self.apart[(y + y0) * self.cw + x0 + x];
            for (k, &(dx, dy)) in DIR[..4].iter().enumerate() {
                let nx = x.wrapping_add_signed(dx);
                let ny = y.wrapping_add_signed(dy);
                if nx >= w || ny >= h {
                    continue;
                }
                let j = ny * w + nx;
                if seeds[i] != 0 && seeds[j] != 0 {
                    continue;
                }
                let link = weight(apart[k] as f64, ratio, k);
                if seeds[i] != 0 {
                    graph.seed(j, link);
                } else if seeds[j] != 0 {
                    graph.seed(i, link);
                } else {
                    graph.connect(i, j, k, link);
                }
            }
        }
        let mut chosen = graph.min_cut();
        for (c, s) in chosen.iter_mut().zip(seeds) {
            *c |= s;
        }
        Some(Cut { rect, chosen, away })
    }
    fn small(&self, stroke: &Stroke) -> Option<Cut> {
        let small = stroke.scaled(self.step);
        let Rect { x, y, w, h } = small.bounds(self.cw, self.ch)?;
        let mut margin = 48.max((small.radius * 2.).ceil() as usize);
        loop {
            let (x0, y0) = (x.saturating_sub(margin), y.saturating_sub(margin));
            let (x1, y1) = (self.cw.min(x + w + margin), self.ch.min(y + h + margin));
            let rect = Rect::corners(x0, y0, x1, y1);
            let cut = self.window(&small, rect)?;
            let side = &cut.chosen;
            let touches = (y0 > 0 && side[..rect.w].contains(&1))
                || (y1 < self.ch && side[side.len() - rect.w..].contains(&1))
                || (x0 > 0 && side.iter().step_by(rect.w).any(|&v| v != 0))
                || (x1 < self.cw && side[rect.w - 1..].iter().step_by(rect.w).any(|&v| v != 0));
            if !touches {
                return Some(cut);
            }
            margin *= 2;
        }
    }

    fn band(&self, cut: &Cut, stroke: &Stroke, fine: usize, limit: usize) -> Option<Band> {
        let Rect { x: x0, y: y0, w, h } = cut.rect;
        let per = self.step / fine;
        let (fw, fh) = (self.width.div_ceil(fine), self.height.div_ceil(fine));
        // Only a two-cell border needs the full-resolution graph. Stop
        // before allocating it when the live brush budget would be exceeded.
        let mut map = vec![OUT; w * h];
        let mut cells = Vec::new();
        for y in 0..h {
            for x in 0..w {
                let i = y * w + x;
                let mixed = (y.saturating_sub(2)..h.min(y + 3)).any(|ny| {
                    cut.chosen[ny * w + x.saturating_sub(2)..ny * w + w.min(x + 3)]
                        .contains(&(1 - cut.chosen[i]))
                });
                if mixed {
                    map[i] = cells.len();
                    cells.push(i);
                    if cells.len() * per * per > limit {
                        return None;
                    }
                }
            }
        }
        let small = stroke.scaled(fine);
        let foot = small.bounds(fw, fh)?;
        let brushed = small.stamp(foot);
        let touched = |x, y| foot.index(x, y).is_some_and(|i| brushed[i] != 0);
        let mut graph = Graph::new(cells.len() * per * per);
        let ratio = fine as f64 / self.base as f64;
        for (c, &cell) in cells.iter().enumerate() {
            let (cx, cy) = (x0 + cell % w, y0 + cell / w);
            let price = cost(
                cut.away[cell] as f64 * self.step as f64 / self.base as f64,
                ratio,
            );
            let edge = self.edge[cy * self.cw + cx];
            for ly in 0..per {
                let y = cy * per + ly;
                if y >= fh {
                    break;
                }
                for lx in 0..per {
                    let x = cx * per + lx;
                    if x >= fw {
                        break;
                    }
                    let p = (!touched(x, y)).then_some((c * per + ly) * per + lx);
                    if let Some(i) = p {
                        graph.cost(i, price);
                    }
                    let rgb = self.read(x, y, fine);
                    for (k, &(dx, dy)) in DIR.iter().enumerate() {
                        let qx = x.wrapping_add_signed(dx);
                        let qy = y.wrapping_add_signed(dy);
                        if qx >= fw || qy >= fh {
                            continue;
                        }
                        let (tx, ty) = (qx / per, qy / per);
                        let cell = cut.rect.index(tx, ty);
                        let qc = cell.map_or(OUT, |i| map[i]);
                        if k >= 4 && qc != OUT {
                            continue;
                        }
                        let covered = touched(qx, qy);
                        let q = if qc != OUT && !covered {
                            Some((qc * per + qy % per) * per + qx % per)
                        } else {
                            None
                        };
                        if p.is_none() && q.is_none() {
                            continue;
                        }
                        let sharp = distance(rgb, self.read(qx, qy, fine)) / 255.;
                        let seen = 2. * edge.max(self.edge[ty * self.cw + tx]) as f64;
                        let link = weight(sharp.min(seen), ratio, k);
                        match (p, q) {
                            (Some(i), Some(j)) => graph.connect(i, j, k, link),
                            (None, Some(j)) => graph.seed(j, link),
                            (Some(i), None)
                                if covered || cell.is_some_and(|j| cut.chosen[j] != 0) =>
                            {
                                graph.seed(i, link)
                            }
                            (Some(i), None) => graph.cost(i, link),
                            (None, None) => {}
                        }
                    }
                }
            }
        }
        Some(Band {
            fine,
            per,
            map,
            cells,
            side: graph.min_cut(),
            foot,
            brushed,
        })
    }

    fn pixels(&self, cut: Cut, band: Option<Band>, rough: bool) -> Option<Selection> {
        let Rect { x: x0, y: y0, w, h } = cut.rect;
        let (mut l, mut t, mut r, mut b) = (w, h, 0, 0);
        let in_band = |i: usize| band.as_ref().is_some_and(|v| v.map[i] != OUT);
        for (i, &chosen) in cut.chosen.iter().enumerate() {
            if chosen == 0 && !in_band(i) {
                continue;
            }
            let (x, y) = (i % w, i / w);
            l = l.min(x);
            t = t.min(y);
            r = r.max(x + 1);
            b = b.max(y + 1);
        }
        if r == 0 {
            return None;
        }
        let step = self.step;
        let (mut left, mut top) = ((x0 + l) * step, (y0 + t) * step);
        let (mut right, mut bottom) = ((x0 + r) * step, (y0 + b) * step);
        if let Some(ref band) = band {
            let Rect { x, y, w, h } = band.foot;
            left = left.min(x * band.fine);
            top = top.min(y * band.fine);
            right = right.max((x + w) * band.fine);
            bottom = bottom.max((y + h) * band.fine);
        }
        right = right.min(self.width);
        bottom = bottom.min(self.height);
        let (width, height) = (right - left, bottom - top);
        let mut mask = vec![0; width * height];
        let mut paint = |x: usize, y: usize, size: usize| {
            let len = right.min(x + size) - x;
            for ty in y..bottom.min(y + size) {
                let o = (ty - top) * width + x - left;
                mask[o..o + len].fill(1);
            }
        };
        for y in t..b {
            for x in l..r {
                let i = y * w + x;
                if cut.chosen[i] != 0 && !in_band(i) {
                    paint((x0 + x) * step, (y0 + y) * step, step);
                }
            }
        }
        if let Some(Band {
            fine,
            per,
            cells,
            side,
            foot,
            brushed,
            ..
        }) = band
        {
            for (c, cell) in cells.into_iter().enumerate() {
                let (x, y) = ((x0 + cell % w) * per, (y0 + cell / w) * per);
                for i in 0..per * per {
                    if side[c * per * per + i] != 0 {
                        paint((x + i % per) * fine, (y + i / per) * fine, fine);
                    }
                }
            }
            for (i, &b) in brushed.iter().enumerate() {
                if b != 0 {
                    paint(
                        (foot.x + i % foot.w) * fine,
                        (foot.y + i / foot.w) * fine,
                        fine,
                    );
                }
            }
        }
        Some(Selection {
            left,
            top,
            width,
            height,
            mask,
            rough,
        })
    }

    pub fn select(
        &self,
        points: &[[f32; 2]],
        size: f64,
        finished: bool,
        enhance: bool,
    ) -> Option<Selection> {
        if !(1.0..=2000.).contains(&size)
            || points.is_empty()
            || points.len() > 1_000_000
            || points
                .iter()
                .flatten()
                .any(|v| !v.is_finite() || v.abs() > 10_000_000.)
        {
            return None;
        }
        let stroke = Stroke::from_points(points, size, self.base);
        let cut = self.small(&stroke)?;
        let fine = if enhance { 1 } else { self.base };
        let mut band = None;
        if self.step > fine {
            band = self.band(&cut, &stroke, fine, if finished { MOST } else { LIVE });
        }
        if band.is_none() && finished && self.step > self.base && fine < self.base {
            band = self.band(&cut, &stroke, self.base, MOST);
        }
        let rough = band.is_none() && self.step > fine;
        self.pixels(cut, band, rough)
    }
}

// Forward and backward chamfer passes. Keep intermediates as doubles and
// round to single precision once per pixel, as in the document worker.
fn distances(seed: &[u8], w: usize, h: usize) -> Vec<f32> {
    let mut away: Vec<f32> = seed
        .iter()
        .map(|&s| if s != 0 { 0. } else { 1e9 })
        .collect();
    for reverse in [false, true] {
        for k in 0..w * h {
            let i = if reverse { w * h - 1 - k } else { k };
            if away[i] == 0. {
                continue;
            }
            let x = k % w;
            let mut d = away[i] as f64;
            let offset = |n| away[if reverse { i + n } else { i - n }] as f64;
            if x > 0 {
                d = d.min(offset(1) + 1.);
            }
            if k >= w {
                d = d.min(offset(w) + 1.);
                if x > 0 {
                    d = d.min(offset(w + 1) + SQRT_2);
                }
                if x + 1 < w {
                    d = d.min(offset(w - 1) + SQRT_2);
                }
            }
            away[i] = d as f32;
        }
    }
    away
}
