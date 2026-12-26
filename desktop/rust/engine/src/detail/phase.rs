use super::{Band, Grid, Point, dot, lattice::Lattice, length, tile::Tile};
use std::f64::consts::TAU;
#[derive(Default)]
struct Gradient {
    re: f64,
    im: f64,
    mag: f64,
    count: usize,
}
impl Gradient {
    fn add(&mut self, [x, y]: Point, [dx, dy]: Point) {
        self.re += dx * x + dy * y;
        self.im += dy * x - dx * y;
        self.mag += x.hypot(y) * dx.hypot(dy);
        self.count += 1;
    }
    fn correction(&self, step: usize) -> f64 {
        if self.count < 80 || self.mag <= 1. {
            return 0.;
        }
        let angle = self.im.atan2(self.re);
        if self.re.hypot(self.im) / self.mag >= 0.3 && angle.abs() < 1.6 {
            angle / (TAU * step as f64)
        } else {
            0.
        }
    }
}
fn inverse([a, b]: [Point; 2], factor: f64) -> Option<[Point; 2]> {
    let det = a[0] * b[1] - a[1] * b[0];
    if det.abs() < 4. {
        return None;
    }
    Some([
        [factor * b[1] / det, -factor * b[0] / det],
        [-factor * a[1] / det, factor * a[0] / det],
    ])
}
struct Samples<'a> {
    grid: Grid,
    pitch: f64,
    hp: &'a [f32],
    points: &'a [usize],
    selected: &'a [bool],
}
impl Samples<'_> {
    fn lock(&self, mut axis: Point) -> Point {
        let Self {
            grid,
            pitch,
            hp,
            points,
            selected,
        } = *self;
        let r = (pitch * 0.8).round().max(2.) as usize;
        let mut real = vec![0.; hp.len()];
        let mut imag = vec![0.; hp.len()];
        let mut tmp = vec![0.; hp.len()];
        for factor in [1., 2., 4., 8.] {
            let step = (pitch * factor).round().max(2.) as usize;
            if 2 * step >= grid.w.min(grid.h) {
                continue;
            }
            real.fill(0.);
            imag.fill(0.);
            for &p in points {
                let (s, c) = (TAU * dot(axis, grid.point(p))).sin_cos();
                real[p] = (hp[p] as f64 * c) as f32;
                imag[p] = (-f64::from(hp[p]) * s) as f32;
            }
            for values in [&mut real, &mut imag] {
                grid.in_place(values, &mut tmp, r, 2);
            }
            let at = |i: usize| [real[i] as f64, imag[i] as f64];
            let mut x = Gradient::default();
            let mut y = Gradient::default();
            for &p in points {
                if p % grid.w + step < grid.w && selected[p + step] {
                    x.add(at(p), at(p + step));
                }
                if p / grid.w + step < grid.h && selected[p + step * grid.w] {
                    y.add(at(p), at(p + step * grid.w));
                }
            }
            axis[0] += x.correction(step);
            axis[1] += y.correction(step);
        }
        axis
    }
    fn learn(&self, axes: [Point; 2]) -> Option<Tile> {
        let (u, v) = rayon::join(|| self.lock(axes[0]), || self.lock(axes[1]));
        Tile::learn([u, v], self.grid, self.points, self.hp)
    }
    fn fit(&self, lattice: &Lattice, minimum: f64) -> Option<Tile> {
        let axes = inverse(lattice.axes, 1.)?;
        let regular = self.learn(axes);
        let fine = lattice.offsets.map(|v| v.map(f64::from));
        if regular.as_ref().is_some_and(|t| t.std >= minimum)
            || fine.iter().any(|&v| length(v) < 4.)
        {
            return regular;
        }
        let trial = self.learn(inverse(fine, 2.)?);
        stronger(regular, trial)
    }
}
fn stronger(first: Option<Tile>, trial: Option<Tile>) -> Option<Tile> {
    let std = |v: &Option<Tile>| v.as_ref().map_or(0., |t| t.std);
    if std(&trial) > std(&first) {
        trial
    } else {
        first
    }
}

pub(super) struct Screen {
    pub tile: Tile,
    pub base: Vec<f32>,
    pub hp: Vec<f32>,
    pub score: Vec<f32>,
    pub member: Vec<bool>,
    pub reference: f64,
    pub pitch: f64,
    pub measure: usize,
    pub radius: usize,
    pub lumas: Vec<f32>,
}
impl Screen {
    pub fn fit(band: &Band, page: &[f32], lattice: Lattice) -> Option<Self> {
        let grid = band.grid;
        let n = page.len();
        let pitch = length(lattice.axes[0]).max(length(lattice.axes[1]));
        let radius = (pitch * 0.85).round().clamp(2., 10.) as usize;
        let measure = (pitch * 1.4).round().max(3.) as usize;
        let base = grid.blur(page, radius, 2);
        let hp: Vec<_> = page.iter().zip(&base).map(|(a, b)| a - b).collect();
        let mut score = vec![0.; n];
        let mut energy = vec![0.; n];
        for &p in &band.active {
            let (x, y) = ((p % grid.w) as i32, (p / grid.w) as i32);
            let mut sum = 0.;
            let mut count = 0;
            for [dx, dy] in lattice.offsets {
                if let Some(q) = grid.index(x + dx, y + dy).filter(|&i| band.valid[i]) {
                    sum += hp[p] as f64 * hp[q] as f64;
                    count += 1;
                }
            }
            if count != 0 {
                score[p] = (sum / count as f64) as f32;
                energy[p] = hp[p] * hp[p];
            }
        }
        let mut tmp = vec![0.; n];
        grid.in_place(&mut energy, &mut tmp, measure, 2);
        let averaged = grid.blur(&score, measure, 2);
        drop(tmp);
        let mut points = Vec::new();
        let mut member = vec![false; n];
        let (mut total, mut best, mut best_val) = (0., None, 0.);
        for &p in &band.active {
            let e = energy[p] as f64;
            if e > 6. && averaged[p] as f64 / e > if e > 14. { 0.22 } else { 0.45 } {
                member[p] = true;
                points.push(p);
                total += (hp[p] as f64).powi(2);
                if averaged[p] > best_val {
                    best = Some(p);
                    best_val = averaged[p];
                }
            }
        }
        if points.len() < 150 {
            return None;
        }
        drop((energy, averaged));
        let reference = (total / points.len() as f64).sqrt();
        let minimum = reference * 0.45;
        let data = Samples {
            grid,
            pitch,
            hp: &hp,
            points: &points,
            selected: &member,
        };
        let mut valid = data.fit(&lattice, minimum);
        if let Some(center) = best.filter(|_| valid.as_ref().is_none_or(|t| t.std < minimum)) {
            let mut nearby = vec![false; n];
            let subset: Vec<_> = points
                .iter()
                .copied()
                .filter(|&p| {
                    nearby[p] = (p % grid.w).abs_diff(center % grid.w) <= 28
                        && (p / grid.w).abs_diff(center / grid.w) <= 28;
                    nearby[p]
                })
                .collect();
            let samples = Samples {
                points: &subset,
                selected: &nearby,
                ..data
            };
            if subset.len() >= 40 {
                valid = stronger(valid, samples.fit(&lattice, minimum));
            }
        }
        let mut tile = valid?;
        tile.normalize(grid, &points, reference)?;
        let mut lumas: Vec<_> = points.iter().map(|&p| base[p]).collect();
        lumas.sort_unstable_by(f32::total_cmp);
        Some(Self {
            tile,
            base,
            hp,
            score,
            member,
            reference,
            pitch,
            measure,
            radius,
            lumas,
        })
    }
}
