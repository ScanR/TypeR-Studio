//! Measure a copyable, phase-locked dot profile in document coordinates.
use super::{
    field,
    grid::{self, Point},
};
use std::f64::consts::TAU;

pub struct DotProfile {
    pub u: [f64; 3],
    pub v: [f64; 3],
    pub pitch: f64,
    pub profile: Vec<f64>,
}

struct Wave {
    p: Point,
    strength: f64,
    phase: f64,
}

pub fn copy_tone(w: usize, h: usize, left: f64, top: f64, data: &[u8]) -> Option<DotProfile> {
    let n = w.checked_mul(h)?;
    if n == 0 || n > super::LIMIT || n * 4 != data.len() || !left.is_finite() || !top.is_finite() {
        return None;
    }
    let mut gray = vec![0f32; n];
    let mut used = vec![0u8; n];
    let mut list = Vec::new();
    for (i, p) in data.as_chunks::<4>().0.iter().enumerate() {
        if p[3] < 128 {
            continue;
        }
        gray[i] = (255.
            - (f64::from(p[0]) * 0.299 + f64::from(p[1]) * 0.587 + f64::from(p[2]) * 0.114))
            as f32;
        used[i] = 1;
        list.push(i);
    }
    if list.len() < 400 {
        return None;
    }
    let mut samples = list.clone();
    let mut seed = 41u32;
    for i in (1..samples.len()).rev() {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        samples.swap(i, seed as usize % (i + 1));
    }
    let (a, b) = grid::detect(&gray, &used, w, h, &samples, true)?;
    let cross = a.cross(b);
    let pitch = cross.abs().sqrt();
    if pitch < 2.5
        || (list.len() as f64) < 14. * pitch * pitch
        || a.dot(b).abs() > 0.16 * pitch * pitch
        || a.len().max(b.len()) > 1.1 * pitch
    {
        return None;
    }
    let (local, _) = field::mean(&gray, &used, w, h, (pitch / 2.).round() as usize, 0.001, 3);
    let mut high = vec![0f32; n];
    let mut power = 0.;
    let taper = |x: usize, d: usize| 1. - (TAU * (x as f64 / d as f64)).cos();
    for &i in &list {
        let d = f64::from(gray[i]) - f64::from(local[i]);
        high[i] = (d * taper(i % w, w) * taper(i / w, h)) as f32;
        power += d * d;
    }
    if power == 0. {
        return None;
    }
    let wave = |p: Point| {
        let phases: Vec<_> = (0..w).map(|x| (TAU * x as f64 * p.0).sin_cos()).collect();
        let mut r = 0.;
        let mut s = 0.;
        for (y, line) in high.chunks_exact(w).enumerate() {
            let mut c = 0.;
            let mut d = 0.;
            for (&value, &(si, co)) in line.iter().zip(&phases) {
                c += f64::from(value) * co;
                d += f64::from(value) * si;
            }
            let (v, u) = (TAU * y as f64 * p.1).sin_cos();
            r += c * u - d * v;
            s += d * u + c * v;
        }
        Wave {
            p,
            strength: (r * r + s * s) / (power * list.len() as f64),
            phase: s.atan2(r) / TAU,
        }
    };
    let lock = |p: Point| {
        let mut best = wave(p);
        let mut step = 0.5;
        while step > 0.0001 {
            let Point(x, y) = best.p;
            for sign in [-1., 1.] {
                let next = wave(Point(x + sign * step / w as f64, y));
                if next.strength > best.strength {
                    best = next;
                }
            }
            for sign in [-1., 1.] {
                let next = wave(Point(best.p.0, y + sign * step / h as f64));
                if next.strength > best.strength {
                    best = next;
                }
            }
            step /= 2.;
        }
        let Point(x, y) = best.p;
        (best.strength >= 0.033).then_some([x, y, -best.phase - x * left - y * top])
    };
    let (u, v) = rayon::join(
        || lock(Point(b.1, -b.0).div(cross)),
        || lock(Point(-a.1, a.0).div(cross)),
    );
    let (u, v) = (u?, v?);
    let mut bins: [Vec<f32>; 72] = std::array::from_fn(|_| vec![]);
    let mut radii = vec![0f32; n];
    for &i in &list {
        let x = left + (i % w) as f64;
        let y = top + (i / w) as f64;
        let delta = |axis: [f64; 3]| {
            let q = axis[0] * x + axis[1] * y + axis[2];
            q - (q + 0.5).floor()
        };
        let r = delta(u).hypot(delta(v));
        radii[i] = r as f32;
        bins.get_mut((r * 100.).round() as usize)?.push(gray[i]);
    }
    let mut profile = vec![];
    for (k, bin) in bins.iter_mut().enumerate() {
        if bin.is_empty() {
            continue;
        }
        let m = bin.len() / 2;
        let value = f64::from(*bin.select_nth_unstable_by(m, f32::total_cmp).1) / 255.;
        let start = profile.last().copied().unwrap_or(value);
        let count = k + 1 - profile.len();
        for j in 1..=count {
            profile.push(start + (value - start) * j as f64 / count as f64);
        }
    }
    profile.resize(72, *profile.last()?);
    if profile[0] - profile[71] < 0.15 {
        return None;
    }
    let mut low = profile[0];
    for &p in &profile {
        if p > low + 0.32 {
            return None;
        }
        low = low.min(p);
    }
    let mut error = 0.;
    for i in list {
        let p = profile[(f64::from(radii[i]) * 100.).round() as usize];
        error += (f64::from(gray[i]) - 255. * p).abs().min(100.).powi(2);
    }
    if error > power * 0.55 {
        return None;
    }
    let pitch = 1. / (u[0] * v[1] - u[1] * v[0]).abs().sqrt();
    Some(DotProfile {
        u,
        v,
        pitch,
        profile,
    })
}
