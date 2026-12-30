mod lobes;
mod map;
use super::{Point, cos, exp, hypot, path, sin};
use map::{Map, Tail};
use std::cell::RefCell;
const HEADER: usize = 26;
const MAX: usize = path::MAX_POINTS * 4;
struct Shape<'a> {
    n: usize,
    points: &'a [Point],
    weights: &'a [f64],
    base: &'a [Point],
    angles: &'a [f64],
    valleys: &'a [f64],
    pulls: &'a [[f64; 5]],
}
struct Stroke {
    xy: Vec<Point>,
    source: Vec<usize>,
}
impl Stroke {
    fn push(&mut self, point: Point, i: usize) {
        self.xy.push(point);
        self.source.push(i);
    }
    fn pull(&mut self, map: &Map, pulls: &[[f64; 5]], tail_weights: Option<&[f64]>) {
        let [l, t, r, b] = map.to;
        for &[u, v, dx, dy, radius] in pulls {
            let [x, y] = map.spin([l + (r - l) * u, t + (b - t) * v]);
            let delta = map.turn([dx, dy]);
            let scale = 2. * radius * radius;
            if scale == 0. {
                continue;
            }
            for (p, &index) in self.xy.iter_mut().zip(&self.source) {
                // Keep the tip on its handle when the nearby outline moves.
                let influence = tail_weights.map_or(1., |weights| 1. - weights[index]);
                let k = influence * exp(-((p[0] - x).powi(2) + (p[1] - y).powi(2)) / scale);
                p[0] += delta[0] * k;
                p[1] += delta[1] * k;
            }
        }
    }
    fn sample(self, count: usize, tip: Point, out: &mut Vec<f64>) -> Option<()> {
        let n = self.xy.len();
        if n < 2 {
            return None;
        }
        let mut lengths = Vec::with_capacity(n + 1);
        let mut length = 0.;
        lengths.push(length);
        for (i, &p) in self.xy.iter().enumerate() {
            let q = self.xy[(i + 1) % n];
            length += hypot(q[0] - p[0], q[1] - p[1]);
            lengths.push(length);
        }
        let m = (length.round() as usize).max(8);
        if m > MAX || !length.is_finite() {
            return None;
        }
        out.clear();
        out.resize(4 + 4 * m, 0.);
        let mut seg = 0;
        let mut area = 0.;
        let total = count as f64;
        for k in 0..m {
            let s = k as f64 * length / m as f64;
            while seg + 1 < n && lengths[seg + 1] < s {
                seg += 1;
            }
            let j = (seg + 1) % n;
            let share = (s - lengths[seg]) / (lengths[seg + 1] - lengths[seg]).max(1e-9);
            let (a, b) = (self.xy[seg], self.xy[j]);
            let x = a[0] + (b[0] - a[0]) * share;
            let y = a[1] + (b[1] - a[1]) * share;
            let (start, end) = (self.source[seg] as f64, self.source[j] as f64);
            let mut delta = end - start;
            if delta > total / 2. {
                delta -= total;
            }
            if delta < -total / 2. {
                delta += total;
            }
            out[4 + k] = x;
            out[4 + k + m] = y;
            out[4 + k + m * 2] = if delta.abs() <= 4. {
                (((start + delta * share) % total) + total) % total
            } else if share < 0.5 {
                start
            } else {
                end
            };
            if k > 0 {
                area += out[3 + k] * y - x * out[3 + k + m];
            }
        }
        area += out[3 + m] * out[4 + m] - out[4] * out[3 + 2 * m];
        for i in 0..m {
            let a = 4 + (i + m - 2) % m;
            let b = 4 + (i + 2) % m;
            out[4 + 3 * m + i] = path::angle([out[a], out[a + m]], [out[b], out[b + m]]);
        }
        out[..4].copy_from_slice(&[m as f64, f64::from(area < 0.), tip[0], tip[1]]);
        Some(())
    }
}
#[derive(Default)]
struct Edit {
    n: usize,
    marks: usize,
    input: Vec<f64>,
    out: Vec<f64>,
}
impl Edit {
    fn apply(&mut self) -> Option<()> {
        let n = self.n;
        if n < 8 || self.input.iter().any(|v| !v.is_finite()) {
            return None;
        }
        let (p, body) = self.input.split_at(HEADER);
        let map = Map::new(p);
        let tail = (p[14] != 0.).then(|| Tail::new(&map, p));
        if tail.as_ref().is_some_and(|t| t.start >= n || t.length >= n) {
            return None;
        }
        let (points, rest) = body.split_at(2 * n);
        let (weights, rest) = rest.split_at(n);
        let (base, rest) = rest.split_at(2 * n);
        let (angles, rest) = rest.split_at(n);
        let (valleys, pulls) = rest.split_at(self.marks);
        let shape = Shape {
            n,
            points: points.as_chunks::<2>().0,
            weights,
            base: base.as_chunks::<2>().0,
            angles,
            valleys,
            pulls: pulls.as_chunks::<5>().0,
        };
        let mut stroke = Stroke {
            xy: Vec::with_capacity(n),
            source: Vec::with_capacity(n),
        };
        let (start, len) = if map.kind == 2 && self.marks >= 4 {
            shape.repeat(&map, tail.as_ref(), &mut stroke)?;
            tail.as_ref().map_or((0, 0), |t| (t.start, t.length))
        } else {
            (0, n)
        };
        for k in 0..len {
            let i = (start + k) % n;
            let p = shape.points[i];
            let weight = shape.weights[i];
            let body = map.point(p);
            let dest = if let Some(t) = tail.as_ref().filter(|_| weight > 0.) {
                t.apply(p, weight, body)
            } else {
                body
            };
            stroke.push(dest, i);
        }
        if stroke.xy.len().saturating_mul(shape.pulls.len()) > 16 * 1024 * 1024 {
            return None;
        }
        stroke.pull(&map, shape.pulls, tail.as_ref().map(|_| weights));
        stroke.sample(n, tail.map_or([0.; 2], |t| t.destination), &mut self.out)
    }
}
thread_local! {static EDIT:RefCell<Edit>=RefCell::default();}
#[unsafe(no_mangle)]
pub extern "C" fn bubble_shape_data(n: usize, marks: usize, pulls: usize) -> *mut f64 {
    if !(8..=path::MAX_POINTS).contains(&n) || marks > n || pulls > 512 {
        return std::ptr::null_mut();
    }
    EDIT.with_borrow_mut(|e| {
        e.n = n;
        e.marks = marks;
        e.input.resize(HEADER + 6 * n + marks + pulls * 5, 0.);
        e.input.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn bubble_shape_map() -> *const f64 {
    EDIT.with_borrow_mut(|e| {
        if e.apply().is_some() {
            e.out.as_ptr()
        } else {
            std::ptr::null()
        }
    })
}
