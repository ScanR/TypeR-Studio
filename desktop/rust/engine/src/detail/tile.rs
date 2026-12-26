//! Continuous fit on a 32 × 32 phase cell. Regression uses both sine
//! and cosine so the lattice need not start at an integer pixel.
use super::{Grid, Point, dot};
use std::f64::consts::TAU;
const SIZE: usize = 32;
const TERMS: [[i32; 2]; 12] = [
    [1, 0],
    [0, 1],
    [1, 1],
    [1, -1],
    [2, 0],
    [0, 2],
    [2, 1],
    [2, -1],
    [1, 2],
    [1, -2],
    [2, 2],
    [2, -2],
];
const DIM: usize = TERMS.len() * 2;
type Row = [f64; DIM];
fn solve(mut rows: [Row; DIM], mut rhs: Row, n: usize) -> Option<Row> {
    for i in 0..n {
        let mut p = i;
        for r in i + 1..n {
            if rows[r][i].abs() > rows[p][i].abs() {
                p = r;
            }
        }
        if rows[p][i].abs() < 1e-9 {
            return None;
        }
        rows.swap(i, p);
        rhs.swap(i, p);
        let pivot = rows[i];
        for r in i + 1..n {
            let f = rows[r][i] / pivot[i];
            if f == 0. {
                continue;
            }
            for (dst, base) in rows[r][i..n].iter_mut().zip(&pivot[i..n]) {
                *dst -= f * base;
            }
            rhs[r] -= f * rhs[i];
        }
    }
    for i in (0..n).rev() {
        let mut v = rhs[i];
        for (c, x) in rows[i][i + 1..n].iter().zip(&rhs[i + 1..n]) {
            v -= c * x;
        }
        rhs[i] = v / rows[i][i];
    }
    Some(rhs)
}
pub(super) struct Tile {
    pub axes: [Point; 2],
    values: Box<[f32; SIZE * SIZE]>,
    pub std: f64,
}
impl Tile {
    pub fn learn(axes: [Point; 2], grid: Grid, pts: &[usize], hp: &[f32]) -> Option<Self> {
        if pts.len() < 40 {
            return None;
        }
        let wave = |[m, n]: Point| [0, 1].map(|i| m * axes[0][i] + n * axes[1][i]);
        let terms: Vec<_> = TERMS
            .iter()
            .map(|t| t.map(f64::from))
            .filter(|&t| wave(t).iter().all(|v| v.abs() < 0.49))
            .collect();
        if terms.len() < 2 {
            return None;
        }
        let dim = 2 * terms.len();
        let mut mat = [[0.; DIM]; DIM];
        let mut rhs = [0.; DIM];
        let mut phi = [0.; DIM];
        let mut used = 0;
        for &p in pts.iter().step_by((pts.len() / 4000).max(1)) {
            let pos = grid.point(p);
            let uv = axes.map(|axis| dot(axis, pos));
            for (i, &term) in terms.iter().enumerate() {
                let (s, c) = (TAU * dot(term, uv)).sin_cos();
                phi[2 * i] = c;
                phi[2 * i + 1] = s;
            }
            for r in 0..dim {
                let v = phi[r];
                rhs[r] += v * hp[p] as f64;
                for (d, x) in mat[r][r..dim].iter_mut().zip(&phi[r..dim]) {
                    *d += v * x;
                }
            }
            used += 1;
        }
        let reg = (used as f64 * 0.015).max(0.01);
        for (i, row) in mat.iter_mut().enumerate().take(dim) {
            row[i] += reg;
        }
        for i in 1..dim {
            let (upper, lower) = mat.split_at_mut(i);
            for (dst, row) in lower[0][..i].iter_mut().zip(upper) {
                *dst = row[i];
            }
        }
        let coeff = solve(mat, rhs, dim)?;
        let (mut xx, mut yy, mut xy) = (0., 0., 0.);
        for (i, &term) in terms.iter().enumerate() {
            let [x, y] = wave(term);
            let energy = coeff[2 * i].powi(2) + coeff[2 * i + 1].powi(2);
            xx += energy * x * x;
            yy += energy * y * y;
            xy += energy * x * y;
        }
        // Suppress an isolated stroke or a stripe: the weaker axis must
        // account for at least one fifth of the stronger one's energy.
        if 3. * (xx - yy).hypot(2. * xy) >= 2. * (xx + yy) {
            return None;
        }
        let mut values = Box::new([0.; SIZE * SIZE]);
        let mut mean = 0.;
        let angles: Vec<_> = (0..SIZE)
            .map(|i| (TAU * i as f64 / SIZE as f64).sin_cos())
            .collect();
        for (q, v) in values.iter_mut().enumerate() {
            let (x, y) = ((q / SIZE) as i32, (q % SIZE) as i32);
            let mut value = 0.;
            for (i, &term) in terms.iter().enumerate() {
                let angle = term[0] as i32 * x + term[1] as i32 * y;
                let (s, c) = angles[angle.rem_euclid(SIZE as i32) as usize];
                value += coeff[2 * i] * c + coeff[2 * i + 1] * s;
            }
            *v = value as f32;
            mean += value;
        }
        mean /= values.len() as f64;
        let mut sq = 0.;
        for v in values.iter_mut() {
            *v = (*v as f64 - mean) as f32;
            sq += (*v as f64).powi(2);
        }
        let std = (sq / values.len() as f64).sqrt();
        Some(Self { axes, values, std })
    }
    pub fn sample(&self, pos: Point) -> f64 {
        let [(u, tu), (v, tv)] = self.axes.map(|axis| {
            let coord = dot(axis, pos);
            let f = (coord - coord.floor()) * SIZE as f64;
            (f.floor() as usize % SIZE, f - f.floor())
        });
        let at = |y| {
            self.values[u * SIZE + y] as f64 * (1. - tu)
                + self.values[((u + 1) % SIZE) * SIZE + y] as f64 * tu
        };
        at(v) * (1. - tv) + at((v + 1) % SIZE) * tv
    }
    pub fn normalize(&mut self, grid: Grid, pts: &[usize], reference: f64) -> Option<()> {
        if self.std < 2.5 || pts.len() < 40 {
            return None;
        }
        let (mut sum, mut sq) = (0., 0.);
        for &p in pts {
            let v = self.sample(grid.point(p));
            sum += v;
            sq += v * v;
        }
        let mean = sum / pts.len() as f64;
        let std = (sq / pts.len() as f64 - mean * mean).max(0.).sqrt();
        if std < 2.5 {
            return None;
        }
        let amount = ((std / reference - 0.45) / 0.25).clamp(0., 1.);
        let gain = 1. + ((reference / std).clamp(1., 1.5) - 1.) * amount;
        for v in self.values.iter_mut() {
            *v = (*v as f64 - mean) as f32;
            *v = (*v as f64 * gain) as f32;
        }
        self.std = std * gain;
        Some(())
    }
}
