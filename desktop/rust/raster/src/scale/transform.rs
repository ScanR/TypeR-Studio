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
        let corner = [1. - cos, 1. + cos].map(|v| (2. / v.max(1e-12)).sqrt() - 1.);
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
            horizontal(
                &src[i * self.stride..(i + 1) * self.stride],
                &row,
                std::slice::from_mut(p),
            );
        }
        scaled(values, column.weights, cover as f32)
    }

    fn warp(&self, src: &mut [Pixel], out: &mut [Pixel], width: usize, plane: Plane) {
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
            let px = plane.c * (j as f64 + 0.5) + plane.e;
            let py = plane.d * (j as f64 + 0.5) + plane.f;
            let outer = plane.clip(0..width, [px, py], size, margin);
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
                );
                let coords = |i: usize| {
                    let x = plane.a * ((i + start) as f64 + 0.5) + px;
                    let y = plane.b * ((i + start) as f64 + 0.5) + py;
                    (x + self.left as f64 - 0.5, y + self.top as f64 - 0.5)
                };
                if plane.cubic {
                    for (i, pixel) in strip.iter_mut().enumerate() {
                        let (u, v) = coords(i);
                        let sample = super::vector::mitchell(src, self.stride, u, v);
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
            let col = if plane.a + plane.c < 0. {
                span_x - x
            } else {
                x
            };
            let line = if plane.b + plane.d < 0. {
                span_y - y
            } else {
                y
            };
            if col <= 0. || col > span_x || line <= 0. || line > span_y {
                cover = 0.;
            } else if cropped {
                cover = 1.;
            }
        } else if vx < 0. && vy < 0. {
            // The fringe tapers where the two edge bands meet.
            let corner = usize::from((x < 0.) != (y < 0.));
            cover += vx.max(vy) * plane.corner[corner];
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
) -> u32 {
    if b == 0.
        && c == 0.
        && a > 0.
        && d > 0.
        && sw == w
        && sh == h
        && top == 0
        && left == 0
        && fill == 0
        && (0.0..1.).contains(&e)
        && (0.0..1.).contains(&f)
    {
        return super::scale_pixels(
            sw,
            sh,
            width,
            height,
            e as f32,
            f as f32,
            (a * sw as f64) as f32,
            (d * sh as f64) as f32,
        );
    }
    pixels::with(|p| {
        let picture = Source {
            stride: sw,
            rows: sh,
            left,
            top,
            width: w,
            height: h,
            fill,
        };
        if !picture.contains()
            || area(sw, sh) != Some(p.src.len())
            || area(width, height) != Some(p.dst.len())
            || sw.max(sh).max(width).max(height) > 60000
        {
            return 0;
        }
        let Some(plane) = Plane::inverse([a, b, c, d, e, f]) else {
            return 0;
        };
        picture.warp(&mut p.src, &mut p.dst, width, plane);
        1
    })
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
