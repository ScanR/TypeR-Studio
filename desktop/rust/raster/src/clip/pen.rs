use super::read::{fraction, word};
use super::*;
use std::rc::Rc;
#[derive(Default)]
pub(super) struct Style {
    pub(super) soft: bool,
    min: Option<f64>,
    least: Option<f64>,
    points: Option<Rc<Vec<Point>>>,
}

fn midpoint(a: Point, b: Point) -> Point {
    [(a[0] + b[0]) / 2., (a[1] + b[1]) / 2.]
}
fn quadratic(a: f64, b: f64, c: f64, t: f64) -> f64 {
    (1. - t) * (1. - t) * a + 2. * (1. - t) * t * b + t * t * c
}
impl Style {
    pub(super) fn parse(
        soft: bool,
        blob: &[u8],
        graphs: &BTreeMap<u32, Rc<Vec<Point>>>,
    ) -> Option<Self> {
        let flags = word(blob, 0).unwrap_or_default();
        let mut at = 4;
        let mut item = Self {
            soft,
            ..Self::default()
        };
        if flags & 0x10 != 0 && blob.len() >= at + 8 {
            item.min = Some(fraction(blob, at)?.clamp(0., 1.));
            item.points = graphs.get(&word(blob, at + 4)?).cloned();
            at += 8;
        }
        if flags & 0x40 != 0 {
            at += 4;
        }
        if flags & 0x80 != 0 {
            at += 4;
        }
        if flags & 0x100 != 0 && blob.len() >= at + 4 {
            item.least = Some(fraction(blob, at)?.clamp(0., 1.));
        }
        Some(item)
    }
    fn curve(&self, x: f64) -> f64 {
        let Some(points) = self.points.as_deref() else {
            return x;
        };
        let n = points.len();
        if n < 2 {
            return x;
        }
        if n == 2 {
            let [a, b] = [points[0], points[1]];
            let span = b[0] - a[0];
            return a[1] + ((b[1] - a[1]) * (x - a[0])) / if span == 0. { 1. } else { span };
        }
        for i in 1..n - 1 {
            let mid = points[i];
            let end = if i == n - 2 {
                points[i + 1]
            } else {
                midpoint(mid, points[i + 1])
            };
            if x > end[0] && i < n - 2 {
                continue;
            }
            let start = if i == 1 {
                points[0]
            } else {
                midpoint(points[i - 1], mid)
            };
            let (mut lo, mut hi) = (0., 1.);
            for _ in 0..20 {
                let t = (lo + hi) / 2.;
                if quadratic(start[0], mid[0], end[0], t) < x {
                    lo = t;
                } else {
                    hi = t;
                }
            }
            return quadratic(start[1], mid[1], end[1], (lo + hi) / 2.);
        }
        x
    }
    pub(super) fn width(&self, p: &Vertex, budget: &mut Budget) -> Option<f64> {
        if let Some(graph) = &self.points {
            budget.take(graph.len())?;
        }
        let pressure = self.min.map_or(1., |v| {
            v + (1. - v) * self.curve(p.pressure.clamp(0., 1.)).clamp(0., 1.)
        });
        let taper = self
            .least
            .map_or(1., |v| v + (1. - v) * p.taper.clamp(0., 1.));
        Some(pressure * taper)
    }
}
