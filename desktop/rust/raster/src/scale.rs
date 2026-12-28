//! Image Size. Use one sampling convention for the colour layer and its
//! raster mask. Work in associated alpha, including when padding a layer
//! whose top left is between page pixels.
mod tone;
mod transform;
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod vector;
use crate::{
    area,
    pixels::{self, Pixel},
    styles::blend::{premultiply, straight},
};
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
use vector::{FloatPixel, horizontal, scaled, zero};

type Bounds = [std::ops::Range<usize>; 2];

struct Axis {
    clip: Option<std::ops::Range<usize>>,
    input: usize,
    first: usize,
    base: usize,
    offset: f32,
    span: f32,
}

impl Axis {
    fn new(input: usize, start: f32, span: f32) -> Self {
        // Rasterising a textured quad quantises each visible boundary to
        // 1/256 pixel. Snap a participating edge only. The opposite edge
        // can still affect interpolation when it lies beyond the last centre.
        let end = start + span;
        let snap = |v: f32| (256. * v).round_ties_even() / 256.;
        let left = if start <= 0.5 { snap(start) } else { start };
        let right = if end.fract() > 0.5 { snap(end) } else { end };
        Self {
            input,
            clip: None,
            first: 0,
            base: 0,
            offset: left,
            span: (right - left).max(0.000001),
        }
    }
    fn centre(&self, index: usize) -> f32 {
        (index as f32 + 0.5 - self.offset) * (self.input as f32 / self.span) - 0.5
    }
    fn coverage(&self, index: usize) -> f32 {
        let d = index as f32 - self.offset;
        let v = (1.0 + d).min(self.span - d);
        // The image quad only draws fragments covering a pixel centre.
        if let Some(clip) = &self.clip {
            if clip.contains(&index) {
                v.clamp(0., 1.)
            } else {
                0.
            }
        } else if v < 0.5 || d <= -0.5 {
            0.
        } else {
            v.min(1.)
        }
    }
    fn clamp(&self, index: i32) -> usize {
        index.clamp(0, self.input as i32 - 1) as usize - self.base
    }
    fn linear(&self, i: usize) -> Line {
        let i = i + self.first;
        let centre = self.centre(i).clamp(-2., self.input as f32 + 2.);
        let x = centre.floor() as i32;
        let span = ((centre - x as f32) * 256.).round_ties_even() as u32;
        Line {
            a: self.clamp(x),
            b: self.clamp(x + 1),
            t: span,
            cover: self.coverage(i),
        }
    }
    fn cubic(&self, i: usize) -> Cubic {
        let i = i + self.first;
        let idx = ((i as f32 + 0.5 - self.offset) * (self.span / self.input as f32).recip() - 0.5)
            .clamp(-2., self.input as f32 + 2.);
        let x = idx.floor() as i32;
        let t = idx - x as f32;
        Cubic {
            at: [
                self.clamp(x - 1),
                self.clamp(x),
                self.clamp(x + 1),
                self.clamp(x + 2),
            ],
            weights: weights(t),
            cover: self.coverage(i),
        }
    }
}

struct Line {
    a: usize,
    b: usize,
    t: u32,
    cover: f32,
}
struct Cubic {
    at: [usize; 4],
    weights: [f32; 4],
    cover: f32,
}

// Mitchell-Netravali with B = C = 1/3. Only enlarging both axes uses
// the cubic kernel. The other cases use the editor's linear sampler.
fn weights(t: f32) -> [f32; 4] {
    let t2 = t * t;
    let t3 = t2 * t;
    [
        (1. - 9. * t + 15. * t2 - 7. * t3) / 18.,
        (16. - 36. * t2 + 21. * t3) / 18.,
        (1. + 9. * t + 27. * t2 - 21. * t3) / 18.,
        (-6. * t2 + 7. * t3) / 18.,
    ]
}

// The original GPU sampler has 8 fractional bits along each axis.
// Conversion to an 8-bit target goes through a 4-bit subpixel, with
// half-way results rounding toward the centre of the output range.
#[inline]
fn linear_byte(value: u32) -> u8 {
    let v = (value + 2048) >> 12;
    ((v + 8 - u32::from(v > 2040)) >> 4) as u8
}

#[inline]
fn mix(a: u8, b: u8, t: u32) -> u32 {
    (256 - t) * u32::from(a) + t * u32::from(b)
}

// An exact 50% reduction samples four pixels with identical weights.
// The two pairs of byte lanes fit independently in two 16-bit integers.
#[inline]
fn average(p: Pixel, q: Pixel, r: Pixel, s: Pixel) -> Pixel {
    let [a, b, c, d] =
        [p, q, r, s].map(|p| u32::from_le_bytes(if p[3] == 255 { p } else { premultiply(p) }));
    let pair = |shift: u32| {
        let lane = |v: u32| (v >> shift) & 0x00ff00ff;
        let sum = lane(a) + lane(b) + lane(c) + lane(d);
        let bias = 0x20002 - (((sum + 0x10001) >> 9) & 0x10001);
        ((sum + bias) >> 2) & 0x00ff00ff
    };
    straight((pair(0) | (pair(8) << 8)).to_le_bytes())
}
fn quarter(src: &[Pixel], out: &mut [Pixel], w: usize) {
    for (lines, dest) in src.chunks_exact(4 * w).zip(out.chunks_exact_mut(w)) {
        let (a, b) = lines.split_at(2 * w);
        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        let (a, b, dest) = {
            let done = vector::quarter(a, b, dest);
            (&a[2 * done..], &b[2 * done..], &mut dest[done..])
        };
        for ((ab, cd), pixel) in a
            .as_chunks::<2>()
            .0
            .iter()
            .zip(b.as_chunks::<2>().0)
            .zip(dest)
        {
            *pixel = average(ab[0], ab[1], cd[0], cd[1]);
        }
    }
}

fn linear(src: &[Pixel], out: &mut [Pixel], x: &Axis, y: &Axis, w: usize) {
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    let straight = {
        let table = vector::bytes();
        move |p| vector::restore(p, table)
    };
    let axis: Vec<_> = (0..w).map(|i| x.linear(i)).collect();
    for (j, line) in out.chunks_exact_mut(w).enumerate() {
        let v = y.linear(j);
        let ab = &src[v.a * x.input..(v.a + 1) * x.input];
        let cd = &src[v.b * x.input..(v.b + 1) * x.input];
        for (u, pixel) in axis.iter().zip(line) {
            let (a, b, c, d) = (ab[u.a], ab[u.b], cd[u.a], cd[u.b]);
            let cover = v.cover.min(u.cover);
            let mut px = [0; 4];
            for k in 0..4 {
                let p = mix(a[k], b[k], u.t);
                let q = mix(c[k], d[k], u.t);
                let value = (256 - v.t) * p + v.t * q;
                px[k] = if cover == 1. {
                    linear_byte(value)
                } else {
                    ((value as f32) * (cover / 65536.)).round_ties_even() as u8
                };
            }
            *pixel = straight(px);
        }
    }
}

#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
type FloatPixel = [f32; 4];
#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
fn zero() -> FloatPixel {
    [0.; 4]
}
#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
fn horizontal(line: &[Pixel], axis: &[Cubic], dest: &mut [FloatPixel]) {
    for (u, out) in axis.iter().zip(dest) {
        let [a, b, c, d] = u.at.map(|i| line[i]);
        let [k, l, m, n] = u.weights;
        for i in 0..4 {
            out[i] = k * f32::from(a[i])
                + l * f32::from(b[i])
                + m * f32::from(c[i])
                + n * f32::from(d[i]);
        }
    }
}

#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
fn scaled([a, b, c, d]: [FloatPixel; 4], [k, l, m, n]: FloatPixel, coverage: f32) -> Pixel {
    let sample = |j: usize| a[j] * k + b[j] * l + c[j] * m + d[j] * n;
    // Cubic lobes can overshoot. Limit premultiplied components
    // before edge coverage so no colour leaks outside a mask.
    let alpha = sample(3).clamp(0., 255.);
    let channel = |v: f32| (v.min(alpha) * coverage).round_ties_even() as u8;
    [
        channel(sample(0)),
        channel(sample(1)),
        channel(sample(2)),
        channel(alpha),
    ]
}

fn cubic(src: &[Pixel], out: &mut [Pixel], x: &Axis, y: &Axis, w: usize) {
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    let straight = {
        let table = vector::bytes();
        move |p| vector::restore(p, table)
    };
    let axis: Vec<_> = (0..w).map(|i| x.cubic(i)).collect();
    // Four consecutive source rows are enough even for a very tall page.
    let mut ring: [Vec<FloatPixel>; 4] = std::array::from_fn(|_| vec![zero(); w]);
    let mut current = [usize::MAX; 4];
    for (j, line) in out.chunks_exact_mut(w).enumerate() {
        let v = y.cubic(j);
        for at in v.at {
            if current[at % 4] != at {
                let row = &src[at * x.input..(at + 1) * x.input];
                horizontal(row, &axis, &mut ring[at % 4]);
                current[at % 4] = at;
            }
        }
        let [a, b, c, d] = v.at.map(|at| &ring[at % 4]);
        for (i, pixel) in line.iter_mut().enumerate() {
            let coverage = axis[i].cover.min(v.cover);
            *pixel = straight(scaled([a[i], b[i], c[i], d[i]], v.weights, coverage));
        }
    }
}

// Resolve the same global sample centres for each strip. Only the
// source row indices are rebased, after clamping. This preserves the
// fractional phase and the filter support at every seam.
#[derive(Clone, Copy)]
struct Scale {
    sw: usize,
    sh: usize,
    w: usize,
    h: usize,
    dx: f32,
    dy: f32,
    dw: f32,
    dh: f32,
}
impl Scale {
    fn valid(self) -> bool {
        let Self {
            sw,
            sh,
            w,
            h,
            dx,
            dy,
            dw,
            dh,
        } = self;
        area(sw, sh).is_some()
            && area(w, h).is_some()
            && [dx, dy, dw, dh].into_iter().all(f32::is_finite)
            && dx.abs() <= 1.
            && dy.abs() <= 1.
            && dw > 0.
            && dh > 0.
            && dw <= 60001.
            && dh <= 60001.
            && w.max(h).max(sw).max(sh) <= 60000
            && dw + 2.01 >= w as f32
            && dh + 2.01 >= h as f32
    }
    fn rows(self, start: usize, end: usize) -> Option<std::ops::Range<usize>> {
        if !self.valid() || start >= end || end > self.h {
            return None;
        }
        let y = Axis::new(self.sh, self.dy, self.dh);
        Some(if self.dw > self.sw as f32 && self.dh > self.sh as f32 {
            y.cubic(start).at[0]..y.cubic(end - 1).at[3] + 1
        } else {
            y.linear(start).a..y.linear(end - 1).b + 1
        })
    }
    fn paint(self, strip: Option<(usize, usize)>, bounds: Option<Bounds>) -> u32 {
        let Self {
            sw,
            sh,
            w,
            h,
            dx,
            dy,
            dw,
            dh,
        } = self;
        let (start, end, source) = if let Some((start, end)) = strip {
            let Some(rows) = self.rows(start, end) else {
                return 0;
            };
            (start, end, rows)
        } else {
            if !self.valid() {
                return 0;
            }
            (0, h, 0..sh)
        };
        pixels::with(|p| {
            if area(sw, source.len()) != Some(p.src.len())
                || area(w, end - start) != Some(p.dst.len())
            {
                return 0;
            }
            if sw == w * 2
                && sh == h * 2
                && dx == 0.
                && dy == 0.
                && dw == w as f32
                && dh == h as f32
            {
                quarter(&p.src, &mut p.dst, w);
                return 1;
            }
            let mut x = Axis::new(sw, dx, dw);
            let mut y = Axis {
                first: start,
                base: source.start,
                ..Axis::new(sh, dy, dh)
            };
            if let Some([cols, rows]) = bounds {
                x.clip = Some(cols);
                y.clip = Some(rows);
            }
            #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
            if dx == 0.
                && dy == 0.
                && dw == w as f32
                && dh == h as f32
                && vector::gray_sheet(&p.src)
            {
                if dw > sw as f32 && dh > sh as f32 {
                    vector::gray_cubic(&p.src, &mut p.dst, &x, &y, w);
                } else {
                    vector::gray_linear(&p.src, &mut p.dst, &x, &y, w);
                }
                return 1;
            }
            #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
            let opaque = vector::premultiply(&mut p.src);
            #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
            for block in p.src.chunks_mut(32) {
                if !block.iter().all(|px| px[3] == 255) {
                    for px in block {
                        *px = premultiply(*px);
                    }
                }
            }
            #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
            if dx == 0. && dy == 0. && dw == w as f32 && dh == h as f32 {
                if dw > sw as f32 && dh > sh as f32 {
                    vector::cubic(&p.src, &mut p.dst, &x, &y, w, opaque);
                } else {
                    vector::linear(&p.src, &mut p.dst, &x, &y, w);
                }
                return 1;
            }
            if dw > sw as f32 && dh > sh as f32 {
                cubic(&p.src, &mut p.dst, &x, &y, w);
            } else {
                linear(&p.src, &mut p.dst, &x, &y, w);
            }
            1
        })
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn scale_pixels(
    sw: usize,
    sh: usize,
    w: usize,
    h: usize,
    dx: f32,
    dy: f32,
    dw: f32,
    dh: f32,
) -> u32 {
    Scale {
        sw,
        sh,
        w,
        h,
        dx,
        dy,
        dw,
        dh,
    }
    .paint(None, None)
}

/// Half-open source rows, packed in two u16s (both axes are below 60001).
#[unsafe(no_mangle)]
pub extern "C" fn scale_source(
    sw: usize,
    sh: usize,
    w: usize,
    h: usize,
    dx: f32,
    dy: f32,
    dw: f32,
    dh: f32,
    start: usize,
    end: usize,
) -> u32 {
    let request = Scale {
        sw,
        sh,
        w,
        h,
        dx,
        dy,
        dw,
        dh,
    };
    request
        .rows(start, end)
        .map_or(0, |r| r.start as u32 | ((r.end as u32) << 16))
}
#[unsafe(no_mangle)]
pub extern "C" fn scale_strip(
    sw: usize,
    sh: usize,
    w: usize,
    h: usize,
    dx: f32,
    dy: f32,
    dw: f32,
    dh: f32,
    start: usize,
    end: usize,
) -> u32 {
    Scale {
        sw,
        sh,
        w,
        h,
        dx,
        dy,
        dw,
        dh,
    }
    .paint(Some((start, end)), None)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn strip_boundaries_reuse_the_same_sample_centres() {
        let mut seed = 2312u32;
        for (sw, sh, w, h, dx, dy) in [
            (153, 37, 701, 268, 0.0, 0.0),
            (329, 211, 61, 72, 0.0, 0.0),
            (204, 182, 102, 91, 0., 0.),
            (129, 65, 21, 5, 0.0, 0.121),
            (150, 14, 14, 190, 0.65, 0.25),
            (11, 14, 259, 336, -0.75, -0.21),
            (1, 1, 29, 100, 0.25, 0.0),
            (1, 60000, 1, 1, 0., -1.0),
            (1, 1, 2, 60000, 0., 0.),
        ] {
            let dw = w as f32 - dx;
            let dh = h as f32 - dy;
            let mut original = vec![[0u8; 4]; sw * sh];
            for v in original.iter_mut() {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                *v = seed.to_le_bytes();
            }
            pixels::with(|p| {
                p.src.clone_from(&original);
                p.dst.resize(w * h, [0; 4]);
            });
            assert_eq!(scale_pixels(sw, sh, w, h, dx, dy, dw, dh), 1);
            let scaled = pixels::with(|p| p.dst.clone());
            let mut actual = Vec::new();
            for start in (0..h).step_by(7) {
                let end = h.min(start + 7);
                let source = scale_source(sw, sh, w, h, dx, dy, dw, dh, start, end);
                let first = (source & 65535) as usize;
                let stop = (source >> 16) as usize;
                assert!(first < stop && stop <= sh);
                pixels::with(|p| {
                    p.src = original[first * sw..stop * sw].to_vec();
                    p.dst = vec![[0; 4]; w * (end - start)];
                });
                assert_eq!(scale_strip(sw, sh, w, h, dx, dy, dw, dh, start, end), 1);
                pixels::with(|p| actual.extend_from_slice(&p.dst));
            }
            assert_eq!(actual, scaled);
        }
    }
    #[test]
    fn strips_check_both_buffers_and_all_bounds() {
        for (start, end) in [(0, 0), (1, 0), (24, 25), (24, 23), (15, usize::MAX)] {
            assert_eq!(
                scale_source(94, 71, 16, 24, 0., 0., 16., 24., start, end),
                0
            );
            assert_eq!(scale_strip(94, 71, 16, 24, 0., 0., 16., 24., start, end), 0);
        }
        pixels::plane(0, 128);
        pixels::plane(1, 12);
        assert_eq!(scale_strip(8, 16, 4, 8, 0., 0., 4., 8., 0, 8), 0);
        pixels::plane(0, 120);
        pixels::plane(1, 32);
        assert_eq!(scale_strip(8, 16, 4, 8, 0., 0., 4., 8., 0, 8), 0);
        let one = scale_source(1, 60000, 1, 1, 0., -1., 1., 0.0001, 0, 1);
        assert_eq!(one, 59999 | (60000 << 16));
    }
    #[test]
    fn exact_half_matches_the_full_sampler_at_every_rounding_boundary() {
        let mut state = 151_u32;
        let mut pixel = || {
            std::array::from_fn(|_| {
                state = state.wrapping_mul(1664525).wrapping_add(1013904223);
                (state >> 24) as u8
            })
        };
        let mut src = vec![[0; 4]; 248 * 238];
        src.iter_mut().for_each(|p| *p = pixel());
        let mut quick = vec![[0; 4]; 124 * 119];
        let mut full = quick.clone();
        quarter(&src, &mut quick, 124);
        src.iter_mut().for_each(|p| *p = premultiply(*p));
        linear(
            &src,
            &mut full,
            &Axis::new(248, 0., 124.),
            &Axis::new(238, 0., 119.),
            124,
        );
        assert_eq!(quick, full);
    }
    #[test]
    fn a_fractional_alpha_edge_is_covered_only_once() {
        let mut out = vec![[0; 4]; 25];
        let src = vec![[72, 37, 96, 164]; 4];
        cubic(
            &src,
            &mut out,
            &Axis::new(2, 0.5, 4.),
            &Axis::new(2, 0.5, 4.),
            5,
        );
        assert_eq!(out[0], [0; 4]);
        assert_eq!(out[4], [0; 4]);
        assert_eq!(out[20], [0; 4]);
        assert_eq!(out[24][3], 82);
        assert_eq!(out[22][3], 82);
        assert_eq!(out[12][3], 164);
    }
    #[test]
    fn invalid_scale_is_rejected_before_sampling() {
        pixels::plane(0, 12);
        pixels::plane(1, 12);
        for span in [0., -1., f32::NAN, f32::INFINITY] {
            assert_eq!(scale_pixels(4, 3, 4, 3, 0., 0., span, 3.), 0);
        }
        assert_eq!(scale_pixels(3, 3, 4, 3, 0., 0., 4., 3.), 0);
        assert_eq!(scale_pixels(4, 3, 4, 4, 0., 0., 4., 3.), 0);
        assert_eq!(scale_pixels(4, 3, 4, 3, 0., 0., 4., 3.), 1);
    }
}
