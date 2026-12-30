//! Rasterize the new closed contour while sampling ink from the old one.
//! Samples retain their local orientation, opacity, halo and varying width.
mod contour;
mod shading;
mod spike;
use crate::pixels::{self, Pixel, byte};
use std::f64::consts::PI;
type Color = [f64; 3];
type Point = [f64; 2];
fn wrap(mut a: f64) -> f64 {
    while a > PI {
        a -= 2. * PI;
    }
    while a < -PI {
        a += 2. * PI;
    }
    a
}
fn reset<T: Clone>(values: &mut Vec<T>, n: usize, value: T) {
    values.clear();
    values.resize(n, value);
}
#[derive(Default)]
pub(super) struct Redraw {
    header: [f64; 28],
    paths: Vec<f64>,
    count: usize,
    n: usize,
    under: Vec<[u8; 3]>,
    spike: Vec<f32>,
    result: Canvas,
    scratch: contour::Scratch,
    addresses: [usize; 6],
}
struct Frame {
    w: usize,
    h: usize,
    left: f64,
    top: f64,
}
struct Path<'a> {
    x: &'a [f64],
    y: &'a [f64],
    src: &'a [f64],
    angle: &'a [f64],
    count: usize,
    invert: bool,
    old: &'a [f64],
    old_angle: &'a [f64],
}
struct Balloon<'a> {
    source: Frame,
    colors: &'a [Pixel],
    footprint: &'a [u8],
    under: &'a [[u8; 3]],
    spike: &'a [f32],
    anchor: usize,
    placement: &'a [f64],
    tail: Option<[f64; 4]>,
    double: bool,
    edge: f64,
    band: f64,
    inner: f64,
    line: f64,
    stroke: f64,
    ink: Color,
    outside: Color,
    fill: Color,
    luma: f64,
    plain: bool,
    flat: bool,
    cleared: bool,
    halo: bool,
    paint: bool,
}
impl Balloon<'_> {
    fn sample(&self, [x, y]: Point) -> Color {
        let s = &self.source;
        let x = (x - s.left - 0.5).clamp(0., s.w as f64 - 1.001);
        let y = (y - s.top - 0.5).clamp(0., s.h as f64 - 1.001);
        let i = y as usize * s.w + x as usize;
        let u = x - x.floor();
        let v = y - y.floor();
        let [a, b, c, d] = [i, i + 1, i + s.w, i + s.w + 1].map(|i| self.colors[i]);
        std::array::from_fn(|k| {
            (a[k] as f64 * (1. - u) + b[k] as f64 * u) * (1. - v)
                + (c[k] as f64 * (1. - u) + d[k] as f64 * u) * v
        })
    }
    fn spike_at(&self, [x, y]: Point) -> f64 {
        let s = &self.source;
        let x = (x - s.left).floor();
        let y = (y - s.top).floor();
        if !(x >= 0. && y >= 0. && x < s.w as f64 && y < s.h as f64) {
            return 0.;
        }
        self.spike[y as usize * s.w + x as usize] as f64
    }
}
impl Path<'_> {
    fn flip(&self) -> f64 {
        if self.invert { PI } else { 0. }
    }
    fn old_at(&self, s: f64) -> (Point, f64) {
        let n = self.old_angle.len();
        let a = s.floor() as usize % n;
        let b = (a + 1) % n;
        let t = s - s.floor();
        let point = std::array::from_fn(|k| {
            let p = self.old[a * 2 + k];
            p + (self.old[b * 2 + k] - p) * t
        });
        (
            point,
            self.old_angle[a] + wrap(self.old_angle[b] - self.old_angle[a]) * t,
        )
    }
    fn next(&self, i: usize) -> usize {
        if i + 1 == self.count { 0 } else { i + 1 }
    }
    fn previous(&self, i: usize) -> usize {
        if i == 0 { self.count - 1 } else { i - 1 }
    }
}
#[derive(Default)]
struct Canvas {
    alpha: Vec<f32>,
    sprite: Vec<f32>,
    known: Vec<u8>,
    interior: Vec<u32>,
    gap: Vec<u8>,
    covered: Vec<u8>,
}
struct Render<'a> {
    area: Frame,
    shape: Path<'a>,
    model: Balloon<'a>,
    dst: &'a mut [Pixel],
    canvas: &'a mut Canvas,
    scratch: &'a mut contour::Scratch,
}
#[unsafe(no_mangle)]
pub extern "C" fn bubble_layout(
    originals: usize,
    vertices: usize,
    source: usize,
    output: usize,
    options: u32,
) -> *const usize {
    if !(1..=262144).contains(&originals)
        || !(8..=262144).contains(&vertices)
        || !(1..=8 * 1024 * 1024).contains(&source)
        || !(1..=8 * 1024 * 1024).contains(&output)
    {
        return std::ptr::null();
    }
    super::with(|s| {
        let data = &mut s.redraw;
        data.count = originals;
        data.n = vertices;
        data.paths.resize(3 * originals + 4 * vertices, 0.);
        data.under
            .resize(if options & 1 != 0 { source } else { 0 }, [0; 3]);
        data.spike
            .resize(if options & 2 != 0 { source } else { 0 }, 0.);
        data.result.gap.resize(output, 0);
        data.result.covered.resize(output, 0);
        data.addresses = [
            data.header.as_mut_ptr() as usize,
            data.paths.as_mut_ptr() as usize,
            data.under.as_mut_ptr() as usize,
            data.spike.as_mut_ptr() as usize,
            data.result.gap.as_mut_ptr() as usize,
            data.result.covered.as_mut_ptr() as usize,
        ];
        data.addresses.as_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn bubble_render(w: usize, h: usize, sw: usize, sh: usize, flags: u32) -> i32 {
    pixels::with(|p| {
        super::with(|s| {
            let data = &mut s.redraw;
            if sw < 2
                || sh < 2
                || crate::area(w, h) != Some(p.dst.len())
                || crate::area(sw, sh) != Some(p.src.len())
                || p.src.len() != p.mask.len()
                || data.result.gap.len() != p.dst.len()
                || (!data.spike.is_empty() && data.spike.len() != p.src.len())
                || (!data.under.is_empty() && data.under.len() != p.src.len())
                || data
                    .header
                    .iter()
                    .chain(&data.paths)
                    .any(|v| !v.is_finite() || v.abs() > 1e8)
            {
                return -1;
            }
            let (old, tail) = data.paths.split_at(2 * data.count);
            let (old_angle, tail) = tail.split_at(data.count);
            let (x, tail) = tail.split_at(data.n);
            let (y, tail) = tail.split_at(data.n);
            let (src, angle) = tail.split_at(data.n);
            if angle.iter().chain(old_angle).any(|a| a.abs() > 16.) || src.iter().any(|a| *a < 0.) {
                return -1;
            }
            let shape = Path {
                x,
                y,
                src,
                angle,
                count: data.n,
                invert: flags & 1 != 0,
                old,
                old_angle,
            };
            let m = &data.header;
            let model = Balloon {
                source: Frame {
                    w: sw,
                    h: sh,
                    left: m[2],
                    top: m[3],
                },
                colors: &p.src,
                footprint: &p.mask,
                under: &data.under,
                spike: &data.spike,
                anchor: m[18] as usize,
                placement: &m[19..],
                // A joined contour and a separate ink sprite are mutually exclusive.
                tail: (flags & 64 != 0).then_some([m[18], m[19], m[20], m[21]]),
                double: flags & 128 != 0,
                stroke: m[4],
                edge: m[5],
                band: m[5] + 1.5,
                line: m[6],
                inner: m[7],
                ink: [m[8], m[9], m[10]],
                fill: [m[11], m[12], m[13]],
                outside: [m[14], m[15], m[16]],
                luma: m[17],
                plain: flags & 2 != 0,
                flat: flags & 4 != 0,
                cleared: flags & 8 != 0,
                halo: flags & 16 != 0,
                paint: flags & 32 != 0,
            };
            let mut job = Render {
                area: Frame {
                    w,
                    h,
                    left: m[0],
                    top: m[1],
                },
                shape,
                model,
                dst: &mut p.dst,
                canvas: &mut data.result,
                scratch: &mut data.scratch,
            };
            job.dst.fill([0; 4]);
            reset(&mut job.canvas.alpha, w * h, 0.);
            job.canvas.interior.clear();
            if !job.model.flat {
                reset(&mut job.canvas.known, w * h, 0);
            }
            if !job.contour() {
                return -1;
            }
            if !job.model.spike.is_empty() {
                job.sprite();
            }
            job.outline();
            job.finish(&mut s.paper)
        })
    })
}
