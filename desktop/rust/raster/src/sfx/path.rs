//! Paths are in the word's local frame. Both guide handles and actual
//! letters are sampled from the same curve.
use super::{atan, atan2, cos, hypot, sin};
use std::f64::consts::{PI, TAU};
pub type Point = [f64; 2];
pub const ARC: usize = 1;
pub const WAVE: usize = 2;
pub const STAIRS: usize = 3;
pub const VERTICAL: usize = 4;
pub const CIRCLE: usize = 5;
pub const FREE: usize = 6;

#[derive(Default)]
pub struct Line {
    points: Vec<Point>,
    lengths: Vec<f64>,
    pub length: f64,
}
impl Line {
    pub fn from_points(values: &[f64]) -> Self {
        let mut line = Self::default();
        for p in values.as_chunks::<2>().0 {
            if let Some(q) = line.points.last() {
                line.length += hypot(p[0] - q[0], p[1] - q[1]);
            }
            line.points.push([p[0], p[1]]);
            line.lengths.push(line.length);
        }
        line
    }
    fn sample(&self, pos: f64, length: f64) -> [f64; 3] {
        let t = if self.length > 0. {
            self.length / length
        } else {
            1.
        };
        let at = (pos * t).clamp(0., self.length);
        // Keep a vertex on the preceding segment, also on paths that
        // cross the same point more than once.
        let end = self.points.len() - 1;
        let i = self.lengths.partition_point(|&d| d < at).clamp(1, end);
        let span = self.lengths[i] - self.lengths[i - 1];
        let u = (at - self.lengths[i - 1]) / if span != 0. { span } else { 1. };
        let [x, y] = self.points[i - 1];
        let [dx, dy] = self.points[i];
        let a = self.points[i.saturating_sub(2)];
        let b = self.points[(i + 1).min(end)];
        [
            x + (dx - x) * u,
            y + (dy - y) * u,
            atan2(b[1] - a[1], b[0] - a[0]),
        ]
    }
}
enum Track<'a> {
    Horizontal,
    Vertical,
    Free(&'a Line),
    Arc { radius: f64, lift: f64 },
    Wave { amp: f64, k: f64 },
    Circle(f64),
}
pub struct Path<'a> {
    track: Track<'a>,
    pub total: f64,
    length: f64,
}
impl<'a> Path<'a> {
    pub fn new(params: &[f64], line: &'a Line, total: f64, unit: f64) -> Self {
        let length = total.max(1.);
        let track = match params[0] as usize {
            ARC => {
                let phi = params[1].clamp(-100., 100.) / 100. * PI * 1.2;
                if phi.abs() > 1e-3 {
                    let radius = length / phi;
                    Track::Arc {
                        radius,
                        lift: radius * (1. - cos(phi / 2.)) / 2.,
                    }
                } else {
                    Track::Horizontal
                }
            }
            WAVE => Track::Wave {
                amp: params[2].clamp(0., 200.) / 100. * unit,
                k: TAU * params[3].clamp(0.25, 8.) / length,
            },
            VERTICAL => Track::Vertical,
            CIRCLE => Track::Circle(length / TAU),
            FREE if line.points.len() > 1 => Track::Free(line),
            _ => Track::Horizontal,
        };
        Path {
            track,
            total,
            length,
        }
    }
    pub fn sample(&self, s: f64) -> [f64; 3] {
        let x = s - self.length / 2.;
        match self.track {
            Track::Horizontal => [x, 0., 0.],
            Track::Vertical => [0., x, 0.],
            Track::Arc { radius, lift } => {
                let a = x / radius;
                [radius * sin(a), radius * (1. - cos(a)) - lift, a]
            }
            Track::Wave { amp, k } => [x, -amp * sin(k * s), atan(-amp * k * cos(k * s))],
            Track::Circle(radius) => {
                let a = TAU * x / self.length;
                [radius * sin(a), -radius * cos(a), a]
            }
            Track::Free(line) => line.sample(s, self.length),
        }
    }
}

pub fn axis(points: &[Point]) -> [f64; 5] {
    let mut c = [0.; 2];
    for &[x, y] in points {
        c[0] += x;
        c[1] += y;
    }
    c[0] /= points.len() as f64;
    c[1] /= points.len() as f64;
    let (mut xx, mut xy, mut yy) = (0., 0., 0.);
    for &[x, y] in points {
        let x = x - c[0];
        let y = y - c[1];
        xx += x * x;
        xy += x * y;
        yy += y * y;
    }
    let angle = atan2(2. * xy, xx - yy) / 2.;
    let (a, b) = (cos(angle), sin(angle));
    let (mut left, mut right, mut top, mut bottom) = (
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
    );
    for &[x, y] in points {
        let u = (x - c[0]) * a + (y - c[1]) * b;
        let v = -(x - c[0]) * b + (y - c[1]) * a;
        left = left.min(u);
        right = right.max(u);
        top = top.min(v);
        bottom = bottom.max(v);
    }
    [
        angle,
        right - left,
        bottom - top,
        c[0] + a * (left + right) / 2. - b * (top + bottom) / 2.,
        c[1] + b * (left + right) / 2. + a * (top + bottom) / 2.,
    ]
}

pub fn simplify(points: &mut [Point], tolerance: f64) -> usize {
    if points.len() < 3 {
        return points.len();
    }
    let mut n = 1;
    for i in 1..points.len() - 1 {
        let a = points[n - 1];
        let b = points[i];
        if hypot(b[0] - a[0], b[1] - a[1]) >= tolerance * 3. {
            points[n] = b;
            n += 1;
        }
    }
    points[n] = points[points.len() - 1];
    let mut last = points[0];
    for i in 1..n {
        let p = points[i];
        points[i] = std::array::from_fn(|j| (last[j] + p[j] * 2. + points[i + 1][j]) / 4.);
        last = p;
    }
    n + 1
}
