//! Separate periodic dots from ink, infer the hidden densities and paint
//! the original lattice over the fill. Coverage is binary per hole pixel.
use super::{
    Rgb,
    dots::{Dot, Phases},
    field, grid,
    level::dilate,
    lines,
};
use crate::byte;
const REACH: usize = 48;
const SETTLED: f64 = 0.05;

pub(super) fn luma([r, g, b]: Rgb) -> f64 {
    f64::from(r) * 0.299 + f64::from(g) * 0.587 + f64::from(b) * 0.114
}
pub(super) struct Region<'a> {
    pub data: &'a [u8],
    pub w: usize,
    pub h: usize,
    offset: usize,
    stride: usize,
    pub gray: Vec<f32>,
    pub hole: Vec<u8>,
    pub far: Vec<u16>,
    pub used: Vec<u8>,
    pub around: Vec<usize>,
    pub pitch: f64,
    pub r: usize,
}

struct Cell {
    index: usize,
    base: Option<[u8; 3]>,
    ink: [u8; 4],
}
pub(super) struct Tone {
    pub whole: bool,
    cells: Vec<Cell>,
}
impl Tone {
    pub fn render(&self, out: &mut [u8]) {
        for cell in &self.cells {
            let dst = &mut out[4 * cell.index..4 * cell.index + 4];
            if let Some(rgb) = cell.base {
                dst[..3].copy_from_slice(&rgb);
                dst[3] = 255;
            }
            let alpha = f64::from(cell.ink[3]) / 255.;
            if alpha == 0. {
                continue;
            }
            for (p, c) in dst[..3].iter_mut().zip(cell.ink) {
                *p = byte(f64::from(*p) * (1. - alpha) + f64::from(c) * alpha);
            }
        }
    }
    pub fn clear(&self, mask: &mut [u8], source: &mut [u8]) {
        for cell in &self.cells {
            if cell.base.is_some() {
                mask[cell.index] = 0;
                source[cell.index] = 0;
            }
        }
    }
}

impl<'a> Region<'a> {
    pub fn at(&self, i: usize) -> usize {
        self.offset + (i / self.w) * self.stride + i % self.w
    }
    pub fn adjacent(&self, i: usize, mut f: impl FnMut(usize)) {
        let (x, y) = (i % self.w, i / self.w);
        for y in y.saturating_sub(1)..self.h.min(y + 2) {
            for x in x.saturating_sub(1)..self.w.min(x + 2) {
                f(y * self.w + x);
            }
        }
    }
    fn new(width: usize, height: usize, data: &'a [u8], mask: &[u8]) -> Option<(Self, Phases)> {
        let (mut left, mut top, mut right, mut bottom) = (width, height, 0, 0);
        for (i, &v) in mask.iter().enumerate() {
            if v == 0 {
                continue;
            }
            let (x, y) = (i % width, i / width);
            left = left.min(x);
            right = right.max(x);
            top = top.min(y);
            bottom = bottom.max(y);
        }
        if left > right {
            return None;
        }
        let (x0, y0) = (left.saturating_sub(REACH), top.saturating_sub(REACH));
        let w = width.min(right + REACH + 1) - x0;
        let h = height.min(bottom + REACH + 1) - y0;
        let n = w * h;
        let offset = y0 * width + x0;
        let mut gray = vec![0f32; n];
        let mut hole = vec![0u8; n];
        let mut used = vec![0u8; n];
        let mut far = vec![u16::MAX; n];
        for i in 0..n {
            let p = offset + i / w * width + i % w;
            let source = &data[p * 4..];
            gray[i] = luma([source[0] as f32, source[1] as f32, source[2] as f32]) as f32;
            if mask[p] != 0 {
                hole[i] = 1;
                far[i] = 0;
            } else if source[3] >= 128 {
                used[i] = 1;
            }
            if i % w != 0 {
                far[i] = far[i].min(far[i - 1].saturating_add(1));
            }
            if i >= w {
                far[i] = far[i].min(far[i - w].saturating_add(1));
            }
        }
        for i in (0..n).rev() {
            if i % w + 1 < w {
                far[i] = far[i].min(far[i + 1].saturating_add(1));
            }
            if i + w < n {
                far[i] = far[i].min(far[i + w].saturating_add(1));
            }
        }
        let mut around = Vec::new();
        for i in 0..n {
            if far[i] as usize > REACH {
                used[i] = 0;
            }
            if used[i] != 0 {
                around.push(i);
            }
        }
        if around.len() < 300 {
            return None;
        }
        let (a, b) = grid::detect(&gray, &used, w, h, &around, false)?;
        let area = a.cross(b).abs();
        let (la, lb) = (a.len(), b.len());
        let pitch = la.max(lb);
        if area < 4. || area < 0.4 * la * lb || pitch > 1.2 * la.min(lb) {
            return None;
        }
        let lean = a.dot(b).abs() / (la * lb);
        if lean > 0.2 && (lean - 0.5).abs() > 0.12 {
            return None;
        }
        let r = (0.6 * pitch).round().max(1.) as usize;
        let phases = Phases::new(w, h, a, b);
        Some((
            Self {
                data,
                w,
                h,
                offset,
                stride: width,
                gray,
                hole,
                far,
                used,
                around,
                pitch,
                r,
            },
            phases,
        ))
    }

    fn levels(
        &self,
        member: &[u8],
        model: Option<&[Rgb]>,
        whole: bool,
    ) -> Option<(Vec<f32>, Vec<u8>)> {
        let (w, h, r) = (self.w, self.h, self.r);
        let (mut level, have) = if let Some(model) = model {
            let mut patched = vec![0f32; w * h];
            for &i in &self.around {
                patched[i] = if member[i] != 0 {
                    self.gray[i]
                } else {
                    luma(model[i]) as f32
                };
            }
            let (v, mut support) = field::mean(&patched, &self.used, w, h, r, 0.9, 3);
            let share = field::mask_blur(member, w, h, r, 3);
            for (p, &x) in support.iter_mut().zip(&share) {
                if f64::from(x) < 0.7 {
                    *p = 0;
                }
            }
            (v, support)
        } else {
            field::mean(&self.gray, member, w, h, r, 0.9, 3)
        };
        if !have.contains(&1) {
            return None;
        }
        for (v, &fixed) in level.iter_mut().zip(&have) {
            if fixed == 0 {
                *v = 0.;
            }
        }
        field::propagate(
            &mut level,
            &have,
            w,
            h,
            None,
            SETTLED,
            (!whole).then_some(&self.used),
        );
        Some((level, have))
    }
    fn spread(&self) -> Vec<f32> {
        let half = (self.pitch / 2.).round().max(1.) as usize;
        let squared: Vec<_> = self.gray.iter().map(|&v| v * v).collect();
        let avg = |src: &[f32]| field::mean(src, &self.used, self.w, self.h, half, 0.3, 1).0;
        let (mean, mut squares) = rayon::join(|| avg(&self.gray), || avg(&squared));
        for &i in &self.around {
            squares[i] = (f64::from(squares[i]) - f64::from(mean[i]).powi(2)).max(0.) as f32;
        }
        squares
    }
    fn learn(&self, phases: &mut Phases, spread: &[f32]) -> Option<Fit> {
        let (w, h) = (self.w, self.h);
        let mut member = self.used.clone();
        let mut model = vec![[0f32; 3]; w * h];
        let mut learned = None;
        let mut off = vec![0f32; w * h];
        let mut stand = vec![0f32; w * h];
        for pass in 0..2 {
            let (level, _) = self.levels(&member, (pass != 0).then_some(&model), false)?;
            let (wider, bump) = field::mean(
                &self.gray,
                &member,
                w,
                h,
                (2. * self.pitch).round() as usize,
                0.3,
                3,
            );
            if pass != 0 {
                for _ in 0..2 {
                    phases.lock(self, &member, &level);
                }
            }
            let dot = phases.learn(self, &member, &level)?;
            for &i in &self.around {
                model[i] = phases.draw(&dot, i, level[i]);
                off[i] = (f64::from(self.gray[i]) - luma(model[i])).powi(2) as f32;
                stand[i] = dot.contrast_at(level[i]) as f32;
            }
            let close = if pass != 0 {
                (0.3 * self.pitch).round().max(1.) as usize
            } else {
                self.r
            };
            let (miss, have) = field::mean(&off, &self.used, w, h, close, 0.3, 3);
            let (mut within, mut total, mut count) = (0., 0., 0);
            member.fill(0);
            for &i in &self.around {
                if have[i] == 0
                    || bump[i] != 0 && (f64::from(level[i]) - f64::from(wider[i])).abs() > 28.
                {
                    continue;
                }
                let contrast = f64::from(stand[i]);
                if contrast < 81.
                    || f64::from(miss[i]) > 0.3 * contrast + 49.
                    || f64::from(spread[i]) < 0.35 * contrast
                {
                    continue;
                }
                member[i] = 1;
                count += 1;
                within += f64::from(off[i]);
                total += contrast;
            }
            if count < 200 || within > if pass != 0 { 0.2 * total } else { 0.4 * total } {
                return None;
            }
            learned = Some(dot);
        }
        let (level, levelled) = self.levels(&member, Some(&model), true)?;
        Some(Fit {
            member,
            level,
            levelled,
            dot: learned?,
        })
    }
}

struct Fit {
    member: Vec<u8>,
    level: Vec<f32>,
    levelled: Vec<u8>,
    dot: Dot,
}

pub(super) fn detect(width: usize, height: usize, data: &[u8], mask: &[u8]) -> Option<Tone> {
    let (region, mut phases) = Region::new(width, height, data, mask)?;
    let Region {
        w,
        h,
        pitch,
        r,
        ref around,
        ref gray,
        ref far,
        ref hole,
        ..
    } = region;
    let n = w * h;
    let spread = region.spread();
    let Fit {
        member,
        mut level,
        levelled,
        dot,
    } = region.learn(&mut phases, &spread)?;
    let every = ((around.len() + 2000) / 4000).max(1);
    let mut tones: Vec<_> = around
        .iter()
        .step_by(every)
        .filter(|&&i| member[i] != 0)
        .map(|&i| gray[i])
        .collect();
    tones.sort_unstable_by(f32::total_cmp);
    let ink = f64::from(tones.get(tones.len() * 2 / 100).copied().unwrap_or(0.));
    let paper = f64::from(
        tones
            .get(tones.len() * 98 / 100)
            .copied()
            .filter(|&v| v != 0.)
            .unwrap_or(255.),
    );
    let dark = (ink + paper) / 2.;
    let mut odd = vec![0; n];
    let mut extra = vec![0; n];
    for &i in around {
        if member[i] != 0 {
            continue;
        }
        let gap = luma(phases.draw(&dot, i, level[i])) - f64::from(gray[i]);
        if gap.abs() > 0.35 * (paper - ink) {
            odd[i] = 1;
            if gap > 0. && f64::from(gray[i]) < dark {
                extra[i] = 1;
            }
        }
        let due = dot.contrast_at(level[i]);
        if due >= 81. && f64::from(spread[i]) < 0.12 * due {
            odd[i] = 1;
        }
    }
    let band = (0.75 * pitch).round().clamp(3., 8.) as usize;
    let lines = lines::restore(&region, &extra, dark);
    let wall = lines.as_ref().map(|l| l.wall.as_slice());
    let lined = wall.map(|wall| dilate(wall, w, h, 2));
    let crosses = |i: usize| lined.as_ref().is_some_and(|l| l[i] != 0);
    let edge_range = band + 3 * r;
    let span = (2. * pitch).round().max(2.) as usize;
    let mut steps = 0;
    for &i in around {
        if levelled[i] == 0 || far[i] as usize > edge_range {
            continue;
        }
        for step in [1, w] {
            let end = i + span * step;
            if end >= n || step == 1 && i % w + span >= w || levelled[end] == 0 {
                continue;
            }
            if (f64::from(level[end]) - f64::from(level[i])).abs() <= 18. {
                continue;
            }
            if !(i..=end).step_by(step).any(crosses) {
                steps += 1;
            }
            if steps >= 12 {
                return None;
            }
        }
    }
    let mut fixed = vec![0; n];
    let mut weights = vec![0f32; n];
    let mut edges = 0usize;
    for i in 0..n {
        if member[i] != 0 {
            weights[i] = 1.;
            fixed[i] = 1;
            if far[i] as usize <= edge_range {
                edges += 1;
            }
        } else if odd[i] != 0 && far[i] as usize > band && !crosses(i) {
            fixed[i] = 1;
        }
    }
    if edges < 12 {
        return None;
    }
    let long = (1.5 * pitch).round().max(10.) as u16;
    let mut seen = vec![false; n];
    for seed in 0..n {
        if odd[seed] == 0 || seen[seed] || far[seed] as usize > band {
            continue;
        }
        let mut piece = vec![seed];
        seen[seed] = true;
        let mut reach = 0;
        let mut joined = false;
        let mut j = 0;
        while j < piece.len() {
            let i = piece[j];
            j += 1;
            reach = reach.max(far[i]);
            joined |= crosses(i);
            region.adjacent(i, |p| {
                if !seen[p] && odd[p] != 0 {
                    seen[p] = true;
                    piece.push(p);
                }
            });
        }
        if reach >= long && !joined {
            for p in piece {
                fixed[p] = 1;
            }
        }
    }
    field::propagate(&mut weights, &fixed, w, h, wall, SETTLED / 255., None);
    let against = (0..n)
        .filter(|&i| fixed[i] != 0 && member[i] == 0 && far[i] as usize <= edge_range)
        .count();
    let mixed = against as f64 > 0.05 * edges as f64;
    if mixed {
        for i in 0..n {
            if member[i] == 0 {
                weights[i] = 0.;
                if region.used[i] != 0 && far[i] > 2 && !crosses(i) {
                    fixed[i] = 1;
                }
            }
        }
        field::propagate(&mut weights, &fixed, w, h, wall, SETTLED / 255., None);
    }
    let mut inside = 0;
    let mut holes = 0;
    for i in 0..n {
        if hole[i] == 0 {
            continue;
        }
        holes += 1;
        if f64::from(weights[i]) > if mixed { 0.9 } else { 0.5 } {
            weights[i] = 1.;
            inside += 1;
        } else {
            weights[i] = 0.;
        }
    }
    if inside == 0 || (mixed && (inside as f64) < 0.3 * f64::from(holes)) {
        return None;
    }
    if let Some(wall) = wall {
        field::propagate(&mut level, &levelled, w, h, Some(wall), SETTLED, None);
        for i in 0..n {
            if wall[i] == 0 || hole[i] == 0 {
                continue;
            }
            let x = i % w;
            let best = [
                (x > 0).then(|| i - 1),
                (x + 1 < w).then_some(i + 1),
                i.checked_sub(w),
                (i + w < n).then_some(i + w),
            ]
            .into_iter()
            .flatten()
            .filter(|&j| wall[j] == 0)
            .min_by(|&a, &b| level[a].total_cmp(&level[b]));
            if let Some(j) = best {
                level[i] = level[j];
                weights[i] = weights[j];
            }
        }
    }
    let mut cells = Vec::new();
    inside = 0;
    for i in 0..n {
        if hole[i] == 0 {
            continue;
        }
        let ink = lines.as_ref().map_or([0; 4], |p| p.over[i]);
        let base = if weights[i] > 0.5 {
            inside += 1;
            Some(phases.draw(&dot, i, level[i]).map(|v| byte(f64::from(v))))
        } else {
            None
        };
        if base.is_some() || ink[3] != 0 {
            cells.push(Cell {
                index: region.at(i),
                base,
                ink,
            });
        }
    }
    (inside != 0).then_some(Tone {
        whole: inside == holes,
        cells,
    })
}
