//! Decompose broad geometry and the repeating lobes of a shout.
use super::{Point, cos, hypot, ink::median, path::angles, sin, wrap};

pub struct Pattern {
    pub base: Vec<Point>,
    pub angles: Vec<f64>,
    pub valleys: Vec<u32>,
    pub amplitude: f64,
    pub hollow: usize,
    pub strong: bool,
}
impl Pattern {
    pub fn new(pts: &[Point], turn: &[f64], size: f64) -> Self {
        let n = pts.len();
        let width = (n as f64 / 9.).round().max(9.) as usize | 1;
        let half = width / 2;
        let mut base = pts.to_vec();
        let mut next = vec![[0.; 2]; n];
        for _ in 0..3 {
            let mut sum = [0.; 2];
            for i in 0..width {
                let p = base[(n + i - half) % n];
                sum[0] += p[0];
                sum[1] += p[1];
            }
            for (i, v) in next.iter_mut().enumerate() {
                let a = base[(i + n - half) % n];
                let b = base[(i + half + 1) % n];
                for c in 0..2 {
                    v[c] = sum[c] / width as f64;
                    sum[c] += b[c] - a[c];
                }
            }
            std::mem::swap(&mut base, &mut next);
        }
        let angles = angles(&base, 3);
        let detail: Vec<f64> = (0..n)
            .map(|i| {
                (pts[i][0] - base[i][0]) * sin(angles[i])
                    - (pts[i][1] - base[i][1]) * cos(angles[i])
            })
            .collect();
        let soft: Vec<f64> = (0..n)
            .map(|i| (0..5).map(|j| detail[(i + n + j - 2) % n]).sum::<f64>() / 5.)
            .collect();
        let gap = (n as f64 / 70.).round().max(6.) as usize;
        let candidates: Vec<usize> = (0..n)
            .filter(|&i| {
                (1..=gap).all(|k| soft[(i + k) % n] >= soft[i] && soft[(i + n - k) % n] > soft[i])
            })
            .collect();
        let mut rises = Vec::with_capacity(candidates.len());
        for (i, &a) in candidates.iter().enumerate() {
            let b = candidates[(i + 1) % candidates.len()];
            let mut top = f64::NEG_INFINITY;
            let mut at = a;
            while at != b {
                top = top.max(soft[at]);
                at = (at + 1) % n;
            }
            rises.push(top - soft[a].max(soft[b]));
        }
        let mut valleys = vec![];
        let mut hollow = 0;
        for (i, &v) in candidates.iter().enumerate() {
            if rises[i] >= 2. || rises[(i + candidates.len() - 1) % candidates.len()] >= 2. {
                valleys.push(v as u32);
                if wrap(turn[(v + 4) % n] - turn[(v + n - 4) % n]) < -0.25 {
                    hollow += 1;
                }
            }
        }
        let amplitude = median(&mut rises);
        let strong = valleys.len() >= 9
            && hollow as f64 >= valleys.len() as f64 * 0.6
            && amplitude >= (size * 0.025).max(3.);
        Self {
            base,
            angles,
            valleys,
            amplitude,
            hollow,
            strong,
        }
    }
}
pub fn corners(pts: &[Point], weight: &[f32], stroke: f64) -> ([f64; 4], f64) {
    let (mut l, mut t, mut r, mut b) = (
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    );
    for (&[x, y], &a) in pts.iter().zip(weight) {
        if a < 0.5 {
            l = l.min(x);
            t = t.min(y);
            r = r.max(x);
            b = b.max(y);
        }
    }
    let mut max_radius = 0f64;
    for [x, y] in [[l, t], [r, t], [r, b], [l, b]] {
        let mut near = f64::INFINITY;
        for (p, &a) in pts.iter().zip(weight) {
            if a == 0. {
                near = near.min(hypot(p[0] - x, p[1] - y));
            }
        }
        max_radius = max_radius.max(near / 0.4142);
    }
    let half = (r - l).min(b - t) / 2.;
    let reach = max_radius * 1.15 + stroke;
    (
        [l, t, r, b],
        if reach < 6. {
            6.
        } else {
            reach.min(half * 0.9)
        },
    )
}
