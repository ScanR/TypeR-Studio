use super::{Pixel, Rgba, Settings};

const TILE: usize = 128;
const COUNT: usize = TILE * TILE;
#[derive(Clone, Copy)]
pub(super) struct Rect {
    pub left: usize,
    pub top: usize,
    pub w: usize,
    pub h: usize,
}
struct Tile {
    pixels: Vec<Pixel>,
    original: Vec<Rgba>,
    touched: Vec<bool>,
}
#[derive(Default)]
pub(super) struct Tiles {
    w: usize,
    h: usize,
    cols: usize,
    slots: Vec<Option<Tile>>,
}
impl Tiles {
    pub fn new(w: usize, h: usize) -> Option<Self> {
        let cols = w.div_ceil(TILE);
        let n = cols.checked_mul(h.div_ceil(TILE))?;
        // Limit the maximum number of *allocated* pixels including padding.
        // Fall back to the shared path at the start of an oversized stroke.
        if !(1..=4096).contains(&n) {
            return None;
        }
        let slots = (0..n).map(|_| None).collect();
        Some(Self { w, h, cols, slots })
    }
    pub fn rect(&self, left: usize, top: usize, w: usize, h: usize) -> Option<Rect> {
        (left.checked_add(w)? <= self.w && top.checked_add(h)? <= self.h && w * h > 0)
            .then_some(Rect { left, top, w, h })
    }
    pub fn expand(&self, b: Rect, r: usize) -> Rect {
        let left = b.left.saturating_sub(r);
        let top = b.top.saturating_sub(r);
        Rect {
            left,
            top,
            w: (b.left + b.w + r).min(self.w) - left,
            h: (b.top + b.h + r).min(self.h) - top,
        }
    }
    pub fn load(&mut self, rect: Rect, bytes: &[Rgba], all: bool) -> bool {
        let len = rect.w * rect.h;
        if bytes.len() != if all { len * 2 } else { len }
            || !rect.left.is_multiple_of(TILE)
            || !rect.top.is_multiple_of(TILE)
        {
            return false;
        }
        for y in (0..rect.h).step_by(TILE) {
            for x in (0..rect.w).step_by(TILE) {
                let slot =
                    &mut self.slots[(rect.top + y) / TILE * self.cols + (rect.left + x) / TILE];
                if slot.is_some() {
                    continue;
                }
                let mut pixels = vec![[0.; 4]; COUNT];
                let mut original = if all { vec![[0; 4]; COUNT] } else { Vec::new() };
                let w = (rect.w - x).min(TILE);
                let h = (rect.h - y).min(TILE);
                for dy in 0..h {
                    let from = (dy + y) * rect.w + x;
                    let dest = dy * TILE;
                    for (dst, src) in pixels[dest..dest + w]
                        .iter_mut()
                        .zip(&bytes[from..from + w])
                    {
                        let a = src[3] as f64;
                        let f = a / 255.;
                        *dst = [
                            (src[0] as f64 * f) as f32,
                            (src[1] as f64 * f) as f32,
                            (src[2] as f64 * f) as f32,
                            a as f32,
                        ];
                    }
                    if all {
                        original[dest..dest + w]
                            .copy_from_slice(&bytes[len + from..len + from + w]);
                    }
                }
                let touched = if all { vec![false; COUNT] } else { Vec::new() };
                *slot = Some(Tile {
                    pixels,
                    original,
                    touched,
                });
            }
        }
        true
    }
    // Visit contiguous spans, crossing a tile boundary only once per row.
    fn rows(&mut self, rect: Rect, mut visit: impl FnMut(&mut Tile, usize, usize, usize)) {
        let end = rect.left + rect.w;
        for yy in 0..rect.h {
            let y = rect.top + yy;
            let base = y / TILE * self.cols;
            let mut x = rect.left;
            while x < end {
                let len = (TILE - x % TILE).min(end - x);
                if let Some(tile) = &mut self.slots[base + x / TILE] {
                    visit(
                        tile,
                        y % TILE * TILE + x % TILE,
                        yy * rect.w + x - rect.left,
                        len,
                    );
                }
                x += len;
            }
        }
    }
    pub fn read(&mut self, rect: Rect, values: &mut [Pixel]) {
        self.rows(rect, |tile, a, b, len| {
            values[b..b + len].copy_from_slice(&tile.pixels[a..a + len])
        });
    }
    pub fn modify(
        &mut self,
        rect: Rect,
        weights: &[f32],
        mut apply: impl FnMut(usize, &mut Pixel, f64),
    ) {
        self.rows(rect, |tile, a, b, len| {
            for j in 0..len {
                let k = weights[b + j] as f64;
                apply(b + j, &mut tile.pixels[a + j], k);
                if !tile.touched.is_empty() && k > 0. {
                    tile.touched[a + j] = true;
                }
            }
        });
    }
    pub fn paint(&mut self, rect: Rect, dst: &mut [Rgba], opts: &Settings) {
        let byte = |x: f64| x.round_ties_even() as u8;
        dst.fill([0; 4]);
        self.rows(rect, |tile, a, b, len| {
            for j in 0..len {
                let i = a + j;
                let [r, g, blue, alpha] = tile.pixels[i].map(f64::from);
                if opts.all && !tile.touched[i] {
                    dst[b + j] = tile.original[i];
                } else if opts.gray {
                    dst[b + j] = [0, 0, 0, byte(r)];
                } else if alpha > 0. {
                    let scale = 255. / alpha;
                    let a = if opts.lock && opts.all {
                        tile.original[i][3]
                    } else {
                        byte(alpha)
                    };
                    dst[b + j] = [byte(r * scale), byte(g * scale), byte(blue * scale), a];
                }
            }
        });
    }
}
