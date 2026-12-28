//! Free Transform on a raster layer. Evaluate the inverse mapping at
//! destination pixel centres, including the margin outside a rotated
//! rectangle. Pixel colours stay premultiplied until coverage and the
//! default colour of a linked mask have both been applied.

mod clip;

use super::{Cubic, Pixel, horizontal, linear_byte, mix, scaled, straight, weights, zero};
use crate::{area, pixels};

#[derive(Clone, Copy)]
struct Plane {
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    e: f64,
    f: f64,
    normal_x: f64,
    normal_y: f64,
    along_x: f64,
    along_y: f64,
    cosine: f64,
    corner: [f64; 2],
    rectangular: bool,
    cubic: bool,
}
impl Plane {
    // Map into a coordinate system with the top-left of the page
    // fragment at the origin. a,b,c,d are the two transformed axes.
    fn inverse([a, b, c, d, e, f]: [f64; 6]) -> Option<Self> {
        let det = a * d - b * c;
        if ![a, b, c, d, e, f].into_iter().all(|v| v.abs() < 1e9) || det.abs() < 1e-12 {
            return None;
        }
        let wx = a.hypot(b);
        let wy = c.hypot(d);
        let ia = d / det;
        let ib = -b / det;
        let ic = -c / det;
        let id = a / det;
        let dot = a * c + b * d;
        let cos = (dot / (wx * wy)).clamp(-1., 1.);
        // Across the bisector of a corner of angle t, the distance
        // to either edge is shortened by sin(t/2). Interpolate back to
        // perpendicular distance at the two normals bounding the join.
        let corner = [1. - cos, 1. + cos].map(|v| {
            let half = (0.5 * v.max(1e-12)).sqrt();
            0.5 / (half * (1. + half))
        });
        Some(Self {
            a: ia,
            b: ib,
            c: ic,
            d: id,
            e: -ia * e - ic * f,
            f: -ib * e - id * f,
            normal_x: det.abs() / wy,
            normal_y: det.abs() / wx,
            along_x: dot / (wx * wx),
            along_y: dot / (wy * wy),
            cosine: cos,
            corner,
            rectangular: (a == 0. && d == 0.) || (b == 0. && c == 0.),
            cubic: wx.min(wy) > 1.0000001,
        })
    }
}
#[derive(Clone, Copy)]
struct Source {
    stride: usize,
    rows: usize,
    /// First row held in the input when only a band of it was copied.
    first: usize,
    left: usize,
    top: usize,
    width: usize,
    height: usize,
    fill: u32,
}
impl Source {
    fn contains(&self) -> bool {
        self.width > 0
            && self.height > 0
            && self.left <= self.stride
            && self.top <= self.rows
            && self.width <= self.stride - self.left
            && self.height <= self.rows - self.top
            && self.fill <= 2
    }
    fn empty(&self) -> Pixel {
        match self.fill {
            1 => [0, 0, 0, 255],
            2 => [255; 4],
            _ => [0; 4],
        }
    }
    #[inline]
    fn finish(&self, pixel: Pixel) -> Pixel {
        match self.fill {
            0 => straight(pixel),
            1 => [pixel[0], pixel[1], pixel[2], 255],
            _ => {
                let v = 255 - pixel[3];
                [
                    pixel[0].saturating_add(v),
                    pixel[1].saturating_add(v),
                    pixel[2].saturating_add(v),
                    255,
                ]
            }
        }
    }
    #[inline]
    fn bilinear(&self, src: &[Pixel], x: f64, y: f64, cover: f64) -> Pixel {
        let at = |q: f64, n: usize| {
            let p = q.clamp(0., (n - 1) as f64);
            let u = p as usize;
            (
                u,
                (u + 1).min(n - 1),
                ((p - u as f64) * 256.).round_ties_even() as u32,
            )
        };
        let (l, r, u) = at(x, self.stride);
        let (t, b, v) = at(y, self.rows);
        let (t, b) = (t - self.first, b - self.first);
        let (a, b, c, d) = (
            src[t * self.stride + l],
            src[t * self.stride + r],
            src[b * self.stride + l],
            src[b * self.stride + r],
        );
        let mut output = [0; 4];
        for i in 0..4 {
            let value = (256 - v) * mix(a[i], b[i], u) + v * mix(c[i], d[i], u);
            output[i] = if cover == 1. {
                linear_byte(value)
            } else {
                (value as f64 * (cover / 65536.)).round_ties_even() as u8
            };
        }
        output
    }
    #[inline]
    fn cubic(&self, src: &[Pixel], x: f64, y: f64, cover: f64) -> Pixel {
        let at = |q: f64, n: usize| {
            let base = q.floor();
            let start = base as i32;
            Cubic {
                at: [-1, 0, 1, 2].map(|i| (start + i).clamp(0, n as i32 - 1) as usize),
                weights: weights((q - base) as f32),
                cover: 1.,
            }
        };
        let row = [at(x, self.stride)];
        let column = at(y, self.rows);
        let mut values = [zero(); 4];
        for (i, p) in column.at.into_iter().zip(&mut values) {
            let i = i - self.first;
            horizontal(
                &src[i * self.stride..(i + 1) * self.stride],
                &row,
                std::slice::from_mut(p),
            );
        }
        scaled(values, column.weights, cover as f32)
    }

    fn warp(
        &self,
        src: &mut [Pixel],
        out: &mut [Pixel],
        width: usize,
        start: usize,
        plane: Plane,
        bounds: Option<super::Bounds>,
    ) {
        let [cols, rows] = bounds.unwrap_or([0..width, 0..usize::MAX]);
        let size = [self.width as f64, self.height as f64];
        // Beyond the antialias fringe the fill is constant, even at
        // a clipped corner. Use a whole pixel to keep rounding clear.
        let margin = [-1. / plane.normal_x, -1. / plane.normal_y];
        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        let (ink, solid, transfer, pad) = {
            let ink = !plane.cubic && super::vector::gray_sheet(src);
            let solid = ink || super::vector::premultiply(src);
            let p: f64 = if plane.cubic { 1.500001 } else { 0.51 };
            (
                ink,
                solid,
                super::vector::bytes(),
                [p.max(0.5 / plane.normal_x), p.max(0.5 / plane.normal_y)],
            )
        };
        #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
        for p in src.iter_mut() {
            *p = super::premultiply(*p);
        }
        for (j, row) in out.chunks_exact_mut(width).enumerate() {
            let j = j + start;
            let px = plane.c * (j as f64 + 0.5) + plane.e;
            let py = plane.d * (j as f64 + 0.5) + plane.f;
            if !rows.contains(&j) || cols.start >= width || cols.is_empty() {
                row.fill(self.empty());
                continue;
            }
            let outer = plane.clip(cols.start..cols.end.min(width), [px, py], size, margin);
            row[..outer.start].fill(self.empty());
            row[outer.end..].fill(self.empty());
            if outer.is_empty() {
                continue;
            }
            let edge = |i| {
                let x = plane.a * (i as f64 + 0.5) + px;
                let y = plane.b * (i as f64 + 0.5) + py;
                self.fringe(src, &plane, x, y)
            };
            #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
            let inside = plane.clip(outer.clone(), [px, py], size, pad);
            #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
            let inside = outer.end..outer.end;
            for band in [outer.start..inside.start, inside.end..outer.end] {
                for (i, pixel) in band.clone().zip(&mut row[band]) {
                    *pixel = edge(i);
                }
            }
            #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
            if !inside.is_empty() {
                let start = inside.start;
                let strip = &mut row[inside];
                let projection = super::vector::Projection::new(
                    [plane.a, plane.b],
                    [px, py],
                    [self.left, self.top],
                    self.first * self.stride,
                );
                let coords = |i: usize| {
                    let x = plane.a * ((i + start) as f64 + 0.5) + px;
                    let y = plane.b * ((i + start) as f64 + 0.5) + py;
                    (x + self.left as f64 - 0.5, y + self.top as f64 - 0.5)
                };
                if plane.cubic {
                    for (i, pixel) in strip.iter_mut().enumerate() {
                        let (u, v) = coords(i);
                        let sample = super::vector::mitchell(src, self.stride, self.first, u, v);
                        *pixel = if self.fill == 0 {
                            super::vector::restore(sample, transfer)
                        } else {
                            self.finish(sample)
                        };
                    }
                } else if ink {
                    for (i, pixel) in strip.iter_mut().enumerate() {
                        *pixel = projection.ink(src, self.stride, i + start);
                    }
                } else if solid {
                    for (i, pixel) in strip.iter_mut().enumerate() {
                        *pixel = projection.color(src, self.stride, i + start);
                    }
                } else {
                    for (i, pixel) in strip.iter_mut().enumerate() {
                        let sample = projection.color(src, self.stride, i + start);
                        *pixel = if self.fill == 0 {
                            super::vector::restore(sample, transfer)
                        } else {
                            self.finish(sample)
                        };
                    }
                }
            }
        }
    }
    fn fringe(&self, src: &[Pixel], plane: &Plane, x: f64, y: f64) -> Pixel {
        let span_x = self.width as f64;
        let span_y = self.height as f64;
        let cropped = self.width != self.stride || self.height != self.rows;
        // The distance from the inverse point to the source edge
        // becomes the signed perpendicular distance in output pixels.
        let vx = plane.normal_x * x.min(span_x - x);
        let vy = plane.normal_y * y.min(span_y - y);
        let mut cover = (vx.min(vy) + 0.5).min(1.);
        if plane.rectangular {
            if cropped {
                cover = 1.;
            }
        } else if cover < 0.5 && vx.max(vy) < 0.5 {
            // At a sheared corner a sample can lie beyond both segments
            // while still inside one of their infinite half-planes.
            let opposite = (x > span_x * 0.5) != (y > span_y * 0.5);
            let cos = if opposite {
                -plane.cosine
            } else {
                plane.cosine
            };
            let join = vx.max(vy) + vx.min(vy) * cos;
            cover += join.min(0.) * plane.corner[usize::from(opposite)];
        }
        if cover <= 0. {
            return self.empty();
        }
        // Sample along the perpendicular projection onto the
        // edge. Just clamping one coordinate smears sheared text.
        let xx = if vy < 0. {
            x + (y - y.clamp(0., span_y)) * plane.along_x
        } else {
            x
        };
        let yy = if vx < 0. {
            y + (x - x.clamp(0., span_x)) * plane.along_y
        } else {
            y
        };
        let u = self.left as f64 + xx.clamp(0., span_x) - 0.5;
        let v = self.top as f64 + yy.clamp(0., span_y) - 0.5;
        let sampled = if plane.cubic {
            self.cubic(src, u, v, cover)
        } else {
            self.bilinear(src, u, v, cover)
        };
        self.finish(sampled)
    }
}

/// Whole parameters of a transform, shared by the page and its bands.
#[derive(Clone, Copy)]
struct Placement {
    sw: usize,
    sh: usize,
    width: usize,
    height: usize,
    left: usize,
    top: usize,
    w: usize,
    h: usize,
    matrix: [f64; 6],
    origin: [f64; 2],
    fill: u32,
}
impl Placement {
    /// Decide which pixel centres a transformed rectangle covers before
    /// rounding texture coordinates. Page offsets can be much larger than
    /// the layer. The multiply and translation each round to single
    /// precision, including on an axis flipped by a quarter turn.
    fn rect_clip(&self) -> Option<super::Bounds> {
        let [a, b, c, d, e, f] = self.matrix;
        let [x, y] = self.origin.map(|v| if v.is_finite() { v } else { 0. });
        let mut consistent = true;
        let mut edge = |q: f64, offset: f64, start: f64, length: usize| {
            let t = (offset - q * start) as f32;
            let m = q as f32;
            let inverse = m.recip();
            let at = |s: f32| s * m + t;
            let ends = [start, start + length as f64].map(|s| {
                let centre = (at(s as f32) + 0.5).floor();
                // If a snapped boundary is not representable in local
                // space, use geometric coverage for the entire image.
                let local = centre * inverse - t * inverse;
                if (at(local) - centre).abs() > 1. / 4096. {
                    consistent = false;
                }
                centre as usize
            });
            ends[0].min(ends[1])..ends[0].max(ends[1])
        };
        let axes = if b == 0. && c == 0. {
            [edge(a, e, x, self.w), edge(d, f, y, self.h)]
        } else if a == 0. && d == 0. {
            [edge(c, e, y, self.h), edge(b, f, x, self.w)]
        } else {
            return None;
        };
        Some(if consistent {
            axes
        } else {
            [0..self.width, 0..self.height]
        })
    }
    // A plain reduction or enlargement follows Image Size exactly.
    fn scale(&self) -> Option<super::Scale> {
        let [a, b, c, d, e, f] = self.matrix;
        (b == 0.
            && c == 0.
            && a > 0.
            && d > 0.
            && self.sw == self.w
            && self.sh == self.h
            && self.top == 0
            && self.left == 0
            && self.fill == 0
            && (0.0..1.).contains(&e)
            && (0.0..1.).contains(&f))
        .then_some(super::Scale {
            sw: self.sw,
            sh: self.sh,
            w: self.width,
            h: self.height,
            dx: e as f32,
            dy: f as f32,
            dw: (a * self.sw as f64) as f32,
            dh: (d * self.sh as f64) as f32,
        })
    }
    fn source(&self, first: usize) -> Source {
        Source {
            stride: self.sw,
            rows: self.sh,
            first,
            left: self.left,
            top: self.top,
            width: self.w,
            height: self.h,
            fill: self.fill,
        }
    }
    fn valid(&self) -> bool {
        self.source(0).contains()
            && area(self.sw, self.sh).is_some()
            && area(self.width, self.height).is_some()
            && self.sw.max(self.sh).max(self.width).max(self.height) <= 60000
    }
    /// Source rows read by a band of the result, with the reach of the
    /// cubic filter and of the projection onto a sheared edge.
    fn rows(&self, start: usize, end: usize) -> Option<std::ops::Range<usize>> {
        if start >= end || end > self.height {
            return None;
        }
        if let Some(scale) = self.scale() {
            return scale.rows(start, end);
        }
        if !self.valid() {
            return None;
        }
        let m = Plane::inverse(self.matrix)?;
        let reach = 4. + 1. / m.normal_y + (m.along_y / m.normal_x).abs();
        let at = |x: usize, y: usize| m.b * x as f64 + m.d * y as f64 + m.f + self.top as f64;
        let ends = [
            at(0, start),
            at(self.width, start),
            at(0, end),
            at(self.width, end),
        ];
        let low = ends.into_iter().fold(f64::INFINITY, f64::min) - reach;
        let high = ends.into_iter().fold(f64::NEG_INFINITY, f64::max) + reach;
        let first = (low.max(0.) as usize).min(self.sh - 1);
        Some(first..(high.max(0.).ceil() as usize).clamp(first + 1, self.sh))
    }
    fn paint(&self, band: Option<(usize, usize)>) -> u32 {
        if let Some(scale) = self.scale() {
            return scale.paint(band, self.rect_clip());
        }
        let (start, end, rows) = match band {
            Some((start, end)) => match self.rows(start, end) {
                Some(rows) => (start, end, rows),
                None => return 0,
            },
            None => (0, self.height, 0..self.sh),
        };
        pixels::with(|p| {
            if !self.valid()
                || area(self.sw, rows.len()) != Some(p.src.len())
                || area(self.width, end - start) != Some(p.dst.len())
            {
                return 0;
            }
            let Some(plane) = Plane::inverse(self.matrix) else {
                return 0;
            };
            self.source(rows.start).warp(
                &mut p.src,
                &mut p.dst,
                self.width,
                start,
                plane,
                self.rect_clip(),
            );
            1
        })
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn transform_pixels(
    sw: usize,
    sh: usize,
    width: usize,
    height: usize,
    left: usize,
    top: usize,
    w: usize,
    h: usize,
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    e: f64,
    f: f64,
    fill: u32,
    page_x: f64,
    page_y: f64,
) -> u32 {
    Placement {
        sw,
        sh,
        width,
        height,
        left,
        top,
        w,
        h,
        matrix: [a, b, c, d, e, f],
        origin: [page_x, page_y],
        fill,
    }
    .paint(None)
}
/// Half-open source rows of a band, packed in two u16s.
#[unsafe(no_mangle)]
pub extern "C" fn transform_source(
    sw: usize,
    sh: usize,
    width: usize,
    height: usize,
    left: usize,
    top: usize,
    w: usize,
    h: usize,
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    e: f64,
    f: f64,
    fill: u32,
    start: usize,
    end: usize,
) -> u32 {
    Placement {
        sw,
        sh,
        width,
        height,
        left,
        top,
        w,
        h,
        matrix: [a, b, c, d, e, f],
        origin: [0., 0.],
        fill,
    }
    .rows(start, end)
    .map_or(0, |r| r.start as u32 | ((r.end as u32) << 16))
}
#[unsafe(no_mangle)]
pub extern "C" fn transform_strip(
    sw: usize,
    sh: usize,
    width: usize,
    height: usize,
    left: usize,
    top: usize,
    w: usize,
    h: usize,
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    e: f64,
    f: f64,
    fill: u32,
    start: usize,
    end: usize,
    page_x: f64,
    page_y: f64,
) -> u32 {
    Placement {
        sw,
        sh,
        width,
        height,
        left,
        top,
        w,
        h,
        matrix: [a, b, c, d, e, f],
        origin: [page_x, page_y],
        fill,
    }
    .paint(Some((start, end)))
}
// Pass precomputed coefficients to the desktop GPU in one upload.
// A new transform replaces this small block, never the active surfaces.
#[cfg(target_arch = "wasm32")]
mod gpu {
    use super::*;
    use std::cell::RefCell;
    static PROGRAM: &str = include_str!("transform.frag");
    #[unsafe(no_mangle)]
    pub extern "C" fn transform_shader() -> *const u8 {
        PROGRAM.as_ptr()
    }
    #[unsafe(no_mangle)]
    pub extern "C" fn transform_shader_size() -> usize {
        PROGRAM.len()
    }
    thread_local! {
        static MAPPING:RefCell<[f32;20]>=const{RefCell::new([0.;20])};
    }
    #[unsafe(no_mangle)]
    pub extern "C" fn transform_setup(
        width: usize,
        height: usize,
        left: usize,
        top: usize,
        w: usize,
        h: usize,
        a: f64,
        b: f64,
        c: f64,
        d: f64,
        e: f64,
        f: f64,
        fill: u32,
    ) -> *const f32 {
        let Some(m) = Plane::inverse([a, b, c, d, e, f]) else {
            return std::ptr::null();
        };
        if m.rectangular || m.normal_x < 0.125 || m.normal_y < 0.125 || fill > 2 {
            return std::ptr::null();
        }
        let params = [
            m.a,
            m.b,
            m.c,
            m.d,
            m.e,
            m.f,
            m.normal_x,
            m.normal_y,
            m.along_x,
            m.along_y,
            m.corner[0],
            m.corner[1],
            left as f64,
            top as f64,
            w as f64,
            h as f64,
            width as f64,
            height as f64,
            f64::from(m.cubic),
            f64::from(fill),
        ];
        MAPPING.with_borrow_mut(|out| {
            *out = params.map(|v| v as f32);
            out.as_ptr()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rectangular_coverage_precedes_texture_rounding() {
        let placed = Placement {
            sw: 80,
            sh: 100,
            width: 121,
            height: 151,
            left: 0,
            top: 0,
            w: 80,
            h: 100,
            origin: [0., 0.],
            matrix: [1.5, 0., 0., 1.5, 0.4981, 0.4981],
            fill: 0,
        };
        assert_eq!(placed.rect_clip(), Some([0..120, 0..150]));
        let tie = Placement {
            matrix: [1.5, 0., 0., 1.5, 0.5, 0.5],
            ..placed
        };
        assert_eq!(tie.rect_clip(), Some([1..121, 1..151]));
        let turn = Placement {
            width: 76,
            height: 61,
            matrix: [0., 0.75, -0.75, 0., 75.5, 0.5],
            ..placed
        };
        assert_eq!(turn.rect_clip(), Some([1..76, 1..61]));
        let large = Placement {
            sw: 93,
            sh: 67,
            w: 93,
            h: 67,
            width: 103,
            height: 75,
            origin: [5173., 2411.],
            matrix: [1.1, 0., 0., 1.1, 0.5, 0.5],
            ..placed
        };
        assert_eq!(large.rect_clip(), Some([0..103, 0..75]));
        // A mask fills the area outside the snapped bounds with its
        // default colour. A plain layer leaves it transparent.
        for fill in [0, 1, 2] {
            let job = Placement { fill, ..turn };
            let source = job.source(0);
            let mut rows = vec![[255; 4]; job.width * job.height];
            let mut input = vec![[0, 0, 0, 255]; job.sw * job.sh];
            source.warp(
                &mut input,
                &mut rows,
                job.width,
                0,
                Plane::inverse(job.matrix).unwrap(),
                job.rect_clip(),
            );
            assert!(rows[..job.width].iter().all(|p| *p == source.empty()));
            assert!(
                rows.chunks_exact(job.width)
                    .all(|row| row[0] == source.empty())
            );
            assert_eq!(rows[job.width + 1], [0, 0, 0, 255]);
        }
    }

    #[test]
    fn skew_coverage_is_symmetric_across_a_bisector() {
        let side = 32;
        let src = Source {
            stride: side,
            rows: side,
            first: 0,
            left: 0,
            top: 0,
            width: side,
            height: side,
            fill: 0,
        };
        let pixels = vec![[255; 4]; side * side];
        for theta in [0.03_f64, 0.25, 0.78, 1.3, 1.9, 2.38, 3.0] {
            let plane = Plane::inverse([1., 0., theta.cos(), theta.sin(), 0., 0.]).unwrap();
            for d in [0., 0.125, 0.25, 0.45, 0.5, 0.65] {
                let u = -d / (2. * (theta * 0.5).cos());
                let expected = ((0.5 - d) * 255.).round_ties_even() as u8;
                let near = src.fringe(&pixels, &plane, u, u);
                let far = src.fringe(&pixels, &plane, side as f64 - u, side as f64 - u);
                assert!(
                    near[3].abs_diff(expected) <= 1,
                    "angle {theta}, distance {d}: {near:?}"
                );
                assert!(
                    far[3].abs_diff(expected) <= 1,
                    "angle {theta}, distance {d}: {far:?}"
                );
            }
        }
    }
    #[test]
    fn bands_match_the_whole_page_for_every_kind_of_transform() {
        let (sw, sh) = (97, 131);
        let mut seed = 913u32;
        let art: Vec<Pixel> = (0..sw * sh)
            .map(|i| {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                let mut p = seed.to_le_bytes();
                if i % 3 == 0 {
                    p[3] = 255;
                }
                p
            })
            .collect();
        let mut checked = 0;
        for (width, height) in [(143, 171), (61, 40), (9, 260)] {
            for angle in [0., 0.182, 0.7, 1.55, std::f64::consts::FRAC_PI_2, 2.9, -1.1] {
                for (sx, sy, shear) in [
                    (1., 1., 0.),
                    (0.31, 0.6, 0.),
                    (1.7, 1.4, 0.2),
                    (0.9, 2.2, -1.3),
                ] {
                    let (sin, cos) = f64::sin_cos(angle);
                    let matrix = [
                        cos * sx,
                        sin * sx,
                        (-sin + shear * cos) * sy,
                        (cos + shear * sin) * sy,
                        width as f64 * 0.4 - 11.3,
                        height as f64 * 0.2 + 3.7,
                    ];
                    for (left, top, w, h, fill) in [
                        (0, 0, sw, sh, 0),
                        (5, 9, 70, 101, 0),
                        (0, 0, sw, sh, 1),
                        (3, 0, 80, 131, 2),
                    ] {
                        let job = Placement {
                            sw,
                            sh,
                            width,
                            height,
                            left,
                            top,
                            w,
                            h,
                            matrix,
                            origin: [0., 0.],
                            fill,
                        };
                        pixels::with(|p| {
                            p.src.clone_from(&art);
                            p.dst = vec![[9; 4]; width * height];
                        });
                        assert_eq!(job.paint(None), 1);
                        let whole = pixels::with(|p| p.dst.clone());
                        let mut bands = Vec::new();
                        for start in (0..height).step_by(13) {
                            let end = height.min(start + 13);
                            let rows = job.rows(start, end).unwrap();
                            pixels::with(|p| {
                                p.src = art[rows.start * sw..rows.end * sw].to_vec();
                                p.dst = vec![[7; 4]; width * (end - start)];
                            });
                            assert_eq!(job.paint(Some((start, end))), 1);
                            pixels::with(|p| bands.extend_from_slice(&p.dst));
                        }
                        assert!(
                            bands == whole,
                            "{width}x{height} {matrix:?} {left} {top} {fill}"
                        );
                        checked += 1;
                    }
                }
            }
        }
        assert_eq!(checked, 336);
    }
    #[test]
    fn a_band_rejects_foreign_buffers_and_bounds() {
        let job = Placement {
            sw: 20,
            sh: 30,
            width: 25,
            height: 35,
            left: 0,
            top: 0,
            w: 20,
            h: 30,
            matrix: [0.8, 0.6, -0.6, 0.8, 12., 0.],
            origin: [0., 0.],
            fill: 0,
        };
        for (start, end) in [(0, 0), (4, 3), (35, 36), (0, 36), (3, usize::MAX)] {
            assert!(job.rows(start, end).is_none());
            assert_eq!(job.paint(Some((start, end))), 0);
        }
        pixels::plane(0, 20 * 30 - 1);
        pixels::plane(1, 25 * 35);
        assert_eq!(job.paint(None), 0);
        assert_eq!(job.paint(Some((0, 35))), 0);
        assert!(
            Placement {
                matrix: [0.; 6],
                ..job
            }
            .rows(0, 5)
            .is_none()
        );
        assert!(Placement { w: 21, ..job }.rows(0, 5).is_none());
    }
}
