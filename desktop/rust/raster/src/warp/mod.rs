//! Evaluate text as a bicubic Photoshop envelope, a movable Catmull-Rom
//! grid or a curved perspective surface. Reuse horizontal interpolation
//! for every vertex in one column, including the overscan for the stroke.
mod envelope;
use std::cell::RefCell;
use std::f64::consts::{FRAC_PI_2, PI};

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "math")]
unsafe extern "C" {
    safe fn sin(v: f64) -> f64;
    safe fn cos(v: f64) -> f64;
    safe fn tan(v: f64) -> f64;
    safe fn hypot(x: f64, y: f64) -> f64;
}
#[cfg(not(target_arch = "wasm32"))]
mod native {
    pub fn sin(v: f64) -> f64 {
        v.sin()
    }
    pub fn cos(v: f64) -> f64 {
        v.cos()
    }
    pub fn tan(v: f64) -> f64 {
        v.tan()
    }
    pub fn hypot(x: f64, y: f64) -> f64 {
        x.hypot(y)
    }
}
#[cfg(not(target_arch = "wasm32"))]
use native::*;

type Point = [f64; 2];
const ZERO: Point = [0.; 2];
const CUBIC: usize = 0;
const SURFACE: usize = 1;
#[derive(Clone, Copy, Default)]
struct Projection {
    origin: Point,
    top: Point,
    bottom: Point,
    x: Point,
    y: Point,
    g: f64,
    h: f64,
    wrap: f64,
    cosine: f64,
    sine: f64,
}
impl Projection {
    fn new([a, b, c, d, top, bottom]: [Point; 6], degrees: f64) -> Self {
        let dx1 = b[0] - c[0];
        let dx2 = d[0] - c[0];
        let sx = a[0] - b[0] + c[0] - d[0];
        let dy1 = b[1] - c[1];
        let dy2 = d[1] - c[1];
        let sy = a[1] - b[1] + c[1] - d[1];
        let den = dx1 * dy2 - dx2 * dy1;
        let (g, h) = if den == 0. {
            (0., 0.)
        } else {
            ((sx * dy2 - dx2 * sy) / den, (dx1 * sy - sx * dy1) / den)
        };
        let x = std::array::from_fn(|i| b[i] - a[i] + g * b[i]);
        let y = std::array::from_fn(|i| d[i] - a[i] + h * d[i]);
        let wrap = degrees * PI / 180.;
        Self {
            origin: a,
            x,
            y,
            g,
            h,
            top,
            bottom,
            wrap,
            cosine: cos(wrap),
            sine: sin(wrap),
        }
    }
    fn column(&self, u: f64) -> Point {
        if self.wrap > 0.001 {
            let theta = ((2. * u - 1.) * self.wrap).clamp(-FRAC_PI_2, FRAC_PI_2);
            [
                (sin(theta) / self.sine + 1.) / 2.,
                (cos(theta) - self.cosine) / (1. - self.cosine),
            ]
        } else {
            [u, 4. * u * (1. - u)]
        }
    }
    fn point(&self, [x, bend]: Point, v: f64) -> Point {
        let w = (self.g * x + self.h * v + 1.).max(0.001);
        std::array::from_fn(|i| {
            let p = (self.x[i] * x + self.y[i] * v + self.origin[i]) / w;
            p + ((1. - v) * self.top[i] + v * self.bottom[i]) * bend
        })
    }
}

fn cubic(row: &[Point], t: f64) -> Point {
    let s = 1. - t;
    let (a, b, c, d) = (s * s * s, 3. * t * s * s, 3. * t * t * s, t * t * t);
    std::array::from_fn(|i| a * row[0][i] + b * row[1][i] + c * row[2][i] + d * row[3][i])
}

struct Interval {
    start: usize,
    t: f64,
}
impl Interval {
    fn new(n: usize, t: f64) -> Self {
        let u = t.clamp(0., 1.) * (n - 1) as f64;
        let start = (u as usize).min(n - 2);
        Self {
            start,
            t: u - start as f64,
        }
    }
    #[inline]
    fn sample(&self, row: &[Point]) -> Point {
        let j = self.start;
        let t = self.t;
        std::array::from_fn(|k| {
            let (q, r) = (row[j][k], row[j + 1][k]);
            let p = if j == 0 { 2. * q - r } else { row[j - 1][k] };
            let s = if j + 2 == row.len() {
                2. * r - q
            } else {
                row[j + 2][k]
            };
            0.5 * (2. * q
                + (r - p) * t
                + (2. * p - 5. * q + 4. * r - s) * t * t
                + (3. * q - p - 3. * r + s) * t * t * t)
        })
    }
}

struct Map {
    // The first four pairs are the box and its two spin vectors.
    input: [Point; 68],
    n: usize,
    projection: Projection,
    envelope: [Point; 16],
    answer: Point,
    grid: Vec<f64>,
}
impl Default for Map {
    fn default() -> Self {
        Self {
            input: [ZERO; 68],
            n: 0,
            projection: Projection::default(),
            envelope: [ZERO; 16],
            answer: ZERO,
            grid: Vec::new(),
        }
    }
}
impl Map {
    fn start(&mut self, n: usize) -> bool {
        if n > 8
            || !self
                .input
                .iter()
                .take(
                    4 + match n {
                        CUBIC => 16,
                        SURFACE => 7,
                        _ => n * n,
                    },
                )
                .flatten()
                .all(|v| v.is_finite())
        {
            return false;
        }
        self.n = n;
        if n == CUBIC {
            let [x, y] = self.input[0];
            let [w, h] = self.input[1];
            for p in &mut self.input[4..20] {
                p[0] = x + p[0] * w;
                p[1] = y + p[1] * h;
            }
        } else if n == SURFACE {
            self.projection = Projection::new(
                std::array::from_fn(|i| self.input[4 + i]),
                self.input[10][0],
            );
        }
        // A missing span only affects normalisation. A degenerate envelope
        // is still collapsed onto its origin in the direction in question.
        for value in &mut self.input[1] {
            if *value == 0. {
                *value = 1.;
            }
        }
        true
    }

    fn across(&self, u: f64) -> [Point; 8] {
        let mut rows = [ZERO; 8];
        match self.n {
            CUBIC => {
                for (i, p) in rows[..4].iter_mut().enumerate() {
                    *p = cubic(&self.input[4 + 4 * i..], u);
                }
            }
            SURFACE => rows[0] = self.projection.column(u),
            n => {
                let interval = Interval::new(n, u);
                for (i, p) in rows[..n].iter_mut().enumerate() {
                    let at = 4 + n * i;
                    *p = interval.sample(&self.input[at..at + n]);
                }
            }
        }
        rows
    }
    fn down(&self, rows: &[Point; 8], x: f64, y: f64, v: f64) -> Point {
        let [a, b] = match self.n {
            CUBIC => cubic(rows, v),
            SURFACE => return self.projection.point(rows[0], v),
            n => {
                let [du, dv] = Interval::new(n, v).sample(&rows[..n]);
                [x + du * self.input[1][0], y + dv * self.input[1][1]]
            }
        };
        let [[m0, m1], [m2, m3]] = [self.input[2], self.input[3]];
        [m0 * a + m2 * b, m1 * a + m3 * b]
    }
    fn eval(&self, x: f64, y: f64, flat: bool) -> Point {
        if self.n == SURFACE {
            let column = if flat {
                [x, 0.]
            } else {
                self.projection.column(x)
            };
            return self.projection.point(column, y);
        }
        let u = (x - self.input[0][0]) / self.input[1][0];
        let v = (y - self.input[0][1]) / self.input[1][1];
        self.down(&self.across(u), x, y, v)
    }
    fn sample(
        &mut self,
        start: Point,
        size: Point,
        cols: usize,
        rows: usize,
        stretch: bool,
    ) -> *const f64 {
        if !(1..=192).contains(&cols) || !(1..=192).contains(&rows) {
            return std::ptr::null();
        }
        let mut min = [f64::INFINITY; 2];
        let mut max = [f64::NEG_INFINITY; 2];
        self.grid.resize(5 + 2 * (cols + 1) * (rows + 1), 0.);
        for i in 0..=cols {
            let x = start[0] + size[0] * i as f64 / cols as f64;
            let u = (x - self.input[0][0]) / self.input[1][0];
            let horizontal = self.across(u);
            for j in 0..=rows {
                let y = start[1] + size[1] * j as f64 / rows as f64;
                let v = (y - self.input[0][1]) / self.input[1][1];
                let p = self.down(&horizontal, x, y, v);
                let k = 5 + (j * (cols + 1) + i) * 2;
                for d in 0..2 {
                    min[d] = min[d].min(p[d]);
                    max[d] = max[d].max(p[d]);
                    self.grid[k + d] = p[d];
                }
            }
        }
        let mut factor = 1f64;
        if stretch {
            // The largest edge is sufficient. Keep the final norm in the
            // renderer's arithmetic without calling it for every grid edge.
            for (step, span) in [
                (2, size[0] / cols as f64),
                (2 * (cols + 1), size[1] / rows as f64),
            ] {
                let mut best = 0.;
                let mut vector = ZERO;
                for j in 0..=rows - usize::from(step != 2) {
                    for i in 0..=cols - usize::from(step == 2) {
                        let k = 5 + 2 * (j * (cols + 1) + i);
                        let dx = self.grid[k + step] - self.grid[k];
                        let dy = self.grid[k + step + 1] - self.grid[k + 1];
                        let square = dx * dx + dy * dy;
                        if square > best {
                            best = square;
                            vector = [dx, dy];
                        }
                    }
                }
                factor = factor.max(hypot(vector[0], vector[1]) / span);
            }
        }
        self.grid[..5].copy_from_slice(&[min[0], min[1], max[0], max[1], factor]);
        self.grid.as_ptr()
    }
}
thread_local! {static MAPPING:RefCell<Map>=RefCell::default();}

#[unsafe(no_mangle)]
pub extern "C" fn warp_controls(
    style: usize,
    bend: f64,
    h: f64,
    v: f64,
    vertical: u32,
    k: f64,
) -> *const f64 {
    let Some(points) = envelope::points(style, bend, h, v, vertical != 0, k) else {
        return std::ptr::null();
    };
    MAPPING.with_borrow_mut(|m| {
        m.envelope = points;
        m.envelope.as_ptr().cast()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn warp_input() -> *mut f64 {
    MAPPING.with_borrow_mut(|m| m.input.as_mut_ptr().cast())
}
#[unsafe(no_mangle)]
pub extern "C" fn warp_begin(mode: usize) -> bool {
    MAPPING.with_borrow_mut(|m| m.start(mode))
}
#[unsafe(no_mangle)]
pub extern "C" fn warp_point(x: f64, y: f64, flat: u32) -> *const f64 {
    MAPPING.with_borrow_mut(|m| {
        m.answer = m.eval(x, y, flat != 0);
        m.answer.as_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn warp_grid(
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    cols: usize,
    rows: usize,
    stretch: u32,
) -> *const f64 {
    MAPPING.with_borrow_mut(|m| m.sample([x, y], [w, h], cols, rows, stretch != 0))
}
