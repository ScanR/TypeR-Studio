//! Restore local contrast in a generated region, and recover a periodic
//! screen only where both its surrounding pattern and tonal range support it.
mod lattice;
mod phase;
mod tile;
mod transfer;
use crate::{blur, byte};
use rayon::prelude::*;
type Point = [f64; 2];
fn length([x, y]: Point) -> f64 {
    x.hypot(y)
}
fn dot([x, y]: Point, [sx, sy]: Point) -> f64 {
    x * sx + y * sy
}
#[derive(Clone, Copy)]
struct Grid {
    w: usize,
    h: usize,
}
impl Grid {
    fn point(self, p: usize) -> Point {
        [(p % self.w) as f64, (p / self.w) as f64]
    }
    fn index(self, x: i32, y: i32) -> Option<usize> {
        ((x as usize) < self.w && (y as usize) < self.h).then(|| y as usize * self.w + x as usize)
    }
    fn in_place(self, plane: &mut [f32], tmp: &mut [f32], r: usize, passes: u8) {
        for _ in 0..passes {
            blur::horizontal(plane, tmp, self.w, r);
            blur::vertical(tmp, plane, self.w, self.h, r);
        }
    }
    fn blur(self, plane: &[f32], r: usize, passes: u8) -> Vec<f32> {
        let mut out = vec![0.; plane.len()];
        let mut tmp = vec![0.; plane.len()];
        for pass in 0..passes {
            blur::horizontal(if pass == 0 { plane } else { &out }, &mut tmp, self.w, r);
            blur::vertical(&tmp, &mut out, self.w, self.h, r);
        }
        out
    }
    // Outside distance in the four-neighbour metric. Zero marks the hole,
    // a one-pixel fringe is left out of all training samples.
    fn distances(self, inside: &[f32]) -> Vec<u16> {
        let mut out: Vec<u16> = inside
            .iter()
            .map(|&v| if v == 0. { u16::MAX } else { 0 })
            .collect();
        let n = out.len();
        for rev in [false, true] {
            let at = |p: usize| if rev { n - 1 - p } else { p };
            for y in 0..self.h {
                for x in 0..self.w {
                    let p = y * self.w + x;
                    let mut d = out[at(p)];
                    if d == 0 {
                        continue;
                    }
                    if x > 0 {
                        d = d.min(out[at(p - 1)].saturating_add(1));
                    }
                    if y > 0 {
                        d = d.min(out[at(p - self.w)].saturating_add(1));
                    }
                    out[at(p)] = d;
                }
            }
        }
        out
    }
    fn smooth(self, p: usize, base: &[f32]) -> bool {
        let x = p % self.w;
        let y = p / self.w;
        if x == 0 || x + 1 == self.w || y == 0 || y + 1 == self.h {
            return false;
        }
        let dx = base[p + 1] as f64 - base[p - 1] as f64;
        let dy = base[p + self.w] as f64 - base[p - self.w] as f64;
        dx.hypot(dy) < 14.
    }
}
fn gray(image: &[u8]) -> Vec<f32> {
    image
        .par_chunks_exact(4)
        .with_min_len(16384)
        .map(|px| (px[0] as f64 * 0.299 + px[1] as f64 * 0.587 + px[2] as f64 * 0.114) as f32)
        .collect()
}
struct Contrast {
    bins: [usize; 511],
    count: usize,
    sum_sq: f64,
}
impl Contrast {
    fn new() -> Self {
        Self {
            bins: [0; 511],
            count: 0,
            sum_sq: 0.,
        }
    }
    fn add(&mut self, delta: f64) {
        self.bins[(delta + 255.5).clamp(0., 510.) as usize] += 1;
        self.count += 1;
        self.sum_sq += delta * delta;
    }
    fn spread(&self) -> f64 {
        if self.count < 400 {
            return 0.;
        }
        let at = |share: f64| {
            let mut seen = 0;
            self.bins
                .iter()
                .position(|v| {
                    seen += v;
                    seen as f64 >= self.count as f64 * share
                })
                .unwrap_or(510)
        };
        (at(0.9) - at(0.1)) as f64
    }
}
struct Band {
    grid: Grid,
    active: Vec<usize>,
    valid: Vec<bool>,
    dist: Vec<u16>,
}
impl Band {
    fn new(grid: Grid, inside: &[f32], smooth: &[f32]) -> Option<Self> {
        let dist = grid.distances(inside);
        let ring: Vec<_> = dist
            .iter()
            .enumerate()
            .filter_map(|(i, d)| (2..=32).contains(d).then_some(i))
            .collect();
        if ring.len() < 250 {
            return None;
        }
        let mut active: Vec<_> = ring
            .iter()
            .copied()
            .filter(|&p| grid.smooth(p, smooth))
            .collect();
        if active.len() < 250 {
            active.clone_from(&ring);
        }
        let mut valid = vec![false; inside.len()];
        for &p in &active {
            valid[p] = true;
        }
        Some(Self {
            grid,
            active,
            valid,
            dist,
        })
    }
}
fn sharpen(grid: Grid, pixels: &mut [u8], inside: &[f32], fade: &[f32], gain: f64) {
    if gain <= 1.02 {
        return;
    }
    let mut plane = vec![0.; inside.len()];
    for c in 0..3 {
        for (dst, p) in plane.iter_mut().zip(pixels.as_chunks::<4>().0) {
            *dst = p[c] as f32;
        }
        let low = grid.blur(&plane, 1, 2);
        for (i, p) in pixels.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            if inside[i] == 0. {
                continue;
            }
            let amount = fade[i] as f64 * (gain - 1.);
            let v = plane[i] as f64;
            p[c] = byte(v + (v - low[i] as f64) * amount);
        }
    }
}

pub fn restore(pixels: &mut [u8], page: &[u8], mask: &[u8], w: usize, h: usize) {
    let Some(n) = w.checked_mul(h) else {
        return;
    };
    if n == 0
        || n > 4_194_304
        || w > 131072
        || h > 131072
        || [pixels.len(), page.len(), mask.len()] != [n * 4; 3]
    {
        return;
    }
    let grid = Grid { w, h };
    let inside: Vec<_> = mask
        .as_chunks::<4>()
        .0
        .iter()
        .map(|p| if p[3] == 0 { 0. } else { 1. })
        .collect();
    if !inside.contains(&1.) || !inside.contains(&0.) {
        return;
    }
    let (page_gray, image_gray) = rayon::join(|| gray(page), || gray(pixels));
    let (page_low, image_low) = rayon::join(
        || grid.blur(&page_gray, 1, 2),
        || grid.blur(&image_gray, 1, 2),
    );
    let (near, edge) = rayon::join(|| grid.blur(&inside, 12, 1), || grid.blur(&inside, 2, 1));
    let fade = grid.blur(&edge, 2, 1);
    let mut around = Contrast::new();
    let mut within = Contrast::new();
    for p in 0..n {
        if inside[p] == 0. && near[p] > 0. && edge[p] == 0. {
            around.add(page_gray[p] as f64 - page_low[p] as f64);
        }
        if fade[p] as f64 > 0.999 {
            within.add(image_gray[p] as f64 - image_low[p] as f64);
        }
    }
    drop((near, edge));
    if around.spread() >= 6. && within.spread() >= 6. {
        sharpen(
            grid,
            pixels,
            &inside,
            &fade,
            (around.spread() / within.spread()).min(2.),
        );
    }
    if around.spread() < 6.
        && (around.count == 0 || (around.sum_sq / around.count as f64).sqrt() < 3.5)
    {
        return;
    }
    drop((fade, image_gray, image_low));
    let smooth = grid.blur(&page_gray, 3, 2);
    let Some(band) = Band::new(grid, &inside, &smooth) else {
        return;
    };
    let Some(found) = lattice::detect(&band, &page_gray, &page_low, &smooth) else {
        return;
    };
    drop((page_low, smooth));
    let Some(screen) = phase::Screen::fit(&band, &page_gray, found) else {
        return;
    };
    transfer::apply(&band, screen, pixels, page, &inside, &page_gray);
}
