//! Soft round brush. Filter a cached, padded opacity stamp at fractional
//! positions. Stamp spacing and the distance remaining at the end of one
//! segment are independent of frame rate, tile origin and preview timing.
use crate::pixels::{self, Pixel};
use std::cell::RefCell;

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "math")]
unsafe extern "C" {
    safe fn hypot(x: f64, y: f64) -> f64;
}
#[cfg(not(target_arch = "wasm32"))]
fn hypot(x: f64, y: f64) -> f64 {
    x.hypot(y)
}

const STOPS: [u8; 9] = [255, 245, 218, 176, 128, 79, 37, 10, 0];
const ONE: u32 = 1024;

#[derive(Default)]
struct Tip {
    size: f64,
    hardness: f64,
    side: usize,
    alpha: Vec<u8>,
    rest: f64,
}
thread_local! {
    static TIP:RefCell<Tip>=RefCell::default();
}

impl Tip {
    fn new(size: f64, hardness: f64) -> Self {
        let side = size.ceil() as usize + 2;
        let edge = side as f64 / 2.;
        let radius = size / 2.;
        let full = radius * (hardness / 100.);
        let scale = 8. / (radius - full);
        // One transparent pixel outside each edge suffices for bilinear
        // samples and avoids clamping to a non-transparent border.
        let mut alpha = vec![0; side * side];
        for y in 1..side.div_ceil(2) {
            let b = y as f64 + 0.5 - edge;
            for x in 1..side.div_ceil(2) {
                let a = x as f64 + 0.5 - edge;
                let d = (a * a + b * b).sqrt();
                if d >= radius {
                    continue;
                }
                let f = ((d - full) * scale).max(0.);
                let i = (f as usize).min(7);
                let value = f64::from(STOPS[i])
                    + (f - i as f64) * (f64::from(STOPS[i + 1]) - f64::from(STOPS[i]));
                for j in [y, side - 1 - y] {
                    for k in [x, side - 1 - x] {
                        alpha[j * side + k] = (value + 0.5) as u8;
                    }
                }
            }
        }
        Self {
            size,
            hardness,
            side,
            alpha,
            rest: 0.,
        }
    }
    fn paint(&self, out: &mut [Pixel], w: usize, x: f64, y: f64, rgb: Pixel) {
        let half = self.side as f64 / 2.;
        let (u, v) = (x - half, y - half);
        let (ix, iy) = (u.floor(), v.floor());
        let h = out.len() / w;
        let end = self.side as f64;
        if ix >= w as f64 || iy >= h as f64 || ix + end <= 0. || iy + end <= 0. {
            return;
        }
        let (ox, oy) = (ix as isize, iy as isize);
        let x0 = ox.max(0) as usize;
        let x1 = ((ox + self.side as isize) as usize).min(w);
        let y0 = oy.max(0) as usize;
        let y1 = ((oy + self.side as isize) as usize).min(h);
        let ax = ((u - ix) * f64::from(ONE) + 0.5) as u32;
        let ay = ((v - iy) * f64::from(ONE) + 0.5) as u32;
        let a = (ONE - ax) * (ONE - ay);
        let b = ax * (ONE - ay);
        let c = (ONE - ax) * ay;
        let d = ax * ay;
        let ix = (x0 as isize - ox) as usize;
        for row in y0..y1 {
            let sy = (row as isize - oy) as usize;
            if sy == 0 {
                continue;
            }
            let end = sy * self.side + x1 - x0 + ix;
            let source = &self.alpha[sy * self.side..end];
            let above = &self.alpha[(sy - 1) * self.side..end - self.side];
            let pixels = &mut out[row * w + x0..row * w + x1];
            let start = usize::from(ix == 0);
            for (p, l) in pixels.iter_mut().zip(ix..).skip(start) {
                if p[3] == 255 {
                    continue;
                }
                let sample = a * u32::from(source[l])
                    + b * u32::from(source[l - 1])
                    + c * u32::from(above[l])
                    + d * u32::from(above[l - 1]);
                let alpha = (sample + ONE * ONE / 2) / (ONE * ONE);
                if alpha == 0 {
                    continue;
                }
                *p = [
                    rgb[0],
                    rgb[1],
                    rgb[2],
                    (alpha + (u32::from(p[3]) * (255 - alpha) + 127) / 255) as u8,
                ];
            }
        }
    }
}

fn segment(
    [x, y]: [f64; 2],
    b: [f64; 2],
    step: f64,
    rest: f64,
    mut stamp: impl FnMut(f64, f64),
) -> f64 {
    let dx = b[0] - x;
    let dy = b[1] - y;
    let length = hypot(dx, dy);
    if length == 0. {
        return rest;
    }
    if !length.is_finite() || length > 1e6 * step {
        return 0.;
    }
    let mut at = step - rest;
    if at > length {
        return rest + length;
    }
    while at <= length {
        stamp(x + dx * at / length, y + dy * at / length);
        at += step;
    }
    length - (at - step)
}

#[unsafe(no_mangle)]
pub extern "C" fn round_spacing() -> f64 {
    TIP.with_borrow(|tip| tip.rest)
}

#[unsafe(no_mangle)]
pub extern "C" fn round_soft(
    w: usize,
    h: usize,
    left: f64,
    top: f64,
    size: f64,
    hardness: f64,
    rgb: u32,
    first: bool,
    clipped: bool,
    resume: f64,
) -> *const u8 {
    if w == 0
        || h == 0
        || w > 512
        || h > 512
        || !(1.0..=4096.0).contains(&size)
        || !(0.0..100.0).contains(&hardness)
    {
        return std::ptr::null();
    }
    pixels::with(|p| {
        TIP.with_borrow_mut(|tip| {
            if p.grid.is_empty() || (clipped && p.mask.len() < w * h) {
                return std::ptr::null();
            }
            if tip.size != size || tip.hardness != hardness {
                *tip = Tip::new(size, hardness);
            }
            if p.dst.len() < w * h {
                p.dst.resize(w * h, [0; 4]);
            }
            let out = &mut p.dst[..w * h];
            if first {
                out.fill([0; 4]);
            }
            let mut surface = super::Surface::new(
                w,
                size * 0.5 + 1.5,
                out,
                &mut p.src,
                clipped.then_some(&p.mask),
            );
            let color = [(rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8, 255];
            let spacing = (size / 10.).max(1.);
            if first {
                tip.rest = 0.;
                let [x, y] = p.grid[0];
                let a = (x - left, y - top);
                tip.paint(surface.ink(), w, a.0, a.1, color);
                surface.clip(a, a);
            } else if resume.abs() <= 2. * spacing {
                // Step arithmetic can leave a tiny negative remainder.
                // Each tile starts at the same distance. A continuation
                // within a single tile passes NaN to keep advancing.
                tip.rest = resume;
            }
            for pair in p.grid.windows(2) {
                let mut hit = false;
                tip.rest = segment(pair[0], pair[1], spacing, tip.rest, |x, y| {
                    tip.paint(surface.ink(), w, x - left, y - top, color);
                    hit = true;
                });
                if hit {
                    surface.clip(
                        (pair[0][0] - left, pair[0][1] - top),
                        (pair[1][0] - left, pair[1][1] - top),
                    );
                }
            }
            p.dst.as_ptr().cast()
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn spacing_survives_short_and_degenerate_segments() {
        let mut rest = 0.;
        let mut points = vec![];
        for (a, b) in [
            (0., 1.),
            (1., 1.),
            (1., 3.),
            (3., 6.5),
            (6.5, 9.),
            (9., 10.5),
        ] {
            rest = segment([a, 9.], [b, 9.], 2.5, rest, |x, y| points.push([x, y]));
        }
        assert_eq!(points, [[2.5, 9.], [5., 9.], [7.5, 9.], [10., 9.]]);
        assert_eq!(rest, 0.5);
    }
    #[test]
    fn symmetry_padding_and_overlapping_tiles() {
        for n in [1., 2., 3., 5., 8., 12.5, 18., 31., 140., 240.] {
            for hardness in [0., 33., 66., 99.] {
                let tip = Tip::new(n, hardness);
                for i in 0..tip.alpha.len() {
                    assert_eq!(tip.alpha[i], tip.alpha[tip.alpha.len() - 1 - i]);
                    if i % tip.side == 0 || i < tip.side {
                        assert_eq!(tip.alpha[i], 0);
                    }
                }
                let mut all = vec![[0; 4]; 220 * 80];
                let mut crop = vec![[0; 4]; 19 * 31];
                for [x, y] in [[104.1, 43.875], [88.64, 17.366], [112.225, 29.153]] {
                    tip.paint(&mut all, 220, x, y, [11, 22, 44, 255]);
                    tip.paint(&mut crop, 19, x - 94., y - 17., [11, 22, 44, 255]);
                }
                for i in 0..31 {
                    assert_eq!(
                        &crop[i * 19..(i + 1) * 19],
                        &all[(i + 17) * 220 + 94..(i + 17) * 220 + 113]
                    );
                }
            }
        }
    }
}
