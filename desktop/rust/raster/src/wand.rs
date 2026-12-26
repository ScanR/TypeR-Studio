//! Contiguous four-neighbour scanline fill and Magic Wand distance transforms.
use crate::pixels::{Pixel, with};

struct Fill<'a> {
    pixels: &'a [Pixel],
    mask: &'a mut [u8],
    bounds: [usize; 4],
    label: u8,
    area: usize,
    seed: Pixel,
    tolerance: u8,
    alpha: bool,
    w: usize,
}
impl Fill<'_> {
    #[inline]
    fn matches(&self, i: usize) -> bool {
        if self.mask[i] != 0 {
            return false;
        }
        let p = self.pixels[i];
        if self.alpha {
            if (self.seed[3] | p[3]) == 0 {
                return true;
            }
            if self.seed[3].abs_diff(p[3]) > self.tolerance {
                return false;
            }
        }
        self.seed[0].abs_diff(p[0]) <= self.tolerance
            && self.seed[1].abs_diff(p[1]) <= self.tolerance
            && self.seed[2].abs_diff(p[2]) <= self.tolerance
    }
    fn mark(&mut self, y: usize, start: usize, end: usize) {
        let [left, top, right, bottom] = self.bounds;
        let row = y * self.w;
        self.bounds = [
            left.min(start - row),
            top.min(y),
            right.max(end - row - 1),
            bottom.max(y),
        ];
        self.mask[start..end].fill(self.label);
        self.area += end - start;
    }
    fn visit(&mut self, contiguous: bool, first: usize, h: usize) {
        if !contiguous {
            for y in 0..h {
                let end = (y + 1) * self.w;
                let mut i = end - self.w;
                while i < end {
                    if !self.matches(i) {
                        i += 1;
                        continue;
                    }
                    let x = i;
                    i += 1;
                    while i < end && self.matches(i) {
                        i += 1;
                    }
                    self.mark(y, x, i);
                }
            }
            return;
        }
        let mut stack = vec![first];
        while let Some(i) = stack.pop() {
            if !self.matches(i) {
                continue;
            }
            let y = i / self.w;
            let row = y * self.w;
            let mut start = i;
            let mut end = i + 1;
            while start > row && self.matches(start - 1) {
                start -= 1;
            }
            while end < row + self.w && self.matches(end) {
                end += 1;
            }
            self.mark(y, start, end);
            for ny in [y.wrapping_sub(1), y + 1] {
                if ny >= h {
                    continue;
                }
                let mut connected = false;
                for j in (ny * self.w + start - row)..(ny * self.w + end - row) {
                    let now = self.matches(j);
                    if now && !connected {
                        stack.push(j);
                    }
                    connected = now;
                }
            }
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wand(w: usize, h: usize, x: usize, y: usize, tolerance: u32, flags: u32) -> u32 {
    with(|s| {
        if crate::area(w, h) != Some(s.src.len()) || s.mask.len() != s.src.len() || x >= w || y >= h
        {
            return 0;
        }
        let start = y * w + x;
        s.mask.fill(0);
        let mut fill = Fill {
            pixels: &s.src,
            mask: &mut s.mask,
            bounds: [w, h, 0, 0],
            seed: s.src[start],
            tolerance: tolerance.min(255) as u8,
            alpha: flags & 2 != 0,
            label: 1,
            area: 0,
            w,
        };
        fill.visit(flags & 1 != 0, start, h);
        s.bounds = fill.bounds;
        1
    })
}

// A two pass 3-4 chamfer transform. For the erosion pass the canvas boundary
// is a zero neighbour. The dilation pass instead treats it as unbounded.
pub(super) fn relax(dist: &mut [u16], w: usize, h: usize, edge: bool, backward: bool) {
    let n = dist.len();
    let at = |i: usize| if backward { n - i - 1 } else { i };
    for y in 0..h {
        for x in 0..w {
            let i = y * w + x;
            let mut d = dist[at(i)];
            if d == 0 {
                continue;
            }
            if edge && (x == 0 || y == 0 || x + 1 == w || y + 1 == h) {
                dist[at(i)] = 3;
                continue;
            }
            if x > 0 {
                d = d.min(dist[at(i - 1)].saturating_add(3));
            }
            if y > 0 {
                d = d.min(dist[at(i - w)].saturating_add(3));
                if x > 0 {
                    d = d.min(dist[at(i - w - 1)].saturating_add(4));
                }
                if x + 1 < w {
                    d = d.min(dist[at(i - w + 1)].saturating_add(4));
                }
            }
            dist[at(i)] = d;
        }
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn chamfer(w: usize, h: usize, free: u32) -> u32 {
    with(|s| {
        if crate::area(w, h) != Some(s.dist.len()) {
            return 0;
        }
        relax(&mut s.dist, w, h, free == 0, false);
        relax(&mut s.dist, w, h, false, true);
        1
    })
}
pub(super) fn region(
    pixels: &[Pixel],
    w: usize,
    mask: &mut [u8],
    start: usize,
    tolerance: u8,
    label: u8,
) -> ([usize; 4], usize) {
    let h = pixels.len() / w;
    let mut fill = Fill {
        pixels,
        mask,
        bounds: [w, h, 0, 0],
        label,
        area: 0,
        seed: pixels[start],
        tolerance,
        alpha: false,
        w,
    };
    fill.visit(true, start, h);
    (fill.bounds, fill.area)
}
