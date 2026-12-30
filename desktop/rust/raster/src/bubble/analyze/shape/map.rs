//! Resize a bubble without stretching corners or detaching its speech tail.
use super::{Point, cos, hypot, sin};
pub struct Map {
    pub from: [f64; 4],
    pub to: [f64; 4],
    pub corner: f64,
    pub kind: u8,
    pub centre: Point,
    spin: Option<Point>,
}
fn or_one(x: f64) -> f64 {
    if x == 0. { 1. } else { x }
}
impl Map {
    pub fn new(p: &[f64]) -> Self {
        Self {
            from: [p[0], p[1], p[2], p[3]],
            to: [p[4], p[5], p[6], p[7]],
            corner: p[8],
            kind: p[10] as u8,
            centre: [(p[4] + p[6]) / 2., (p[5] + p[7]) / 2.],
            spin: (p[9] != 0.).then(|| [cos(p[9]), sin(p[9])]),
        }
    }
    fn axis(&self, k: usize, v: f64) -> f64 {
        let (a, b) = (self.from, self.to);
        let width = a[k + 2] - a[k];
        let target = b[k + 2] - b[k];
        if self.kind != 1 {
            return b[k] + (v - a[k]) * (target / or_one(width));
        }
        let (ha, hb) = (width / 2., target / 2.);
        let cb = (b[k] + b[k + 2]) / 2.;
        let t = v - (a[k] + a[k + 2]) / 2.;
        let r = self.corner.min(ha * 0.95).min(hb * 0.95);
        let (lo, hi) = (ha - r, hb - r);
        if lo <= 0.5 {
            cb + t * hb / or_one(ha)
        } else if t.abs() <= lo {
            cb + t * hi / lo
        } else {
            cb + (if t < 0. { -1. } else { 1. }) * (hi + (t.abs() - lo))
        }
    }
    pub fn spin(&self, p: Point) -> Point {
        let Some([c, s]) = self.spin else {
            return p;
        };
        let [x, y] = self.centre;
        [
            x + (p[0] - x) * c - (p[1] - y) * s,
            y + (p[0] - x) * s + (p[1] - y) * c,
        ]
    }
    pub fn turn(&self, p: Point) -> Point {
        if let Some([c, s]) = self.spin {
            [p[0] * c - p[1] * s, p[0] * s + p[1] * c]
        } else {
            p
        }
    }
    pub fn point(&self, p: Point) -> Point {
        self.spin([self.axis(0, p[0]), self.axis(1, p[1])])
    }
    fn adjusted_tip(&self, anchor: Point, tip: Point, p: &[f64]) -> Point {
        if p[11] != 0. {
            return [p[12], p[13]];
        }
        let a = [self.axis(0, anchor[0]), self.axis(1, anchor[1])];
        if self.spin.is_none() {
            let l = or_one(hypot(tip[0] - anchor[0], tip[1] - anchor[1]));
            let dx = tip[0] - a[0];
            let dy = tip[1] - a[1];
            let after = hypot(dx, dy);
            let same =
                (dx * (tip[0] - anchor[0]) + dy * (tip[1] - anchor[1])) / (l * or_one(after));
            if after >= l * 0.6 && same > 0.5 {
                return tip;
            }
        }
        self.spin([a[0] + tip[0] - anchor[0], a[1] + tip[1] - anchor[1]])
    }
}

pub struct Tail {
    pub start: usize,
    pub length: usize,
    pub destination: Point,
    mapping: Warp,
}
enum Warp {
    Triangle {
        a: Point,
        b: Point,
        d: f64,
        tip: Point,
        to_a: Point,
        to_b: Point,
        bend: f64,
        normal: Point,
    },
    Vector {
        start: Point,
        to: Point,
        u: Point,
        v: Point,
        stretch: f64,
    },
}
impl Tail {
    pub fn new(map: &Map, p: &[f64]) -> Self {
        let start = p[15] as usize;
        let length = p[16] as usize;
        let anchor = [p[17], p[18]];
        let tip = [p[19], p[20]];
        let a = [p[21], p[22]];
        let b = [p[23], p[24]];
        let d = (b[1] - tip[1]) * (a[0] - tip[0]) + (tip[0] - b[0]) * (a[1] - tip[1]);
        let destination = map.adjusted_tip(anchor, tip, p);
        let mapping = if p[25] != 0. && d.abs() >= 1. {
            let to_a = map.point(a);
            let to_b = map.point(b);
            let [ux, uy] = map.turn([tip[0] - anchor[0], tip[1] - anchor[1]]);
            let vx = destination[0] - (to_a[0] + to_b[0]) / 2.;
            let vy = destination[1] - (to_a[1] + to_b[1]) / 2.;
            let bend = if p[25] == 2. {
                0.48 * (vx * uy - vy * ux) / (hypot(ux, uy) * hypot(vx, vy)).max(1.)
            } else {
                0.
            };
            Warp::Triangle {
                a,
                b,
                d,
                tip,
                to_a,
                to_b,
                bend,
                normal: [-vy, vx],
            }
        } else {
            let to = map.point(anchor);
            let l = or_one(hypot(tip[0] - anchor[0], tip[1] - anchor[1]));
            let after = or_one(hypot(destination[0] - to[0], destination[1] - to[1]));
            let u = [(tip[0] - anchor[0]) / l, (tip[1] - anchor[1]) / l];
            let v = [
                (destination[0] - to[0]) / after,
                (destination[1] - to[1]) / after,
            ];
            Warp::Vector {
                start: anchor,
                to,
                u,
                v,
                stretch: after / l,
            }
        };
        Self {
            start,
            length,
            destination,
            mapping,
        }
    }
    pub fn apply(&self, [x, y]: Point, weight: f64, body: Point) -> Point {
        match self.mapping {
            Warp::Triangle {
                a,
                b,
                d,
                tip,
                to_a,
                to_b,
                bend,
                normal,
            } => {
                let la = ((b[1] - tip[1]) * (x - tip[0]) + (tip[0] - b[0]) * (y - tip[1])) / d;
                let lb = ((tip[1] - a[1]) * (x - tip[0]) + (a[0] - tip[0]) * (y - tip[1])) / d;
                let lc = 1. - la - lb;
                let shift = bend * weight * (1. - weight);
                std::array::from_fn(|c| {
                    la * to_a[c] + lb * to_b[c] + lc * self.destination[c] + normal[c] * shift
                })
            }
            Warp::Vector {
                start,
                to,
                u,
                v,
                stretch,
            } => {
                let dx = x - start[0];
                let dy = y - start[1];
                let along = (dx * u[0] + dy * u[1]) * stretch;
                let across = -dx * u[1] + dy * u[0];
                let next = [
                    to[0] + along * v[0] - across * v[1],
                    to[1] + along * v[1] + across * v[0],
                ];
                std::array::from_fn(|c| body[c] + (next[c] - body[c]) * weight)
            }
        }
    }
}
