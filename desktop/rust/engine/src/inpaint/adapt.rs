use super::{Level, Rgb, Votes};

// Ring pixels give the boundary value. Interior pixels hold the unknowns.
// They never overlap, so both can share the same RGB allocation.
struct Grid {
    ring: Vec<u8>,
    data: Vec<Rgb>,
}
fn neighbours(i: usize, w: usize, h: usize) -> impl Iterator<Item = usize> {
    let x = i % w;
    [
        (x > 0).then(|| i - 1),
        (x + 1 < w).then_some(i + 1),
        (i >= w).then(|| i - w),
        (i + w < w * h).then_some(i + w),
    ]
    .into_iter()
    .flatten()
}

impl Grid {
    fn new(level: &Level) -> Self {
        Self {
            ring: vec![0; level.w * level.h],
            data: vec![[0.; 3]; level.w * level.h],
        }
    }
    fn coarsen(&self, l: &Level, coarse: &Level) -> Self {
        let mut next = Self::new(coarse);
        for (i, &v) in coarse.hole.iter().enumerate() {
            if v != 0 {
                continue;
            }
            let (x, y) = (i % coarse.w * 2, i / coarse.w * 2);
            let mut n = 0;
            for sy in y..l.h.min(y + 2) {
                for sx in x..l.w.min(x + 2) {
                    let j = sy * l.w + sx;
                    if self.ring[j] == 0 {
                        continue;
                    }
                    n += 1;
                    for (dst, s) in next.data[i].iter_mut().zip(self.data[j]) {
                        *dst += s;
                    }
                }
            }
            if n > 0 {
                next.ring[i] = 1;
                for v in &mut next.data[i] {
                    *v /= n as f32;
                }
            }
        }
        next
    }
    fn solve(&mut self, level: &Level, parent: Option<&Self>) {
        let w = level.w;
        let mut list = Vec::new();
        for (i, &hole) in level.hole.iter().enumerate() {
            if hole == 0 {
                continue;
            }
            if let Some(coarse) = parent {
                self.data[i] = coarse.data[(i / w / 2) * w.div_ceil(2) + (i % w) / 2];
            }
            list.push(i as u32);
        }
        // In-place Gauss-Seidel, ordered left/right/up/down.
        for _ in 0..if parent.is_some() { 24 } else { 200 } {
            for &i in &list {
                let i = i as usize;
                let mut sum = [0.; 3];
                let mut n = 0;
                for j in neighbours(i, w, level.h) {
                    if self.ring[j] | level.hole[j] == 0 {
                        continue;
                    }
                    for (dst, s) in sum.iter_mut().zip(self.data[j]) {
                        *dst += f64::from(s);
                    }
                    n += 1;
                }
                if n > 0 {
                    self.data[i] = sum.map(|v| (v / f64::from(n)) as f32);
                }
            }
        }
    }
}

pub(super) fn apply(levels: &mut [Level], votes: &Votes) {
    let fine = &levels[0];
    let mut grid = Grid::new(fine);
    let mut any = false;
    for (i, &v) in fine.hole.iter().enumerate() {
        if v != 0 || votes.weight[i] == 0. {
            continue;
        }
        if !neighbours(i, fine.w, fine.h).any(|j| fine.hole[j] != 0) {
            continue;
        }
        any = true;
        grid.ring[i] = 1;
        let [gx, gy] = fine.grad[i].map(f64::from);
        if gx.abs() + gy.abs() > 20. {
            continue;
        }
        for (c, dst) in grid.data[i].iter_mut().enumerate() {
            let val =
                f64::from(fine.rgb[i][c]) - f64::from(votes.acc[i][c]) / f64::from(votes.weight[i]);
            *dst = val.clamp(-32., 32.) as f32;
        }
    }
    if !any {
        return;
    }
    let mut grids = vec![grid];
    for (k, pair) in levels.windows(2).enumerate() {
        grids.push(grids[k].coarsen(&pair[0], &pair[1]));
    }
    for (k, l) in levels.iter().enumerate().rev() {
        let (left, right) = grids.split_at_mut(k + 1);
        left[k].solve(l, right.first());
    }
    let fine = &mut levels[0];
    for (i, &v) in fine.hole.iter().enumerate() {
        if v == 0 {
            continue;
        }
        for (c, d) in fine.rgb[i].iter_mut().zip(grids[0].data[i]) {
            *c = (*c + d).clamp(0., 255.);
        }
    }
}
