//! SFX letter outlines and on-curve hit testing. Keep chord and angle
//! reductions identical to the shared editor, including last-bit ties at
//! mirrored corners. The modules exchange anchors as seven consecutive f64s.
mod edges;
mod fit;
use std::cell::RefCell;

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "math")]
unsafe extern "C" {
    safe fn hypot(x: f64, y: f64) -> f64;
    safe fn acos(v: f64) -> f64;
}
#[cfg(not(target_arch = "wasm32"))]
fn hypot(x: f64, y: f64) -> f64 {
    x.hypot(y)
}
#[cfg(not(target_arch = "wasm32"))]
fn acos(v: f64) -> f64 {
    v.acos()
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Point(f64, f64);
impl std::ops::Add for Point {
    type Output = Self;
    fn add(self, b: Self) -> Self {
        Self(self.0 + b.0, self.1 + b.1)
    }
}
impl std::ops::Sub for Point {
    type Output = Self;
    fn sub(self, b: Self) -> Self {
        Self(self.0 - b.0, self.1 - b.1)
    }
}
impl std::ops::Mul<f64> for Point {
    type Output = Self;
    fn mul(self, k: f64) -> Self {
        Self(self.0 * k, self.1 * k)
    }
}
impl Point {
    fn len(self) -> f64 {
        hypot(self.0, self.1)
    }
    fn dot(self, b: Self) -> f64 {
        self.0 * b.0 + self.1 * b.1
    }
    fn unit(self) -> Self {
        let d = self.len();
        if d > 1e-12 {
            Self(self.0 / d, self.1 / d)
        } else {
            Self(0., 0.)
        }
    }
}
#[derive(Clone, Copy)]
struct Curve([Point; 4]);
impl Curve {
    fn at(self, t: f64) -> Point {
        let s = 1.0 - t;
        let [a, b, c, d] = self.0;
        a * (s * s * s) + b * (3.0 * s * s * t) + c * (3.0 * s * t * t) + d * (t * t * t)
    }
    fn nearest(self, p: Point, best: f64) -> Option<(f64, f64)> {
        // A cubic lies inside the bounding box of its control points.
        // Skip all 45 evaluations for segments which cannot beat the hit.
        if best.is_finite() {
            let mut dx = [f64::INFINITY; 4];
            for v in self.0 {
                dx[0] = dx[0].min(v.0 - p.0);
                dx[1] = dx[1].min(p.0 - v.0);
                dx[2] = dx[2].min(v.1 - p.1);
                dx[3] = dx[3].min(p.1 - v.1);
            }
            let d = Point(dx[0].max(dx[1]).max(0.0), dx[2].max(dx[3]).max(0.0));
            if d.dot(d) > best + 1e-9 {
                return None;
            }
        }
        let mut t = 0.;
        let mut err = f64::INFINITY;
        let update = |t: &mut f64, err: &mut f64, u: f64| {
            if !(0.0..=1.0).contains(&u) {
                return;
            }
            let delta = self.at(u) - p;
            let d = delta.dot(delta);
            if d < *err {
                *err = d;
                *t = u;
            }
        };
        for i in 0..=24 {
            update(&mut t, &mut err, i as f64 / 24.0);
        }
        let mut step = 1.0 / 24.0;
        for _ in 0..10 {
            step *= 0.5;
            for probe in [t - step, t + step] {
                update(&mut t, &mut err, probe);
            }
        }
        (err < best).then_some((t, err))
    }
}
#[derive(Clone, Copy)]
struct Options {
    tolerance: f64,
    angle: f64,
    reach: f64,
}
impl Options {
    fn new(tolerance: f64, angle: f64, reach: f64) -> Option<Self> {
        (tolerance.is_finite() && angle.is_finite() && (0.0..=256.0).contains(&reach)).then_some(
            Self {
                tolerance,
                angle,
                reach,
            },
        )
    }
}
#[derive(Default)]
struct Workspace {
    alpha: Vec<u8>,
    input: Vec<f64>,
    output: Vec<f64>,
}
impl Workspace {
    fn read_contours(&self, mut visit: impl FnMut(usize, usize, Curve)) -> Option<()> {
        let mut at = 0;
        let mut c = 0;
        while at < self.input.len() {
            let n = self.input[at] as usize;
            if n == 0 || n > (self.input.len() - at - 1) / 7 {
                return None;
            }
            at += 1;
            for i in 0..n {
                let a = at + i * 7;
                let b = at + ((i + 1) % n) * 7;
                let p = |k| Point(self.input[k], self.input[k + 1]);
                visit(c, i, Curve([p(a), p(a + 4), p(b + 2), p(b)]));
            }
            at += 7 * n;
            c += 1;
        }
        Some(())
    }
}
thread_local! {static PATH:RefCell<Workspace>=RefCell::default();}
#[unsafe(no_mangle)]
pub extern "C" fn outline_mask(size: usize) -> *mut u8 {
    if !(1..=4 * 1024 * 1024).contains(&size) {
        return std::ptr::null_mut();
    }
    PATH.with_borrow_mut(|s| {
        s.alpha.resize(size, 0);
        s.alpha.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn outline_points(size: usize) -> *mut f64 {
    if !(1..=2 * 1024 * 1024).contains(&size) {
        return std::ptr::null_mut();
    }
    PATH.with_borrow_mut(|s| {
        s.input.resize(size, 0.0);
        s.input.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn outline_trace(
    w: usize,
    h: usize,
    iso: f64,
    speck: f64,
    tolerance: f64,
    angle: f64,
    reach: f64,
    raw: u32,
) -> *const f64 {
    PATH.with_borrow_mut(|s| {
        let opt = Options::new(tolerance, angle, reach)?;
        let mut paths = edges::loops(&s.alpha, w, h, iso)?;
        if raw == 0 {
            paths.retain(|p| edges::area(p).abs() >= speck);
            edges::orient(&mut paths)?;
        }
        s.output.clear();
        s.output.push(0.);
        for path in paths {
            let record = s.output.len();
            s.output.push(0.);
            let count = if raw == 0 {
                fit::fit(&path, opt, &[], &mut s.output)?
            } else {
                for p in &path {
                    s.output.extend_from_slice(&[p.0, p.1]);
                }
                path.len()
            };
            if count < 2 {
                s.output.truncate(record);
            } else {
                s.output[record] = count as f64;
            }
        }
        s.output[0] = s.output.len() as f64;
        Some(s.output.as_ptr())
    })
    .unwrap_or(std::ptr::null())
}
#[unsafe(no_mangle)]
pub extern "C" fn outline_fit(n: usize, tolerance: f64, angle: f64, reach: f64) -> *const f64 {
    PATH.with_borrow_mut(|s| {
        let opt = Options::new(tolerance, angle, reach)?;
        if n < 3 || n > s.input.len() / 2 {
            return None;
        }
        let (src, forced) = s.input.split_at(n * 2);
        let points = src
            .as_chunks::<2>()
            .0
            .iter()
            .map(|p| Point(p[0], p[1]))
            .collect::<Vec<_>>();
        let extra = forced.iter().map(|v| *v as usize).collect::<Vec<_>>();
        s.output.clear();
        s.output.push(0.0);
        let count = fit::fit(&points, opt, &extra, &mut s.output)?;
        s.output[0] = count as f64;
        Some(s.output.as_ptr())
    })
    .unwrap_or(std::ptr::null())
}
#[unsafe(no_mangle)]
pub extern "C" fn outline_nearest(x: f64, y: f64) -> *const f64 {
    PATH.with_borrow_mut(|s| {
        let p = Point(x, y);
        let mut best = f64::INFINITY;
        let mut hit = None;
        s.read_contours(|c, i, curve| {
            if let Some((t, d2)) = curve.nearest(p, best) {
                best = d2;
                let q = curve.at(t);
                hit = Some([c as f64, i as f64, t, q.0, q.1, d2, d2.sqrt()]);
            }
        })?;
        s.output.clear();
        s.output.extend_from_slice(&hit?);
        Some(s.output.as_ptr())
    })
    .unwrap_or(std::ptr::null())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn holes_and_islands_wind_in_opposite_directions() {
        let mut alpha = [0u8; 17 * 17];
        for (i, p) in alpha.iter_mut().enumerate() {
            let radius = (i % 17).abs_diff(8).max((i / 17).abs_diff(8));
            *p = if (3..=5).contains(&radius) { 0 } else { 255 };
        }
        let mut paths = edges::loops(&alpha, 17, 17, 128.0).unwrap();
        edges::orient(&mut paths).unwrap();
        assert_eq!(paths.len(), 3);
        assert!(edges::area(&paths[0]) > 0.0);
        assert!(edges::area(&paths[1]) < 0.0);
        assert!(edges::area(&paths[2]) > 0.0);
    }
    #[test]
    fn hit_and_tolerance_on_a_diagonal() {
        let c = Curve([
            Point(0., 0.),
            Point(5., 5.),
            Point(15., 15.),
            Point(20., 20.),
        ]);
        assert_eq!(c.nearest(Point(11., 9.), f64::INFINITY), Some((0.5, 2.0)));
        assert_eq!(c.nearest(Point(-5., -5.), 49.0), None);
    }
}
