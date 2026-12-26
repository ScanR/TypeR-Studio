use super::{Band, Grid, Point, dot, length};

#[derive(Clone, Copy)]
struct Peak {
    delta: Point,
    distance: f64,
    score: f64,
}
struct Basis {
    pairs: [Peak; 2],
    coarse: bool,
    sample: Vec<usize>,
}
pub(super) struct Lattice {
    pub axes: [Point; 2],
    pub offsets: [[i32; 2]; 2],
}
#[derive(Default)]
struct Corr {
    sum: f64,
    x: f64,
    y: f64,
    count: usize,
}
impl Corr {
    fn add(&mut self, x: f64, y: f64) {
        self.x += x * x;
        self.y += y * y;
        self.sum += x * y;
        self.count += 1;
    }
    fn score(&self) -> f64 {
        if self.count < 80 || self.x < 1. || self.y < 1. {
            0.
        } else {
            self.sum / (self.x * self.y).sqrt()
        }
    }
}
fn half(x: i32) -> i32 {
    (x + 1).div_euclid(2)
}

fn find(
    grid: Grid,
    ring: &[usize],
    page: &[f32],
    low: &[f32],
    coarse: bool,
    values: &mut [f32],
) -> Option<Basis> {
    if ring.len() < 250 {
        return None;
    }
    let (mut sum, mut sum2) = (0., 0.);
    for &p in ring {
        let v = page[p] as f64 - low[p] as f64;
        values[p] = v as f32;
        sum += v;
        sum2 += v * v;
    }
    let mean = sum / ring.len() as f64;
    let std = (sum2 / ring.len() as f64 - mean * mean).max(0.).sqrt();
    if std < 3. {
        return None;
    }
    for &p in ring {
        values[p] = (values[p] as f64 - mean) as f32;
    }
    let sample: Vec<_> = ring
        .iter()
        .step_by((ring.len() / 4500).max(1))
        .copied()
        .collect();
    let points: Vec<_> = sample
        .iter()
        .map(|&p| ((p % grid.w) as i32, (p / grid.w) as i32, values[p] as f64))
        .collect();
    let corr = |dx: i32, dy: i32| {
        let mut score = Corr::default();
        for &(x, y, val) in &points {
            let Some(q) = grid.index(x + dx, y + dy) else {
                continue;
            };
            if values[q].is_finite() {
                score.add(val, values[q] as f64);
            }
        }
        score.score()
    };
    for (x, y) in [(1, 0), (0, 1), (1, 1), (-1, 1)] {
        if (1..=3).all(|t| corr(x * t, y * t) > 0.78) {
            return None;
        }
    }
    let max = if coarse { 13_i32 } else { 8 };
    let mut scores = [0f32; 27 * 14];
    let index = |x: i32, y: i32| (y * 27 + x + max) as usize;
    for y in 0..=max {
        for x in -max..=max {
            let d2 = x * x + y * y;
            if (y != 0 || x > 0) && d2 >= 5 && d2 <= max * max {
                scores[index(x, y)] = corr(x, y) as f32;
            }
        }
    }
    let mut peaks = Vec::new();
    for y in 0..=max {
        'scan: for x in -max..=max {
            let score = scores[index(x, y)] as f64;
            if score < 0.24 || corr(half(x), half(y)) > score - 0.15 {
                continue;
            }
            for dy in -1..=1 {
                for dx in -1..=1 {
                    let (mut sx, mut sy) = (x + dx, y + dy);
                    if sy < 0 || sy == 0 && sx < 0 {
                        sx = -sx;
                        sy = -sy;
                    }
                    if sx.abs() <= max && sy <= max && scores[index(sx, sy)] as f64 > score {
                        continue 'scan;
                    }
                }
            }
            let delta = [x as f64, y as f64];
            peaks.push(Peak {
                delta,
                distance: length(delta),
                score,
            });
        }
    }
    peaks.sort_by(|a, b| a.distance.total_cmp(&b.distance));
    for (i, &a) in peaks.iter().enumerate() {
        if a.score < 0.3 {
            continue;
        }
        for &b in &peaks[i + 1..] {
            if b.distance > a.distance * 1.33 {
                break;
            }
            let lean = dot(a.delta, b.delta).abs() / (a.distance * b.distance);
            if lean > 0.22 && (lean - 0.5).abs() > 0.12 {
                continue;
            }
            let [x, y] = [0, 1].map(|c| half((a.delta[c] - b.delta[c]) as i32));
            if (x == 0 && y == 0) || corr(x, y) <= 0.78 {
                return Some(Basis {
                    pairs: [a, b],
                    coarse,
                    sample,
                });
            }
        }
    }
    None
}

pub(super) fn detect(band: &Band, page: &[f32], low: &[f32], smooth: &[f32]) -> Option<Lattice> {
    let grid = band.grid;
    // A non-finite sentinel leaves the locations outside the current
    // search band out of the denominator without a second full mask.
    let mut samples = vec![f32::NAN; page.len()];
    let mut attempt = |ring: &[usize]| {
        let result = find(grid, ring, page, low, false, &mut samples)
            .or_else(|| find(grid, ring, page, smooth, true, &mut samples));
        for &p in ring {
            samples[p] = f32::NAN;
        }
        result
    };
    let mut found = attempt(&band.active);
    if found.is_none() && band.active.len() >= 600 {
        let mut min = [grid.w, grid.h];
        let mut max = [0, 0];
        for &p in &band.active {
            for (i, c) in [p % grid.w, p / grid.w].into_iter().enumerate() {
                min[i] = min[i].min(c);
                max[i] = max[i].max(c);
            }
        }
        let mut best = 0.;
        let mut half = Vec::new();
        for axis in 0..2 {
            for left in [true, false] {
                half.clear();
                let mid = min[axis] + max[axis];
                half.extend(band.active.iter().copied().filter(|&p| {
                    let x = 2 * if axis == 0 { p % grid.w } else { p / grid.w };
                    if left { x <= mid } else { x >= mid }
                }));
                if let Some(basis) = attempt(&half) {
                    let score = basis.pairs[0].score + basis.pairs[1].score;
                    if score > best {
                        best = score;
                        found = Some(basis);
                    }
                }
            }
        }
    }
    let Basis {
        pairs: [a, b],
        coarse,
        sample,
    } = found?;
    let (a, b) = (a.delta, b.delta);
    let offsets = [a, b].map(|v| v.map(|d| d as i32));
    let mut axes = [a, b];
    let mid1 = [0, 1].map(|i| (a[i] + b[i]) * 0.5);
    let mid2 = [0, 1].map(|i| (a[i] - b[i]) * 0.5);
    if length(mid1) >= 2. && length(mid2) >= 2. {
        // A 45-degree screen can have an additional dot at the centre.
        let mut score = Corr::default();
        let base = if coarse { smooth } else { low };
        let hp = |p: usize| (page[p] - base[p]) as f64;
        for &p in sample.iter().take(1200) {
            let [x, y] = grid.point(p);
            let (x, y) = (x + mid1[0], y + mid1[1]);
            let (x0, y0) = (x.floor(), y.floor());
            if x0 < 0. || y0 < 0. || x0 + 1. >= grid.w as f64 || y0 + 1. >= grid.h as f64 {
                continue;
            }
            let i = y0 as usize * grid.w + x0 as usize;
            if ![i, i + 1, i + grid.w, i + grid.w + 1]
                .iter()
                .all(|&q| band.valid[q])
            {
                continue;
            }
            let (fx, fy) = (x - x0, y - y0);
            let line = |i: usize| hp(i) * (1. - fx) + hp(i + 1) * fx;
            score.add(hp(p), line(i) * (1. - fy) + line(i + grid.w) * fy);
        }
        if score.count >= 60
            && score.x > 1.
            && score.y > 1.
            && score.sum / (score.x * score.y).sqrt() > 0.15
        {
            axes = [mid1, mid2];
        }
    }
    Some(Lattice { axes, offsets })
}
