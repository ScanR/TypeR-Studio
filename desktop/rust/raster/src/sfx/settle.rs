//! Recover whole-word transformations and individual overrides from text
//! layers that came back from Photoshop. Distances are in document pixels.
use super::{MAX_LETTERS, Point, VALUES, atan2, cos, deg, hypot, rad, sin};

const HEADER: usize = 6;
const STRIDE: usize = 13;

fn wrap(angle: f64) -> f64 {
    atan2(sin(angle), cos(angle))
}

#[derive(Clone, Copy)]
struct Pose {
    center: Point,
    angle: f64,
    skew: f64,
    size: f64,
    stretch: f64,
}
impl Pose {
    fn read(data: &[f64]) -> Self {
        Self {
            center: [data[0], data[1]],
            angle: data[2],
            skew: data[3],
            size: data[4],
            stretch: data[5],
        }
    }
}
struct Pair {
    expected: Pose,
    actual: Pose,
    refont: bool,
    changed: bool,
}
impl Pair {
    fn read(data: &[f64]) -> Self {
        let e = Pose::read(data);
        let a = Pose::read(&data[6..]);
        let refont = data[12] != 0.;
        let changed = refont
            || hypot(a.center[0] - e.center[0], a.center[1] - e.center[1]) > 0.8
            || deg(wrap(rad(a.angle - e.angle))).abs() > 0.2
            || (a.skew - e.skew).abs() > 0.3
            || (a.size / e.size - 1.).abs() > 0.006
            || (a.stretch / e.stretch - 1.).abs() > 0.006;
        Self {
            expected: e,
            actual: a,
            refont,
            changed,
        }
    }
}
struct Transform {
    before: Point,
    after: Point,
    angle: f64,
    c: f64,
    s: f64,
    scale: f64,
}
impl Transform {
    fn fit(row: &[Pair]) -> Option<Self> {
        if row.is_empty() || row.iter().any(|pair| !pair.changed || pair.refont) {
            return None;
        }
        let n = row.len() as f64;
        let mut ec = [0.; 2];
        let mut ac = [0.; 2];
        for pair in row {
            for i in 0..2 {
                ec[i] += pair.expected.center[i] / n;
                ac[i] += pair.actual.center[i] / n;
            }
        }
        let (mut dot, mut cross, mut ee, mut aa) = (0., 0., 0., 0.);
        for pair in row {
            let ex = pair.expected.center[0] - ec[0];
            let ey = pair.expected.center[1] - ec[1];
            let ax = pair.actual.center[0] - ac[0];
            let ay = pair.actual.center[1] - ac[1];
            dot += ex * ax + ey * ay;
            cross += ex * ay - ey * ax;
            ee += ex * ex + ey * ey;
            aa += ax * ax + ay * ay;
        }
        let (angle, scale) = if n > 1. && ee > 1. {
            (atan2(cross, dot), (aa / ee).sqrt())
        } else {
            (
                rad(row[0].actual.angle - row[0].expected.angle),
                row[0].actual.size / row[0].expected.size,
            )
        };
        let transform = Self {
            before: ec,
            after: ac,
            angle,
            c: cos(angle),
            s: sin(angle),
            scale,
        };
        let fits = row.iter().all(|pair| {
            let (e, a) = (pair.expected, pair.actual);
            let [x, y] = transform.apply(e.center);
            hypot(x - a.center[0], y - a.center[1]) < 1.5
                && deg(wrap(rad(a.angle - e.angle) - angle)).abs() < 0.5
                && (a.size / e.size / scale - 1.).abs() < 0.015
                && (a.stretch / e.stretch - 1.).abs() < 0.01
        });
        fits.then_some(transform)
    }
    fn apply(&self, point: Point) -> Point {
        let x = point[0] - self.before[0];
        let y = point[1] - self.before[1];
        [
            self.after[0] + self.scale * (self.c * x - self.s * y),
            self.after[1] + self.scale * (self.s * x + self.c * y),
        ]
    }
}

// 1 for untouched lettering, 2 for a common similarity and 3 for
// per-letter changes. 0 asks the editor to fall back for uncommon input.
#[unsafe(no_mangle)]
pub extern "C" fn sfx_settle(n: usize) -> u32 {
    if n == 0 || n > MAX_LETTERS {
        return 0;
    }
    VALUES.with_borrow_mut(|values| {
        if values.len() != HEADER + STRIDE * n
            || values[3] == 0.
            || !values.iter().all(|v| v.is_finite())
        {
            return 0;
        }
        let (head, body) = values.split_at_mut(HEADER);
        let row: Vec<_> = body
            .as_chunks::<STRIDE>()
            .0
            .iter()
            .map(|d| Pair::read(d))
            .collect();
        if row.iter().all(|p| !p.changed) {
            return 1;
        }
        if let Some(t) = Transform::fit(&row) {
            let origin = t.apply([head[0], head[1]]);
            let source = t.apply([head[4], head[5]]);
            head[..2].copy_from_slice(&origin);
            head[2] += deg(t.angle);
            head[3] *= t.scale;
            head[4..].copy_from_slice(&source);
            return if head.iter().all(|v| v.is_finite()) {
                2
            } else {
                0
            };
        }
        let (c, s) = (cos(rad(head[2])), sin(rad(head[2])));
        let local = |[x, y]: Point| {
            let dx = (x - head[0]) / head[3];
            let dy = (y - head[1]) / head[3];
            [c * dx + s * dy, -s * dx + c * dy]
        };
        for (pair, dest) in row.iter().zip(body.as_chunks_mut::<STRIDE>().0) {
            let (e, a) = (pair.expected, pair.actual);
            dest[0] = f64::from(pair.changed);
            if pair.changed {
                dest[1..3].copy_from_slice(&local(a.center));
                dest[3..5].copy_from_slice(&local(e.center));
                dest[5] = deg(wrap(rad(a.angle - e.angle)));
                dest[6] = a.size / e.size;
                dest[7] = a.stretch / e.stretch;
                if !dest[..8].iter().all(|v| v.is_finite()) {
                    return 0;
                }
            }
        }
        3
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn pair(x: f64, y: f64, offset: f64) -> Pair {
        Pair::read(&[
            x,
            y,
            15.,
            0.,
            64.,
            1.,
            -y * 2. + 34. + offset,
            x * 2. - 12.,
            105.,
            0.,
            128.,
            1.,
            0.,
        ])
    }
    #[test]
    fn rotation_preserves_the_source_and_rejects_an_individual_nudge() {
        for n in 1..=4 {
            let mut row: Vec<_> = (0..n)
                .map(|i| pair(f64::from(i), f64::from(2 * i + 1), 0.))
                .collect();
            let t = Transform::fit(&row).unwrap();
            let [x, y] = t.apply([10., 20.]);
            assert!((x + 6.).abs() < 1e-8 && (y - 8.).abs() < 1e-8);
            if n > 1 {
                row[1] = pair(1., 3., 5.);
                assert!(Transform::fit(&row).is_none());
            }
        }
    }
}
