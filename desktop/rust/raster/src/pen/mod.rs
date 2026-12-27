//! Geometric work path operations. The path is immutable between history
//! steps. A bounding tree over ordered groups of knots keeps pointer motion
//! independent of the total number of anchors on a traced bubble or panel.
use std::cell::RefCell;
mod svg;

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "math")]
unsafe extern "C" {
    safe fn hypot(x: f64, y: f64) -> f64;
}
#[cfg(not(target_arch = "wasm32"))]
fn hypot(x: f64, y: f64) -> f64 {
    x.hypot(y)
}

type Point = [f64; 2];
type Curve = [Point; 4];
type Bounds = [f64; 4];
const LIMIT: usize = 131072;
const CHUNK: usize = 8;
const EMPTY: Bounds = [
    f64::INFINITY,
    f64::INFINITY,
    f64::NEG_INFINITY,
    f64::NEG_INFINITY,
];
fn extend(rect: Bounds, p: Point) -> Bounds {
    [
        rect[0].min(p[0]),
        rect[1].min(p[1]),
        rect[2].max(p[0]),
        rect[3].max(p[1]),
    ]
}
fn union(a: Bounds, b: Bounds) -> Bounds {
    [
        a[0].min(b[0]),
        a[1].min(b[1]),
        a[2].max(b[2]),
        a[3].max(b[3]),
    ]
}
fn covers(b: Bounds, p: Point, r: f64) -> bool {
    p[0] >= b[0] - r && p[1] >= b[1] - r && p[0] <= b[2] + r && p[1] <= b[3] + r
}
fn lerp(a: Point, b: Point, t: f64) -> Point {
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}
fn split(c: Curve, t: f64) -> [Curve; 2] {
    let first = lerp(c[0], c[1], t);
    let mid = lerp(c[1], c[2], t);
    let last = lerp(c[2], c[3], t);
    let a = lerp(first, mid, t);
    let b = lerp(mid, last, t);
    let p = lerp(a, b, t);
    [[c[0], first, a, p], [p, b, last, c[3]]]
}
fn distance(a: Point, b: Point) -> f64 {
    hypot(a[0] - b[0], a[1] - b[1])
}
fn location(c: Curve, p: Point) -> (f64, f64) {
    const UNITS: usize = 24;
    let mut at = 0.;
    let mut best = f64::INFINITY;
    // Keep the editor's sampling order, including which end wins a tie
    // on a loop or a retraced section.
    let estimate = |t: f64| distance(split(c, t)[0][3], p);
    for j in 0..=UNITS {
        let t = j as f64 / UNITS as f64;
        let d = estimate(t);
        if d < best {
            best = d;
            at = t;
        }
    }
    let mut lo = (at - 1. / UNITS as f64).max(0.);
    let mut hi = (at + 1. / UNITS as f64).min(1.);
    for _ in 0..16 {
        let u = lo + (hi - lo) / 3.;
        let v = hi - (hi - lo) / 3.;
        if estimate(u) < estimate(v) {
            hi = v;
        } else {
            lo = u;
        }
    }
    let t = (lo + hi) / 2.;
    (t, estimate(t))
}
fn flatten(c: Curve, threshold: f64, out: &mut Vec<Point>, depth: usize) -> bool {
    let dx = c[3][0] - c[0][0];
    let dy = c[3][1] - c[0][1];
    let len = dx * dx + dy * dy;
    let cross = |[x, y]: Point| ((x - c[3][0]) * dy - (y - c[3][1]) * dx).abs();
    let deviation = if len < 1e-9 {
        distance(c[1], c[0]) + distance(c[2], c[0])
    } else {
        (cross(c[1]) + cross(c[2])) / len.sqrt()
    };
    if deviation <= threshold || depth > 14 {
        if out.len() >= 1024 * 1024 {
            return false;
        }
        out.push(c[3]);
        return true;
    }
    let [a, b] = split(c, 0.5);
    flatten(a, threshold, out, depth + 1) && flatten(b, threshold, out, depth + 1)
}
#[derive(Clone, Copy, Debug)]
struct Subpath {
    start: usize,
    count: usize,
    open: bool,
}
#[derive(Clone, Copy)]
struct Segment {
    path: usize,
    knot: usize,
    curve: Curve,
    hull: Bounds,
    edge: bool,
}
impl Segment {
    fn new(path: usize, knot: usize, data: &[f64], next: Option<&[f64]>) -> Self {
        let at = [data[2], data[3]];
        let curve = match next {
            None => [at; 4],
            Some(to) => [at, [data[4], data[5]], [to[0], to[1]], [to[2], to[3]]],
        };
        let hull = curve.into_iter().fold(EMPTY, extend);
        Self {
            path,
            knot,
            curve,
            hull,
            edge: next.is_some(),
        }
    }
}
#[derive(Default)]
struct Path {
    input: Vec<f64>,
    subs: Vec<Subpath>,
    parts: Vec<Segment>,
    tree: Vec<Bounds>,
    result: [f64; 4],
    out: Vec<Point>,
    line: String,
    nodes: String,
    picked: String,
    selection: Vec<u8>,
    lengths: [u32; 6],
}
#[derive(Clone, Copy)]
struct View {
    offset: Point,
    zoom: f64,
}
impl View {
    fn screen(self, p: Point) -> Point {
        [
            p[0] * self.zoom + self.offset[0],
            p[1] * self.zoom + self.offset[1],
        ]
    }
    fn page(self, p: Point) -> Point {
        [
            (p[0] - self.offset[0]) / self.zoom,
            (p[1] - self.offset[1]) / self.zoom,
        ]
    }
}
impl Path {
    fn reserve(&mut self, values: usize) -> *mut f64 {
        self.input.clear();
        self.subs.clear();
        self.parts.clear();
        self.tree.clear();
        if values == 0 || values > LIMIT * 7 {
            return std::ptr::null_mut();
        }
        self.input.resize(values, 0.);
        self.input.as_mut_ptr()
    }
    fn build(&mut self, subs: usize) -> bool {
        self.subs.clear();
        self.parts.clear();
        self.tree.clear();
        if subs == 0 || subs > LIMIT || !self.input.iter().all(|v| v.is_finite() && v.abs() < 1e9) {
            return false;
        }
        let mut offset = 0;
        for path in 0..subs {
            let Some(&v) = self.input.get(offset) else {
                return false;
            };
            offset += 1;
            let open = v < 0.;
            let n = v.abs() as usize;
            if n > LIMIT - self.parts.len() || v.fract() != 0. || offset + n * 6 > self.input.len()
            {
                return false;
            }
            self.subs.push(Subpath {
                start: self.parts.len(),
                count: n,
                open,
            });
            let knots = &self.input[offset..offset + 6 * n];
            offset += 6 * n;
            for k in 0..n {
                let following = if k + 1 < n {
                    Some(&knots[(k + 1) * 6..])
                } else if !open && n > 1 {
                    Some(knots)
                } else {
                    None
                };
                self.parts
                    .push(Segment::new(path, k, &knots[k * 6..], following));
            }
        }
        if offset != self.input.len() {
            return false;
        }
        let base = self.parts.len().div_ceil(CHUNK).next_power_of_two();
        self.tree.resize(2 * base, EMPTY);
        for (i, chunk) in self.parts.chunks(CHUNK).enumerate() {
            self.tree[i + base] = chunk.iter().fold(EMPTY, |b, s| union(b, s.hull));
        }
        for i in (1..base).rev() {
            self.tree[i] = union(self.tree[i * 2], self.tree[i * 2 + 1]);
        }
        self.selection.resize(self.parts.len(), 0);
        self.selection.fill(0);
        true
    }
    fn nearby(&self, index: usize, p: Point, reach: f64, visit: &mut impl FnMut(&Segment)) {
        if !covers(self.tree[index], p, reach) {
            return;
        }
        let base = self.tree.len() / 2;
        if index >= base {
            let start = (index - base) * CHUNK;
            for part in self.parts[start..(start + CHUNK).min(self.parts.len())].iter() {
                visit(part);
            }
            return;
        }
        self.nearby(2 * index, p, reach, visit);
        self.nearby(2 * index + 1, p, reach, visit);
    }
    fn pick(&self, view: View, at: Point, r: f64) -> [f64; 4] {
        let mut result = [0.; 4];
        if self.tree.is_empty() || !(view.zoom > 0. && r >= 0.) {
            return result;
        }
        let page = view.page(at);
        let mut best = r;
        self.nearby(1, page, (r + 1e-6) / view.zoom, &mut |part| {
            let p = view.screen(part.curve[0]);
            let dx = p[0] - at[0];
            let dy = p[1] - at[1];
            if dx.abs() > best || dy.abs() > best {
                return;
            }
            let d = hypot(dx, dy);
            if d <= best {
                best = d;
                result = [1., part.path as f64, part.knot as f64, 0.];
            }
        });
        if result[0] > 0. {
            return result;
        }
        let near = r * 0.8 / view.zoom;
        best = near;
        self.nearby(1, page, near, &mut |part| {
            if !part.edge || !covers(part.hull, page, near) {
                return;
            }
            let (t, d) = location(part.curve, page);
            if d <= best && t > 0.001 && t < 0.999 {
                best = d;
                result = [2., part.path as f64, part.knot as f64, t];
            }
        });
        result
    }
    fn polyline(&mut self, sub: usize, tolerance: f64) -> usize {
        self.out.clear();
        let Some(s) = self.subs.get(sub) else {
            return 0;
        };
        if s.count == 0 || !(tolerance.is_finite() && tolerance > 0.) {
            return 0;
        }
        let parts = &self.parts[s.start..s.start + s.count];
        self.out.push(parts[0].curve[0]);
        for s in parts {
            if s.edge && !flatten(s.curve, tolerance, &mut self.out, 0) {
                self.out.clear();
                return 0;
            }
        }
        self.out.len()
    }
}
thread_local! {static PATH:RefCell<Path>=RefCell::default();}
#[unsafe(no_mangle)]
pub extern "C" fn pen_input(values: usize) -> *mut f64 {
    PATH.with_borrow_mut(|path| path.reserve(values))
}
#[unsafe(no_mangle)]
pub extern "C" fn pen_build(subs: usize) -> u32 {
    PATH.with_borrow_mut(|path| u32::from(path.build(subs)))
}
#[unsafe(no_mangle)]
pub extern "C" fn pen_pick(x: f64, y: f64, ox: f64, oy: f64, zoom: f64, r: f64) -> *const f64 {
    PATH.with_borrow_mut(|s| {
        s.result = s.pick(
            View {
                offset: [ox, oy],
                zoom,
            },
            [x, y],
            r,
        );
        s.result.as_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn pen_flatten(sub: usize, tolerance: f64) -> usize {
    PATH.with_borrow_mut(|s| s.polyline(sub, tolerance))
}
#[unsafe(no_mangle)]
pub extern "C" fn pen_points() -> *const f64 {
    PATH.with_borrow(|s| s.out.as_ptr().cast())
}
#[unsafe(no_mangle)]
pub extern "C" fn pen_select() -> *mut u8 {
    PATH.with_borrow_mut(|s| {
        s.selection.fill(0);
        s.selection.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn pen_svg(ox: f64, oy: f64, zoom: f64, size: f64) -> *const u32 {
    PATH.with_borrow_mut(|s| {
        s.svg(
            View {
                offset: [ox, oy],
                zoom,
            },
            size,
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn line(open: bool) -> Path {
        let mut path = Path {
            input: vec![
                if open { -3. } else { 3. },
                0.,
                0.,
                0.,
                0.,
                0.,
                0.,
                44.,
                0.,
                44.,
                0.,
                44.,
                0.,
                44.,
                44.,
                44.,
                44.,
                44.,
                44.,
                1.,
                44.,
                44.,
                44.,
                44.,
                44.,
                44.,
            ],
            ..Path::default()
        };
        assert!(path.build(2));
        path
    }
    const UNIT: View = View {
        zoom: 1.,
        offset: [0., 0.],
    };
    #[test]
    fn closure_and_hit_order() {
        let mut a = line(true);
        assert_eq!(a.polyline(0, 0.1), 3);
        assert_eq!(a.pick(UNIT, [44., 44.], 7.), [1., 1., 0., 0.]);
        assert_eq!(a.pick(UNIT, [20., 20.], 7.), [0.; 4]);
        let mut b = line(false);
        assert_eq!(b.polyline(0, 0.1), 4);
        let hit = b.pick(UNIT, [22., 22.], 7.);
        assert_eq!(&hit[..3], &[2., 0., 2.]);
        assert!((hit[3] - 0.5).abs() < 0.0001);
        b.svg(UNIT, 0.);
        assert_eq!(b.line, "M0 0L44 0L44 44L0 0ZM44 44");
        b.input.pop();
        assert!(!b.build(2));
        assert_eq!(b.pick(UNIT, [44., 44.], 7.), [0.; 4]);
    }
    #[test]
    fn coincident_endpoints_and_curved_handles() {
        let mut p = Path {
            input: vec![-2., 0., 0., 0., 0., 20., 30., -20., 30., 0., 0., 0., 0.],
            ..Default::default()
        };
        assert!(p.build(1));
        assert!(p.polyline(0, 0.1) > 12);
        assert_eq!(p.out.first(), p.out.last());
        let view = View {
            offset: [110.125, -5.75],
            zoom: 3.,
        };
        let hit = p.pick(view, view.screen([0., 22.5]), 4.);
        assert_eq!(hit[0], 2.);
        assert!(p.polyline(0, 0.1) > p.polyline(0, 0.5));
    }
}
