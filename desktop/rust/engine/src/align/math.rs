use super::Point;
use std::array;

pub(super) type Mat = [f64; 9];
pub(super) type Size = [usize; 2];
pub(super) const ID: Mat = [1., 0., 0., 0., 1., 0., 0., 0., 1.];
pub(super) fn translate(x: f64, y: f64) -> Mat {
    [1., 0., x, 0., 1., y, 0., 0., 1.]
}
pub(super) fn mul(a: Mat, b: Mat) -> Mat {
    array::from_fn(|i| {
        let r = i / 3 * 3;
        let c = i % 3;
        a[r] * b[c] + a[r + 1] * b[c + 3] + a[r + 2] * b[c + 6]
    })
}
pub(super) fn normalize(a: Mat) -> Mat {
    if a[8].abs() > 1e-12 {
        a.map(|v| v / a[8])
    } else {
        a
    }
}
pub(super) fn inverse([a, b, c, d, e, f, g, h, i]: Mat) -> Option<Mat> {
    let aa = e * i - f * h;
    let bb = -(d * i - f * g);
    let cc = d * h - e * g;
    let det = a * aa + b * bb + c * cc;
    if det == 0. || !det.is_finite() {
        return None;
    }
    Some(normalize(
        [
            aa,
            -(b * i - c * h),
            b * f - c * e,
            bb,
            a * i - c * g,
            -(a * f - c * d),
            cc,
            -(a * h - b * g),
            a * e - b * d,
        ]
        .map(|v| v / det),
    ))
}
#[inline]
pub(super) fn project(a: &Mat, Point(x, y): Point) -> Point {
    let w = a[6] * x + a[7] * y + a[8];
    Point(
        (a[0] * x + a[1] * y + a[2]) / w,
        (a[3] * x + a[4] * y + a[5]) / w,
    )
}
pub(super) fn corners([w, h]: Size) -> [Point; 4] {
    let (x, y) = (w as f64 - 0.5, h as f64 - 0.5);
    [
        Point(-0.5, -0.5),
        Point(x, -0.5),
        Point(x, y),
        Point(-0.5, y),
    ]
}
pub(super) fn apart(a: &Mat, b: &Mat, pts: [Point; 4]) -> f64 {
    pts.into_iter()
        .map(|p| (project(a, p) - project(b, p)).len())
        .fold(0., f64::max)
}
pub(super) struct Random(pub u32);
impl Random {
    pub fn draw(&mut self, n: usize) -> usize {
        self.0 = self.0.wrapping_add(0x6d2b79f5);
        let mut t = (self.0 ^ (self.0 >> 15)).wrapping_mul(1 | self.0);
        t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t)) ^ t;
        ((u64::from(t ^ (t >> 14)) * n as u64) >> 32) as usize
    }
}

pub(super) type System = [[f64; 8]; 8];
pub(super) type Vector = [f64; 8];

/// Pivoted elimination for the small normal equations used by both passes.
pub(super) fn solve(mut m: System, mut rhs: Vector, n: usize) -> Option<Vector> {
    for c in 0..n {
        let mut p = c;
        for r in c + 1..n {
            if m[r][c].abs() > m[p][c].abs() {
                p = r;
            }
        }
        if m[p][c].abs() <= 1e-14 {
            return None;
        }
        if p != c {
            m.swap(c, p);
            rhs.swap(c, p);
        }
        let pivot = m[c];
        let inv = 1. / pivot[c];
        for r in c + 1..n {
            let f = m[r][c] * inv;
            if f == 0. {
                continue;
            }
            for (cell, &base) in m[r][c..n].iter_mut().zip(&pivot[c..n]) {
                *cell -= f * base;
            }
            rhs[r] -= f * rhs[c];
        }
    }
    for c in (0..n).rev() {
        let mut s = rhs[c];
        for (&coef, &val) in m[c][c + 1..n].iter().zip(&rhs[c + 1..n]) {
            s -= coef * val;
        }
        rhs[c] = s / m[c][c];
    }
    rhs.iter().all(|v| v.is_finite()).then_some(rhs)
}
