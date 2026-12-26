//! Select > Color Range. The returned bytes are coverage, before any
//! intersection with an existing selection. The preview and full-size
//! document deliberately share this code and differ only by their scale.
mod lab;
mod local;
use crate::pixels::{self, Pixel};
use lab::{ColorSpace, Lab};
use local::Local;
use std::cell::RefCell;

#[derive(Default)]
struct Workspace {
    input: Vec<f64>,
    samples: Vec<[f64; 2]>,
    row: Local,
    space: Option<ColorSpace>,
    // Direct-mapped full RGB keys. One entry costs four bytes instead of
    // indexing a table over the whole 24-bit colour space.
    memo: Vec<u32>,
}
thread_local! {static WORK:RefCell<Workspace>=RefCell::default();}

#[derive(Clone, Copy)]
struct Sampled<'a> {
    space: &'a ColorSpace,
    lo: Lab,
    hi: Lab,
    omit: &'a [f64],
    width: f64,
}

fn outside(v: f64, lo: f64, hi: f64) -> f64 {
    (lo - v).max(v - hi).max(0.)
}
fn chroma(v: f64, lo: f64, hi: f64) -> f64 {
    if v > hi {
        v - hi + 0.5
    } else if v < lo {
        (lo - v - 0.5).max(0.)
    } else {
        0.
    }
}
impl Sampled<'_> {
    #[inline]
    fn coverage(&self, p: Lab, lo: &[f64], hi: &[f64]) -> f64 {
        let l = outside(p[0], lo[0], hi[0]) * 2.55;
        if self.width == 0. {
            return f64::from(
                l.max(outside(p[1], lo[1], hi[1]))
                    .max(outside(p[2], lo[2], hi[2]))
                    < 0.5,
            );
        }
        let a = 3. * chroma(p[1], lo[1], hi[1]);
        let b = 3. * chroma(p[2], lo[2], hi[2]);
        let t = l.max(a).max(b) / self.width;
        if t <= 0.5 {
            1. - 2. * t * t
        } else if t < 1. {
            2. * (1. - t) * (1. - t)
        } else {
            0.
        }
    }
    #[inline]
    fn judge(&self, r: u8, g: u8, b: u8) -> u8 {
        let p = self.space.lab(r, g, b);
        let mut v = self.coverage(p, &self.lo, &self.hi);
        for minus in self.omit.as_chunks::<3>().0 {
            if v <= 0. {
                break;
            }
            v *= 1. - self.coverage(p, minus, minus);
        }
        (v * 256.) as u8
    }
}

#[inline]
fn byte(v: f64) -> u8 {
    (v + 0.5).floor() as u8
}
#[inline]
fn hue(r: u8, g: u8, b: u8, center: f64) -> u8 {
    let max = r.max(g).max(b);
    let span = f64::from(max - r.min(g).min(b));
    if span == 0. {
        return 0;
    }
    let h = if max == r {
        ((f64::from(g) - f64::from(b)) / span + 6.) % 6.
    } else if max == g {
        (f64::from(b) - f64::from(r)) / span + 2.
    } else {
        (f64::from(r) - f64::from(g)) / span + 4.
    };
    let d = (h * 60. - center).abs() % 360.;
    byte((1. - d.min(360. - d) / 60.).max(0.) * (span / 255.) * (2. - f64::from(max) / 255.) * 255.)
}

#[inline]
fn skin(r: u8, g: u8, b: u8, ramp: f64) -> u8 {
    let (r, g, b) = (f64::from(r), f64::from(g), f64::from(b));
    let y = 0.299 * r + 0.587 * g + 0.114 * b;
    if !(25.0..250.0).contains(&y) {
        return 0;
    }
    let cb = 128. - 0.168736 * r - 0.331264 * g + 0.5 * b - 104.;
    let cr = 128. + 0.5 * r - 0.418688 * g - 0.081312 * b - 158.;
    let (sin, cos) = (-40f64).to_radians().sin_cos();
    let a = (cos * cb + sin * cr) / 22.;
    let b = (cos * cr - sin * cb) / 14.;
    let d = (a * a + b * b).sqrt();
    let chroma = (1. - (d - 1.) / ramp).clamp(0., 1.);
    byte(chroma * ((y - 25.) / 30.).clamp(0., 1.) * ((250. - y) / 20.).clamp(0., 1.) * 255.)
}

struct Surface<'a> {
    src: &'a [Pixel],
    out: &'a mut [u8],
    width: usize,
    invert: bool,
    points: &'a [[f64; 2]],
    row: &'a mut Local,
    radius: f64,
}

impl Surface<'_> {
    #[inline]
    fn paint(&mut self, mut judge: impl FnMut(u8, u8, u8) -> u8) {
        if self.points.is_empty() {
            for (&[r, g, b, a], dst) in self.src.iter().zip(&mut *self.out) {
                if a == 0 {
                    *dst = 0;
                    continue;
                }
                let v = judge(r, g, b);
                *dst = opacity(if self.invert { 255 - v } else { v }, a);
            }
            return;
        }
        for (y, (row, out)) in self
            .src
            .chunks(self.width)
            .zip(self.out.chunks_mut(self.width))
            .enumerate()
        {
            self.row.sweep(self.points, y as f64, self.radius);
            let d2 = self.radius * self.radius;
            for (x, (&[r, g, b, a], dst)) in row.iter().zip(out).enumerate() {
                let d = self.row.distance(x as f64);
                let mut v = if d >= d2 || a == 0 { 0 } else { judge(r, g, b) };
                if v != 0 {
                    let coverage = f64::from(v) * (1. - d.sqrt() / self.radius).max(0.);
                    // A JS hypot can differ by one ulp from a direct sqrt.
                    // On an exact half, use the same scaled distance as the UI.
                    if (coverage - coverage.floor() - 0.5).abs() < 1e-10 {
                        let mut near = 0f64;
                        for &[px, py] in self.points {
                            near = near.max(1. - hypot(x as f64 - px, y as f64 - py) / self.radius);
                        }
                        v = byte(f64::from(v) * near);
                    } else {
                        v = byte(coverage);
                    }
                }
                *dst = opacity(if self.invert { 255 - v } else { v }, a);
            }
        }
    }
}

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "math")]
unsafe extern "C" {
    safe fn hypot(x: f64, y: f64) -> f64;
}
#[cfg(not(target_arch = "wasm32"))]
fn hypot(x: f64, y: f64) -> f64 {
    x.hypot(y)
}

#[inline]
fn opacity(v: u8, a: u8) -> u8 {
    if a == 255 {
        v
    } else {
        ((u32::from(v) * u32::from(a) + 127) / 255) as u8
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn range_input(n: usize) -> *mut f64 {
    if !(6..=5 * 4096 + 6).contains(&n) {
        return std::ptr::null_mut();
    }
    WORK.with_borrow_mut(|s| {
        s.input.resize(n, 0.);
        s.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn range_coverage(
    w: usize,
    h: usize,
    mode: usize,
    fuzz: f64,
    invert: u32,
    radius: f64,
    minus: usize,
) -> u32 {
    WORK.with_borrow_mut(|s| {
        pixels::with(|p| {
            if crate::area(w, h) != Some(p.src.len())
                || p.src.len() != p.mask.len()
                || minus > 4096
                || s.input.len() < 6 + 3 * minus
                || !(s.input.len() - 6 - 3 * minus).is_multiple_of(2)
                || !s.input.iter().all(|v| v.is_finite() && v.abs() < 1e12)
                || !fuzz.is_finite()
                || !(1.0..1e12).contains(&radius)
            {
                return 0;
            }
            let fuzz = fuzz.max(0.);
            let (colors, points) = s.input.split_at(6 + 3 * minus);
            s.samples.clear();
            s.samples.extend_from_slice(points.as_chunks::<2>().0);
            s.samples.sort_unstable_by(|a, b| a[0].total_cmp(&b[0]));
            let mut surface = Surface {
                src: &p.src,
                out: &mut p.mask,
                width: w,
                invert: invert != 0,
                points: &s.samples,
                row: &mut s.row,
                radius,
            };
            match mode {
                0 => {
                    let sample = Sampled {
                        space: s.space.get_or_insert_with(ColorSpace::default),
                        lo: colors[..3].try_into().unwrap(),
                        hi: colors[3..6].try_into().unwrap(),
                        omit: &colors[6..],
                        width: fuzz * 256. / 255.,
                    };
                    let n = 1 << 16;
                    // An empty slot has a key that hashes elsewhere, even
                    // for black or white with coverage 0 or 255.
                    s.memo.resize(n, 0);
                    s.memo.fill(0);
                    s.memo[0] = 1 << 8;
                    let table = &mut s.memo;
                    surface.paint(|r, g, b| {
                        let key = u32::from_le_bytes([r, g, b, 0]);
                        let i = key.wrapping_mul(2654435761) >> 16;
                        let old = &mut table[i as usize];
                        if *old >> 8 == key {
                            return *old as u8;
                        }
                        let v = sample.judge(r, g, b);
                        *old = (key << 8) | u32::from(v);
                        v
                    });
                }
                1..=6 => {
                    let center = (mode - 1) as f64 * 60.;
                    surface.paint(|r, g, b| hue(r, g, b, center));
                }
                7..=9 => {
                    let (lo, hi) = [(0., 65.), (105., 150.), (190., 255.)][mode - 7];
                    let ramp = fuzz.max(1e-3);
                    surface.paint(|r, g, b| {
                        byte(
                            (1. - outside(
                                0.299 * f64::from(r) + 0.587 * f64::from(g) + 0.114 * f64::from(b),
                                lo,
                                hi,
                            ) / ramp)
                                * 255.,
                        )
                    });
                }
                10 => {
                    let ramp = (fuzz / 100.).max(1e-3);
                    surface.paint(|r, g, b| skin(r, g, b, ramp));
                }
                11 => surface.paint(|_, _, _| 0),
                _ => return 0,
            }
            1
        })
    })
}
