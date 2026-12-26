//! Patch Tool. Solve a discrete membrane for the colour offset, with a
//! multigrid preconditioner. Only selected pixels occupy solver rows.
use std::array::from_fn;

#[derive(Default, Clone, Copy)]
struct Row {
    diag: f32,
    weight: [f32; 4],
    neighbour: [u32; 4],
}

struct Level<const C: usize> {
    width: usize,
    height: usize,
    rows: Vec<Row>,
    parent: Vec<u32>,
    value: Vec<[f32; C]>,
    rhs: Vec<[f32; C]>,
}

fn neighbours(p: usize, w: usize, h: usize) -> [Option<usize>; 4] {
    let x = p % w;
    [
        (x > 0).then(|| p - 1),
        (x + 1 < w).then_some(p + 1),
        (p >= w).then(|| p - w),
        (p + w < w * h).then_some(p + w),
    ]
}

impl<const C: usize> Level<C> {
    fn new(width: usize, height: usize, count: usize) -> Self {
        // Row 0 has a fixed value of zero and represents all exterior pixels.
        Self {
            width,
            height,
            rows: vec![Row::default(); count + 1],
            parent: Vec::new(),
            value: vec![[0.; C]; count + 1],
            rhs: vec![[0.; C]; count + 1],
        }
    }
    fn fine(w: usize, h: usize, mask: &[u8]) -> (Self, Vec<usize>) {
        let mut positions = vec![0];
        let mut indices = vec![0; mask.len()];
        for (i, &v) in mask.iter().enumerate() {
            if v != 0 {
                indices[i] = positions.len() as u32;
                positions.push(i);
            }
        }
        let mut level = Self::new(w, h, positions.len() - 1);
        for (&i, row) in positions.iter().zip(&mut level.rows).skip(1) {
            for (s, j) in neighbours(i, w, h).into_iter().enumerate() {
                if let Some(j) = j {
                    row.diag += 1.;
                    row.neighbour[s] = indices[j];
                    if indices[j] != 0 {
                        row.weight[s] = 1.;
                    }
                }
            }
        }
        (level, positions)
    }

    fn coarsen(&mut self, positions: &[usize]) -> (Self, Vec<usize>) {
        let width = self.width.div_ceil(2);
        let height = self.height.div_ceil(2);
        let mut idx = vec![0u32; width * height];
        let parent = |i: usize| i / self.width / 2 * width + i % self.width / 2;
        for &i in &positions[1..] {
            idx[parent(i)] = 1;
        }
        let mut dest = vec![0];
        for (i, slot) in idx.iter_mut().enumerate() {
            if *slot != 0 {
                *slot = dest.len() as u32;
                dest.push(i);
            }
        }
        self.parent = Vec::with_capacity(positions.len());
        self.parent.push(0);
        self.parent
            .extend(positions[1..].iter().map(|&i| idx[parent(i)]));
        let mut coarse = Self::new(width, height, dest.len() - 1);
        for (i, row) in self.rows.iter().enumerate().skip(1) {
            let owner = self.parent[i];
            let out = &mut coarse.rows[owner as usize];
            out.diag += row.diag;
            for k in 0..4 {
                if row.weight[k] == 0. {
                    continue;
                }
                let neighbour = self.parent[row.neighbour[k] as usize];
                if neighbour == owner {
                    out.diag -= row.weight[k];
                } else {
                    out.neighbour[k] = neighbour;
                    out.weight[k] += row.weight[k];
                }
            }
        }
        (coarse, dest)
    }

    fn smooth(&mut self, backward: bool) {
        let count = self.rows.len();
        for j in 1..count {
            let i = if backward { count - j } else { j };
            let row = &self.rows[i];
            if row.diag == 0. {
                continue;
            }
            let inv = 1. / row.diag as f64;
            let [l, r, t, b] = row.neighbour.map(|i| self.value[i as usize]);
            let [a, d, e, f] = row.weight.map(f64::from);
            self.value[i] = from_fn(|c| {
                ((self.rhs[i][c] as f64
                    + a * l[c] as f64
                    + d * r[c] as f64
                    + e * t[c] as f64
                    + f * b[c] as f64)
                    * inv) as f32
            });
        }
    }

    #[inline]
    fn product(&self, values: &[[f32; C]], i: usize) -> [f32; C] {
        let row = &self.rows[i];
        let [l, r, t, b] = row.neighbour.map(|i| values[i as usize]);
        let [a, d, e, f] = row.weight.map(f64::from);
        from_fn(|c| {
            (row.diag as f64 * values[i][c] as f64
                - a * l[c] as f64
                - d * r[c] as f64
                - e * t[c] as f64
                - f * b[c] as f64) as f32
        })
    }

    fn cycle(levels: &mut [Self]) {
        let (level, down) = levels.split_first_mut().unwrap();
        level.value.fill([0.; C]);
        if down.is_empty() {
            for _ in 0..24 {
                level.smooth(false);
                level.smooth(true);
            }
            return;
        }
        level.smooth(false);
        down[0].rhs.fill([0.; C]);
        for i in 1..level.rows.len() {
            let ax = level.product(&level.value, i);
            let f = &mut down[0].rhs[level.parent[i] as usize];
            for c in 0..C {
                f[c] = (f[c] as f64 + (level.rhs[i][c] as f64 - ax[c] as f64)) as f32;
            }
        }
        Self::cycle(down);
        for i in 1..level.rows.len() {
            let coarse = down[0].value[level.parent[i] as usize];
            let old = level.value[i];
            level.value[i] = from_fn(|c| (old[c] as f64 + 1.5 * coarse[c] as f64) as f32);
        }
        level.smooth(true);
    }

    fn solve(
        self,
        positions: &[usize],
        initial: [f32; C],
        progress: &mut dyn FnMut(f64),
    ) -> Vec<[f32; C]> {
        let n = self.rows.len();
        let mut levels = vec![self];
        let mut next = Vec::new();
        while levels.len() < 20 {
            let fine = levels.last_mut().unwrap();
            if fine.rows.len() <= 257 || fine.width.max(fine.height) <= 4 {
                break;
            }
            let (level, out) = fine.coarsen(if next.is_empty() { positions } else { &next });
            next = out;
            levels.push(level);
        }
        drop(next);
        let mut x = vec![initial; n];
        x[0] = [0.; C];
        let mut ap = vec![[0.; C]; n];
        let dot = |a: &[[f32; C]], b: &[[f32; C]]| {
            let mut s = [0f64; C];
            for (u, v) in a.iter().zip(b).skip(1) {
                for c in 0..C {
                    s[c] += u[c] as f64 * v[c] as f64;
                }
            }
            s
        };
        // At the finest level the right hand side is the residual itself.
        // A V-cycle only reads it, so no additional page-sized vector is needed.
        for i in 1..n {
            let ax = levels[0].product(&x, i);
            let r = &mut levels[0].rhs[i];
            for c in 0..C {
                r[c] -= ax[c];
            }
        }
        let start = dot(&levels[0].rhs, &levels[0].rhs);
        if start.iter().all(|&d| d == 0.) {
            return x;
        }
        Self::cycle(&mut levels);
        let mut p = levels[0].value.clone();
        let mut rz = dot(&levels[0].rhs, &p);
        let mut done = [false; C];
        for step in 1..=80 {
            for (i, item) in ap.iter_mut().enumerate().skip(1) {
                *item = levels[0].product(&p, i);
            }
            let pap = dot(&p, &ap);
            let alpha: [f64; C] = from_fn(|c| {
                if done[c] || pap[c] == 0. {
                    0.
                } else {
                    rz[c] / pap[c]
                }
            });
            let r = &mut levels[0].rhs;
            for i in 1..n {
                for c in 0..C {
                    x[i][c] = (x[i][c] as f64 + alpha[c] * p[i][c] as f64) as f32;
                    r[i][c] = (r[i][c] as f64 - alpha[c] * ap[i][c] as f64) as f32;
                }
            }
            let rr = dot(r, r);
            for c in 0..C {
                done[c] |= rr[c] <= 1e-6 * start[c] || rr[c] < 1e-6;
            }
            progress((step as f64 / 12.).min(0.99));
            if done.iter().all(|d| *d) {
                break;
            }
            Self::cycle(&mut levels);
            let next = dot(&levels[0].rhs, &levels[0].value);
            let beta: [f64; C] = from_fn(|c| if rz[c] != 0. { next[c] / rz[c] } else { 0. });
            for (i, item) in p.iter_mut().enumerate().skip(1) {
                *item = from_fn(|c| {
                    if done[c] {
                        0.
                    } else {
                        (levels[0].value[i][c] as f64 + beta[c] * item[c] as f64) as f32
                    }
                });
            }
            rz = next;
        }
        x
    }
}
fn blur<const C: usize>(
    gap: &mut [[f32; C]],
    weights: &mut [f32],
    width: usize,
    height: usize,
    r: usize,
) {
    let mut line = vec![[0f32; 5]; width.max(height)];
    for _ in 0..2 {
        for (count, len, step, stride) in [(height, width, 1, width), (width, height, width, 1)] {
            for j in 0..count {
                let base = j * stride;
                for (i, s) in line[..len].iter_mut().enumerate() {
                    let at = base + i * step;
                    s[..C].copy_from_slice(&gap[at]);
                    s[C] = weights[at];
                }
                let mut sums = [0f64; 5];
                for item in &line[..r.min(len)] {
                    for c in 0..=C {
                        sums[c] += item[c] as f64;
                    }
                }
                for i in 0..len {
                    if i + r < len {
                        for c in 0..=C {
                            sums[c] += line[i + r][c] as f64;
                        }
                    }
                    if i > r {
                        for c in 0..=C {
                            sums[c] -= line[i - r - 1][c] as f64;
                        }
                    }
                    let at = base + i * step;
                    gap[at] = from_fn(|c| sums[c] as f32);
                    weights[at] = sums[C] as f32;
                }
            }
        }
    }
}

pub struct Patch<'a> {
    pub width: usize,
    pub height: usize,
    pub target: &'a [u8],
    pub source: &'a [u8],
    pub mask: &'a [u8],
    pub transparent: bool,
    pub diffusion: usize,
}

fn pixel<const C: usize>(data: &[u8], i: usize) -> [f32; C] {
    let p = &data[4 * i..];
    let alpha = p[3] as f64 / 255.;
    from_fn(|c| {
        if c == 3 || C == 3 {
            p[c] as f32
        } else {
            (p[c] as f64 * alpha) as f32
        }
    })
}

impl Patch<'_> {
    pub fn blend(&self, progress: &mut dyn FnMut(f64)) -> Option<Vec<u8>> {
        let n = self.width.checked_mul(self.height)?;
        if n == 0
            || n > 16 * 1024 * 1024
            || self.mask.len() != n
            || self.target.len() != 4 * n
            || self.source.len() != 4 * n
        {
            return None;
        }
        let count = self.mask.iter().filter(|&&m| m != 0).count();
        if count == 0 {
            return Some(self.target.to_vec());
        }
        // Keep the solver's working set bounded. The shared editor still
        // handles exceptionally large patches in its separate worker.
        if count > 6 * 1024 * 1024 {
            return None;
        }
        let opaque = self
            .target
            .as_chunks::<4>()
            .0
            .iter()
            .zip(self.source.as_chunks::<4>().0)
            .all(|(a, b)| a[3] == 255 && b[3] == 255);
        Some(if opaque {
            self.solve::<3>(progress)
        } else {
            self.solve::<4>(progress)
        })
    }

    fn solve<const C: usize>(&self, progress: &mut dyn FnMut(f64)) -> Vec<u8> {
        let (w, h) = (self.width, self.height);
        let (mut level, positions) = Level::<C>::fine(w, h, self.mask);
        let n = w * h;
        let mut edge = vec![false; n];
        let mut gap = vec![[0.; C]; n];
        let mut weights = vec![0.; n];
        for i in 0..n {
            if self.mask[i] != 0
                || !neighbours(i, w, h)
                    .into_iter()
                    .flatten()
                    .any(|j| self.mask[j] != 0)
            {
                continue;
            }
            edge[i] = true;
            weights[i] = 1.;
            let a = pixel::<C>(self.target, i);
            let b = pixel::<C>(self.source, i);
            gap[i] = from_fn(|c| a[c] - b[c]);
        }
        let radius = [0, 0, 1, 2, 3, 5, 8, 12][self.diffusion.clamp(1, 7)];
        if radius != 0 {
            blur(&mut gap, &mut weights, w, h, radius);
        }
        let mut mean = [0f64; C];
        let mut total = 0usize;
        for i in 0..n {
            if !edge[i] {
                continue;
            }
            total += 1;
            for (c, m) in mean.iter_mut().enumerate() {
                if radius != 0 && weights[i] != 0. {
                    gap[i][c] /= weights[i];
                }
                *m += gap[i][c] as f64;
            }
        }
        drop(weights);
        let initial = mean.map(|v| (v / total.max(1) as f64) as f32);
        for (&i, rhs) in positions.iter().zip(&mut level.rhs).skip(1) {
            // Preserve the single-column behaviour of the document format.
            if w == 1 {
                continue;
            }
            for j in neighbours(i, w, h).into_iter().flatten() {
                if edge[j] {
                    for (dst, &v) in rhs.iter_mut().zip(&gap[j]) {
                        *dst += v;
                    }
                }
                if self.transparent {
                    let delta = |data: &[u8]| -> [f64; C] {
                        let a = pixel::<C>(data, i);
                        let b = pixel::<C>(data, j);
                        from_fn(|c| a[c] as f64 - b[c] as f64)
                    };
                    let a = delta(self.target);
                    let b = delta(self.source);
                    let norm = |d: [f64; C]| d.iter().map(|v| v.abs()).sum::<f64>();
                    if norm(a) > norm(b) {
                        for c in 0..C {
                            rhs[c] = (rhs[c] as f64 + (a[c] - b[c])) as f32;
                        }
                    }
                }
            }
        }
        drop(edge);
        drop(gap);
        let solution = level.solve(&positions, initial, progress);
        let mut out = self.target.to_vec();
        for (&i, correction) in positions.iter().zip(solution).skip(1) {
            let base = pixel::<C>(self.source, i);
            let value = |c: usize| base[c] as f64 + correction[c] as f64;
            let alpha = if C == 3 {
                255.
            } else {
                value(3).clamp(0., 255.)
            };
            let target = &mut out[i * 4..];
            target[3] = alpha.round_ties_even() as u8;
            for (c, dst) in target[..3].iter_mut().enumerate() {
                let v = if C == 3 {
                    value(c)
                } else if alpha > 0. {
                    value(c) * 255. / alpha
                } else {
                    0.
                };
                *dst = v.round_ties_even() as u8;
            }
        }
        out
    }
}
