//! Recover the inside of a balloon whose outline has a gap. Work on
//! partially covered cells conservatively, then re-cut the opened region
//! from the source mask to preserve all of the original pixel edges.
mod cut;
use crate::{pixels, wand::relax};
use std::cell::RefCell;

const RADII: [f64; 7] = [0.004, 0.008, 0.012, 0.016, 0.02, 0.025, 0.03];

#[derive(Default)]
struct Grid {
    page: [usize; 2],
    w: usize,
    h: usize,
    step: usize,
    origin: usize,
    point: [i32; 2],
    mask: [i32; 4],
    inside: Vec<u8>,
    ink: Vec<u8>,
    depth: Vec<u16>,
    back: Vec<u16>,
    grown: Vec<u8>,
    seen: Vec<u8>,
    queue: Vec<usize>,
    cut: Vec<u8>,
    level: usize,
    previous: usize,
}

fn visit(i: usize, w: usize, n: usize, mut push: impl FnMut(usize)) {
    let x = i % w;
    if x > 0 {
        push(i - 1);
    }
    if x + 1 < w {
        push(i + 1);
    }
    if i >= w {
        push(i - w);
    }
    if i + w < n {
        push(i + w);
    }
}

fn bounds(cells: &[usize], w: usize) -> [usize; 4] {
    let (mut l, mut t, mut r, mut b) = (w, usize::MAX, 0, 0);
    for &i in cells {
        let x = i % w;
        let y = i / w;
        l = l.min(x);
        r = r.max(x + 1);
        t = t.min(y);
        b = b.max(y + 1);
    }
    [l, t, r, b]
}

fn extend(queue: &mut Vec<usize>, marks: &mut [u8], w: usize, include: impl Fn(usize) -> bool) {
    let mut head = 0;
    while head < queue.len() {
        visit(queue[head], w, marks.len(), |i| {
            if marks[i] == 0 && include(i) {
                marks[i] = 1;
                queue.push(i);
            }
        });
        head += 1;
    }
}

fn distances(dist: &mut Vec<u16>, w: usize, h: usize, edge: bool, zero: impl Fn(usize) -> bool) {
    dist.clear();
    dist.extend((0..w * h).map(|i| if zero(i) { 0 } else { 30000 }));
    relax(dist, w, h, edge, false);
    relax(dist, w, h, false, true);
}

impl Grid {
    fn prepare(&mut self, mask: &[u8], x: f64, y: f64) -> bool {
        let [pw, ph] = self.page;
        let [left, top, mw, mh] = self.mask;
        let s = pw.max(ph).div_ceil(1200);
        let (w, h) = (pw.div_ceil(s), ph.div_ceil(s));
        let n = w * h;
        self.w = w;
        self.h = h;
        self.step = s;
        self.level = 0;
        self.previous = 0;
        self.point = [(x + 0.5).floor() as i32, (y + 0.5).floor() as i32];
        self.inside.resize(n, 0);
        self.inside.fill(0);
        let x0 = left.max(0) as usize;
        let x1 = (left + mw).clamp(0, pw as i32) as usize;
        for py in top.max(0)..(top + mh).min(ph as i32) {
            let row = (py - top) as usize * mw as usize;
            let grid = py as usize / s * w;
            for px in x0..x1 {
                if mask[row + (px as i32 - left) as usize] != 0 {
                    let a = &mut self.inside[grid + px / s];
                    *a = a.wrapping_add(1);
                }
            }
        }
        for y in 0..h {
            let height = s.min(ph - y * s);
            for x in 0..w {
                let p = &mut self.inside[y * w + x];
                *p = u8::from(*p as usize == height * s.min(pw - x * s));
            }
        }
        let cx = ((x / s as f64) as usize).min(w - 1);
        let cy = ((y / s as f64) as usize).min(h - 1);
        let mut nearest = usize::MAX;
        for py in cy.saturating_sub(3)..=(cy + 3).min(h - 1) {
            for px in cx.saturating_sub(3)..=(cx + 3).min(w - 1) {
                if self.inside[py * w + px] == 0 {
                    continue;
                }
                let d = px.abs_diff(cx).pow(2) + py.abs_diff(cy).pow(2);
                if d < nearest {
                    nearest = d;
                    self.origin = py * w + px;
                }
            }
        }
        if nearest == usize::MAX {
            return false;
        }
        self.grown.resize(n, 0);
        self.seen.resize(n, 0);
        self.seen.fill(0);
        self.ink.resize(n, 0);
        self.ink.fill(0);
        let long = pw as f64 * 0.045 / s as f64;
        for i in 0..n {
            if self.inside[i] != 0 || self.seen[i] != 0 {
                continue;
            }
            self.queue.clear();
            self.queue.push(i);
            self.seen[i] = 1;
            extend(&mut self.queue, &mut self.seen, w, |j| self.inside[j] == 0);
            let [l, t, r, b] = bounds(&self.queue, w);
            if (r - l).max(b - t) as f64 >= long {
                for &j in &self.queue {
                    self.ink[j] = 1;
                }
            }
        }
        distances(&mut self.depth, w, h, true, |i| self.inside[i] == 0);
        true
    }
    fn seed(&mut self, r: usize) -> Option<usize> {
        let (w, h) = (self.w, self.h);
        let (x0, y0) = (self.origin % w, self.origin / w);
        self.queue.clear();
        self.queue.push(self.origin);
        self.seen.fill(0);
        self.seen[self.origin] = 1;
        let mut head = 0;
        while head < self.queue.len() {
            let i = self.queue[head];
            head += 1;
            if self.depth[i] as usize > 3 * r {
                return Some(i);
            }
            let (x, y) = (i % w, i / w);
            for b in y.saturating_sub(1)..=(y + 1).min(h - 1) {
                for a in x.saturating_sub(1)..=(x + 1).min(w - 1) {
                    let j = b * w + a;
                    if self.seen[j] == 0
                        && self.inside[j] != 0
                        && x0.abs_diff(a).max(y0.abs_diff(b)) <= r + 2
                    {
                        self.seen[j] = 1;
                        self.queue.push(j);
                    }
                }
            }
        }
        None
    }
    fn opens(&self, [l, t, r, b]: [usize; 4]) -> bool {
        let [w, h] = self.page.map(|v| v as f64);
        let sw = ((r - l) * self.step) as f64;
        let sh = ((b - t) * self.step) as f64;
        sw >= w * 0.94 && sh >= (w * 0.7).min(h * 0.6) || sh >= h * 0.96 && sw >= w * 0.6
    }
    fn recover(&mut self, mask: &[u8]) -> Option<[usize; 4]> {
        let (w, h) = (self.w, self.h);
        while let Some(&share) = RADII.get(self.level) {
            self.level += 1;
            let radius = ((self.page[0] as f64 * share / self.step as f64 + 0.5) as usize).max(1);
            if radius == self.previous {
                continue;
            }
            self.previous = radius;
            let seed = self.seed(radius)?;
            self.grown.fill(0);
            self.grown[seed] = 1;
            self.queue.clear();
            self.queue.push(seed);
            extend(&mut self.queue, &mut self.grown, w, |j| {
                self.depth[j] as usize > radius * 3
            });
            if self.opens(bounds(&self.queue, w)) {
                continue;
            }
            distances(&mut self.back, w, h, false, |i| self.grown[i] != 0);
            for i in 0..w * h {
                if self.inside[i] != 0 && self.back[i] as usize <= 3 * radius {
                    self.grown[i] = 1;
                }
            }
            if self.drawing() {
                continue;
            }
            if let Some(b) = self.crop(mask) {
                return Some(b);
            }
        }
        None
    }
}
thread_local! {static LEAK:RefCell<Grid>=RefCell::default();}

#[unsafe(no_mangle)]
pub extern "C" fn leak_prepare(
    pw: usize,
    ph: usize,
    left: i32,
    top: i32,
    w: usize,
    h: usize,
    x: f64,
    y: f64,
) -> i32 {
    pixels::with(|p| {
        LEAK.with_borrow_mut(|grid| {
            if crate::area(w, h) != Some(p.mask.len())
                || pw == 0
                || ph == 0
                || pw.max(ph).max(w).max(h) > 300000
                || left.unsigned_abs() > 300000
                || top.unsigned_abs() > 300000
                || x.abs() > 1e6
                || y.abs() > 1e6
                || !x.is_finite()
                || !y.is_finite()
            {
                return -1;
            }
            grid.page = [pw, ph];
            grid.mask = [left, top, w as i32, h as i32];
            i32::from(grid.prepare(&p.mask, x, y))
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn leak_next() -> *const u8 {
    pixels::with(|p| {
        LEAK.with_borrow_mut(|grid| {
            if let Some(b) = grid.recover(&p.mask) {
                p.bounds = b;
                grid.cut.as_ptr()
            } else {
                std::ptr::null()
            }
        })
    })
}
