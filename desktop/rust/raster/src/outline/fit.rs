//! Fit piecewise cubics between corners, preserving the position and
//! smoothness of every handle exposed to the SFX tool.
use super::{Curve, Options, Point, acos};

fn generate(points: &[Point], u: &[f64], a: Point, b: Point) -> Curve {
    let start = points[0];
    let end = points[points.len() - 1];
    let (mut aa, mut ab, mut bb, mut x, mut y) = (0.0, 0.0, 0.0, 0.0, 0.0);
    for (&p, &t) in points.iter().zip(u) {
        let s = 1.0 - t;
        let f = 3.0 * s * s * t;
        let g = 3.0 * s * t * t;
        let q = a * f;
        let r = b * g;
        aa += q.dot(q);
        ab += q.dot(r);
        bb += r.dot(r);
        let d = p - (start * (s * s * s + f) + end * (g + t * t * t));
        x += q.dot(d);
        y += r.dot(d);
    }
    let det = aa * bb - ab * ab;
    let (mut l, mut r) = if det == 0.0 {
        (0.0, 0.0)
    } else {
        ((x * bb - y * ab) / det, (aa * y - ab * x) / det)
    };
    let length = (end - start).len();
    if l < 1e-6 * length || r < 1e-6 * length || l > 2.0 * length || r > 2.0 * length {
        l = length / 3.0;
        r = l;
    }
    Curve([start, start + a * l, end + b * r, end])
}

fn deviation(points: &[Point], u: &[f64], curve: Curve) -> (f64, usize) {
    let mut most = 0.0;
    let mut split = points.len() / 2;
    for i in 1..points.len() - 1 {
        let d = curve.at(u[i]) - points[i];
        let error = d.dot(d);
        if error >= most {
            most = error;
            split = i;
        }
    }
    (most, split)
}

fn refine(points: &[Point], parameters: &mut [f64], curve: Curve) {
    let [a, b, c, d] = curve.0;
    for (&p, value) in points.iter().zip(parameters) {
        let t = *value;
        let s = 1.0 - t;
        let q = curve.at(t) - p;
        let first = ((b - a) * (s * s) + (c - b) * (2.0 * s * t) + (d - c) * (t * t)) * 3.0;
        let second = ((c - b * 2.0 + a) * s + (d - c * 2.0 + b) * t) * 6.0;
        let den = first.dot(first) + q.0 * second.0 + q.1 * second.1;
        if den.abs() >= 1e-12 {
            *value = (t - q.dot(first) / den).clamp(0.0, 1.0);
        }
    }
}

struct Fitter {
    parameters: Vec<f64>,
    curves: Vec<Curve>,
    tolerance: f64,
}
impl Fitter {
    fn fit(&mut self, points: &[Point], a: Point, b: Point, depth: u32) {
        let n = points.len();
        if n == 2 || depth > 24 {
            let last = points[n - 1];
            let length = (last - points[0]).len() / 3.0;
            self.curves.push(Curve([
                points[0],
                points[0] + a * length,
                last + b * length,
                last,
            ]));
            return;
        }
        let u = &mut self.parameters;
        u.clear();
        u.push(0.0);
        let mut length = 0.0;
        for pair in points.windows(2) {
            length += (pair[1] - pair[0]).len();
            u.push(length);
        }
        if length > 0.0 {
            for x in &mut *u {
                *x /= length;
            }
        }
        let mut curve = generate(points, u, a, b);
        let (mut most, mut split) = deviation(points, u, curve);
        if most < self.tolerance {
            self.curves.push(curve);
            return;
        }
        if most < 4.0 * self.tolerance {
            for _ in 0..12 {
                refine(points, u, curve);
                curve = generate(points, u, a, b);
                (most, split) = deviation(points, u, curve);
                if most < self.tolerance {
                    self.curves.push(curve);
                    return;
                }
            }
        }
        split = split.clamp(1, n - 2);
        let tangent = (points[split - 1] - points[split + 1]).unit();
        self.fit(&points[..=split], a, tangent, depth + 1);
        self.fit(&points[split..], tangent * (-1.0), b, depth + 1);
    }
}

fn tangent(points: &[Point], i: usize, step: usize, reach: f64) -> Point {
    let mut travelled = 0.0;
    let mut k = i;
    for _ in 0..points.len() {
        if travelled >= reach {
            break;
        }
        let j = (k + step) % points.len();
        travelled += (points[j] - points[k]).len();
        k = j;
    }
    (points[k] - points[i]).unit()
}
fn run_tangent(points: &[Point], forward: bool, reach: f64) -> Point {
    let n = points.len();
    let at = |i: usize| if forward { i } else { n - i - 1 };
    let mut total = 0.0;
    for i in 1..n {
        total += (points[at(i)] - points[at(i - 1)]).len();
    }
    let near_at = 1.2_f64.min(total * 0.15);
    let far_at = (reach * 1.5).min(total * 0.45);
    let (mut near, mut far) = (0, None);
    let mut travelled = 0.0;
    for i in 1..n {
        travelled += (points[at(i)] - points[at(i - 1)]).len();
        if travelled <= near_at {
            near = i;
        }
        if travelled <= far_at {
            far = Some(i);
        }
        if travelled > near_at && travelled > far_at {
            break;
        }
    }
    let index = far.filter(|&j| j != near).unwrap_or(1);
    let t = (points[at(index)] - points[at(near)]).unit();
    if t.0 != 0.0 || t.1 != 0.0 {
        t
    } else {
        (points[at(n - 1)] - points[at(0)]).unit()
    }
}
fn corners(points: &[Point], reach: f64, angle: f64) -> Vec<usize> {
    let n = points.len();
    if n < 6 {
        return vec![];
    }
    let turn = (0..n)
        .map(|i| {
            let a = tangent(points, i, n - 1, reach);
            let b = tangent(points, i, 1, reach);
            acos((-a.dot(b)).clamp(-1.0, 1.0))
        })
        .collect::<Vec<_>>();
    let window = (reach.round() as usize).max(2).min(n);
    let maxima = (0..n)
        .filter(|&i| {
            if turn[i] < angle {
                return false;
            }
            (1..=window).all(|k| turn[(i + k) % n] <= turn[i] && turn[(i + n - k) % n] < turn[i])
        })
        .collect::<Vec<_>>();
    if maxima.len() < 2 {
        return maxima;
    }
    maxima
        .iter()
        .enumerate()
        .filter_map(|(k, &i)| {
            let j = maxima[(k + 1) % maxima.len()];
            ((points[j] - points[i]).len() > reach * 0.75 || turn[i] >= turn[j]).then_some(i)
        })
        .collect()
}
fn straight(curve: &Curve) -> bool {
    let [start, a, b, end] = curve.0;
    let d = end - start;
    let length = d.len();
    if length < 1e-9 {
        return true;
    }
    let near = |p: Point| {
        let v = p - start;
        let t = v.dot(d) / (length * length);
        (-0.05..=1.05).contains(&t) && (v.0 * d.1 - v.1 * d.0).abs() / length < 0.35
    };
    near(a) && near(b)
}
pub(super) fn fit(
    points: &[Point],
    opt: Options,
    forced: &[usize],
    out: &mut Vec<f64>,
) -> Option<usize> {
    let n = points.len();
    if n < 3 {
        return Some(0);
    }
    let mut cuts = corners(points, opt.reach, opt.angle);
    if !forced.is_empty() {
        if forced.iter().any(|&i| i >= n) {
            return None;
        }
        cuts.extend_from_slice(forced);
        cuts.sort_unstable();
        cuts.dedup();
    }
    let mut fit = Fitter {
        parameters: vec![],
        curves: vec![],
        tolerance: opt.tolerance * opt.tolerance,
    };
    let mut corner_starts = Vec::new();
    let mut run = Vec::new();
    if cuts.is_empty() {
        let mut first = 0;
        for i in 1..n {
            if points[i].0 < points[first].0 {
                first = i;
            }
        }
        run.extend_from_slice(&points[first..]);
        run.extend_from_slice(&points[..=first]);
        let centre = (run[n - 1] - run[1]).unit();
        fit.fit(&run, centre * (-1.0), centre, 0);
    } else {
        for (k, &a) in cuts.iter().enumerate() {
            let b = cuts[(k + 1) % cuts.len()];
            run.clear();
            if b > a {
                run.extend_from_slice(&points[a..=b]);
            } else {
                run.extend_from_slice(&points[a..]);
                run.extend_from_slice(&points[..=b]);
            }
            corner_starts.push(fit.curves.len());
            fit.fit(
                &run,
                run_tangent(&run, true, opt.reach),
                run_tangent(&run, false, opt.reach),
                0,
            );
        }
    }
    let curves = &fit.curves;
    let count = curves.len();
    let mut before = straight(curves.last()?);
    let mut corners = corner_starts.into_iter().peekable();
    for (i, c) in curves.iter().enumerate() {
        let after = straight(c);
        let at = c.0[0];
        let prev = if before {
            at
        } else {
            curves[(i + count - 1) % count].0[2]
        };
        let next = if after { at } else { c.0[1] };
        let corner = corners.next_if_eq(&i).is_some();
        let smooth = if corner || (before && after) {
            0.0
        } else {
            1.0
        };
        out.extend_from_slice(&[at.0, at.1, prev.0, prev.1, next.0, next.1, smooth]);
        before = after;
    }
    Some(count)
}
