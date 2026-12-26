use super::{DEG, Line, PI, Scene, apart};

type Vector = [f64; 3];
#[derive(Clone, Copy)]
struct Sample {
    x: f64,
    y: f64,
    dx: f64,
    dy: f64,
    weight: f64,
    precision: f64,
    row: bool,
}
impl Sample {
    fn error(self, v: Vector) -> f64 {
        let u = v[0] - self.x * v[2];
        let w = v[1] - self.y * v[2];
        let cross = self.dx * w - self.dy * u;
        let norm = u * u + w * w;
        cross * cross / if norm == 0. { 1e-12 } else { norm }
    }
}
fn heading(p: Vector) -> f64 {
    (p[1] / if p[0] == 0. { 1e-12 } else { p[0] }).atan()
}
fn unit([x, y, z]: Vector) -> Vector {
    let n = (x * x + y * y + z * z).sqrt();
    if n == 0. {
        return [x, y, z];
    }
    [x / n, y / n, z / n]
}
fn smallest([a, b, c, d, e, f]: [f64; 6]) -> Option<Vector> {
    let trace = a + d + f;
    if trace <= 0. {
        return None;
    }
    let eps = trace * 1e-10;
    let (a, d, f) = (a + eps, d + eps, f + eps);
    let det = a * (d * f - e * e) - b * (b * f - e * c) + c * (b * e - d * c);
    if det == 0. {
        return None;
    }
    let inverse = [
        (d * f - e * e) / det,
        (c * e - b * f) / det,
        (b * e - c * d) / det,
        (a * f - c * c) / det,
        (b * c - a * e) / det,
        (a * d - b * b) / det,
    ];
    let mut v = [1.; 3];
    for _ in 0..60 {
        let [x, y, z] = v;
        v = unit([
            inverse[0] * x + inverse[1] * y + inverse[2] * z,
            inverse[1] * x + inverse[3] * y + inverse[4] * z,
            inverse[2] * x + inverse[4] * y + inverse[5] * z,
        ]);
    }
    Some(v)
}
fn squared(angle: f64) -> f64 {
    (angle * DEG).sin().powi(2)
}

/// Weighted inverse iteration. Evidence for convergence must overcome
/// a weak prior that parallel text lines stay parallel.
fn refine(samples: &[Sample], mut v: Vector) -> Vector {
    for limit in [2.5, 1.5, 1.] {
        let tight = squared(limit);
        for _ in 0..12 {
            let mut used = 0;
            let mut m = [0.; 6];
            for &e in samples {
                let s2 = e.error(v);
                if s2 >= tight {
                    continue;
                }
                let t = 1. - s2 / tight;
                let k = e.precision * t * t;
                let a = -e.dy;
                let b = e.dx;
                let c = e.x * e.dy - e.y * e.dx;
                m[0] += k * a * a;
                m[1] += k * a * b;
                m[2] += k * a * c;
                m[3] += k * b * b;
                m[4] += k * b * c;
                m[5] += k * c * c;
                used += 1;
            }
            if used < 2 {
                break;
            }
            m[5] += 1. / (0.3 * 0.3);
            let Some(next) = smallest(m) else {
                break;
            };
            let same = (next[0] * v[0] + next[1] * v[1] + next[2] * v[2]).abs()
                / (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
            v = next;
            if same > 1. - 1e-11 {
                break;
            }
        }
    }
    v
}

fn best(samples: &[Sample], allowed: impl Fn(f64) -> bool) -> Option<Vector> {
    if samples.is_empty() {
        return None;
    }
    let mut top = None;
    let mut high = 0.;
    let tight = squared(2.5);
    for angle in 0..180 {
        let (y, x) = (angle as f64 * DEG).sin_cos();
        if !allowed(heading([x, y, 0.])) {
            continue;
        }
        for q in -24..=24 {
            let v = [x, y, q as f64 / 20.];
            let mut score = 0.;
            for &s in samples {
                let error = s.error(v);
                if error < tight {
                    let t = 1. - error / tight;
                    score += s.weight * t * t;
                }
            }
            score *= 1. - 0.1 * v[2].abs();
            if score > high {
                high = score;
                top = Some(v);
            }
        }
    }
    let seed = top?;
    let result = refine(samples, seed);
    Some(if allowed(heading(result)) {
        result
    } else {
        seed
    })
}
fn support(samples: &[Sample], v: Vector, limit: f64) -> f64 {
    let tight = squared(limit);
    samples
        .iter()
        .filter(|s| s.error(v) < tight)
        .map(|s| s.weight)
        .sum()
}

impl Scene {
    pub(super) fn solve(&self, rows: &[Line], lean: f64) -> Option<[f64; 8]> {
        let cx = self.w as f64 * 0.5;
        let cy = self.h as f64 * 0.5;
        let radius = cx.hypot(cy);
        let sample = |s: &Line| Sample {
            x: (s.x - cx) / radius,
            y: (s.y - cy) / radius,
            dx: s.dx,
            dy: s.dy,
            weight: s.length,
            row: s.clear > 0.,
            precision: if s.clear > 0. {
                s.clear / (0.025 * 0.025)
            } else {
                1. / (1.2 / s.length).max(0.004).powi(2)
            },
        };
        let least = self.least;
        let along: Vec<_> = self
            .drawn
            .iter()
            .chain(rows)
            .filter(|l| apart(l.dy.atan2(l.dx), lean) < 60. * DEG)
            .map(sample)
            .collect();
        let tilted = |a| apart(a, lean) < 50. * DEG;
        let mut across = best(&along, tilted).filter(|&v| support(&along, v, 2.) >= 1.2 * least);
        if let Some(v) = across {
            let writing: Vec<_> = along.iter().copied().filter(|s| s.row).collect();
            let written: f64 = writing.iter().map(|s| s.weight).sum();
            if written > 0.
                && support(&writing, v, 3.) < 0.5 * written
                && let Some(by_rows) = best(&writing, tilted)
                && support(&writing, by_rows, 3.) > (0.5 * written).max(2. * least)
            {
                let wide = squared(5.);
                let close: Vec<_> = along
                    .iter()
                    .copied()
                    .filter(|s| s.error(by_rows) < wide)
                    .collect();
                across = Some(refine(&close, by_rows));
            }
        }
        let upright = lean + PI * 0.5;
        let axis = across.map_or(lean, heading);
        let stands = |a| apart(a, upright) < 50. * DEG && apart(a, axis) > 20. * DEG;
        let mut posts: Vec<_> = self
            .drawn
            .iter()
            .filter(|l| stands(l.dy.atan2(l.dx)))
            .map(sample)
            .collect();
        let count = posts.len();
        let stems: Vec<_> = self.strokes.iter().filter(|e| stands(e.angle)).collect();
        let weight = 2. * least / stems.len().max(300) as f64;
        let mut total = 0.;
        for edge in stems {
            let (dy, dx) = edge.angle.sin_cos();
            posts.push(Sample {
                x: (edge.x - cx) / radius,
                y: (edge.y - cy) / radius,
                dx,
                dy,
                weight,
                precision: 1. / (0.18 * 0.18),
                row: false,
            });
            total += weight;
        }
        let down = best(&posts, |a| {
            apart(a, upright) < 45. * DEG && apart(a, axis) > 25. * DEG
        })
        .filter(|&v| {
            support(&posts[..count], v, 2.) >= least
                || (posts.len() - count >= 150 && support(&posts[count..], v, 2.) >= 0.2 * total)
        });
        if across.is_none() && down.is_none() {
            return None;
        }
        let point = |found: Option<Vector>, theta: f64| {
            let v = found.unwrap_or_else(|| [theta.cos(), theta.sin(), 0.]);
            unit([
                (v[0] * radius + cx * v[2]) * self.scale,
                (v[1] * radius + cy * v[2]) * self.scale,
                v[2],
            ])
        };
        let a = point(across, lean);
        let b = point(down, upright);
        Some([
            a[0],
            a[1],
            a[2],
            b[0],
            b[1],
            b[2],
            across.is_some() as u8 as f64,
            down.is_some() as u8 as f64,
        ])
    }
}
