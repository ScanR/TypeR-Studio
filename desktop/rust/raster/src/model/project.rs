//! Decode the two segmentation heads. Prototype cells are accumulated
//! in the model's channel order, with exactly one f32 rounding per add.
//! Only the portion visible inside the candidate's padded box is projected.
use super::{Frame, Region, Tile};
const MAX_MASKS: usize = 64 * 1024 * 1024;
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct Candidate {
    pub index: usize,
    pub class: usize,
    pub score: f64,
    pub left: f64,
    pub right: f64,
    pub top: f64,
    pub bottom: f64,
    pub area: f64,
}
impl Candidate {
    fn conflicts(&self, b: &Self) -> bool {
        let w = self.right.min(b.right) - self.left.max(b.left);
        let h = self.bottom.min(b.bottom) - self.top.max(b.top);
        w > 0. && h > 0. && w * h > 0.7 * (self.area + b.area - w * h)
    }
}
pub(super) struct Detections<'a> {
    values: &'a [f32],
    n: usize,
    features: usize,
    channels: usize,
    prototype: &'a [f32],
    pw: usize,
    ph: usize,
}
impl<'a> Detections<'a> {
    pub fn from(
        data: &'a [f32],
        n: usize,
        classes: usize,
        channels: usize,
        pw: usize,
        ph: usize,
    ) -> Option<Self> {
        if !(1..=65536).contains(&n)
            || !(1..=10).contains(&classes)
            || !(1..=128).contains(&channels)
            || !(1..=1024).contains(&pw)
            || !(1..=1024).contains(&ph)
        {
            return None;
        }
        let features = 4 + classes;
        let size = (features + channels) * n;
        if data.len() != size + channels * pw * ph {
            return None;
        }
        let (values, prototype) = data.split_at(size);
        Some(Self {
            values,
            n,
            features,
            channels,
            prototype,
            pw,
            ph,
        })
    }
    fn select(&self, threshold: f64) -> Vec<Candidate> {
        let n = self.n;
        let v = self.values;
        let mut candidates = Vec::new();
        for i in 0..n {
            let mut score = v[4 * n + i];
            let mut class = 0;
            for k in 5..self.features {
                if v[k * n + i] > score {
                    score = v[k * n + i];
                    class = k - 4;
                }
            }
            if !score.is_finite() || f64::from(score) < threshold {
                continue;
            }
            let [x, y, w, h] = [i, n + i, 2 * n + i, 3 * n + i].map(|j| f64::from(v[j]));
            if ![x, y, w, h].iter().all(|q| q.is_finite()) {
                continue;
            }
            candidates.push(Candidate {
                index: i,
                class,
                score: f64::from(score),
                left: x - w * 0.5,
                right: x + w * 0.5,
                top: y - h * 0.5,
                bottom: y + h * 0.5,
                area: w * h,
            });
        }
        // Stable ties are significant, especially for identical score maps.
        candidates.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        let mut kept = Vec::with_capacity(candidates.len().min(300));
        for candidate in candidates {
            if !kept.iter().any(|b| candidate.conflicts(b)) {
                kept.push(candidate);
            }
            if kept.len() == 300 {
                break;
            }
        }
        kept
    }
    fn project(&self, hit: Candidate, tile: Tile, cells: &mut Vec<f32>) -> Grid {
        let edge = |v: f64, span: usize, size: usize, offset: f64| {
            (((v * span as f64 / size as f64).floor() + offset) as usize).min(span)
        };
        let x = edge(hit.left, self.pw, tile.iw, -3.);
        let y = edge(hit.top, self.ph, tile.ih, -3.);
        let w = edge(hit.right, self.pw, tile.iw, 5.).saturating_sub(x);
        let h = edge(hit.bottom, self.ph, tile.ih, 5.).saturating_sub(y);
        cells.clear();
        cells.resize(w * h, 0.);
        if w > 0 && h > 0 {
            for c in 0..self.channels {
                let weight = f64::from(self.values[(self.features + c) * self.n + hit.index]);
                let base = (c * self.ph + y) * self.pw + x;
                for (j, row) in cells.chunks_exact_mut(w).enumerate() {
                    let from = base + j * self.pw;
                    for (dst, src) in row.iter_mut().zip(&self.prototype[from..from + w]) {
                        *dst = (f64::from(*dst) + weight * f64::from(*src)) as f32;
                    }
                }
            }
        }
        Grid { x, y, w, h }
    }
}
#[derive(Clone, Copy)]
pub(super) struct Grid {
    pub x: usize,
    pub y: usize,
    pub w: usize,
    pub h: usize,
}
#[derive(Clone, Copy, Default)]
pub(super) struct Sample {
    lo: usize,
    hi: usize,
    f: f64,
}
impl Sample {
    fn at(index: usize, scale: f64, pad: f64, size: usize, offset: usize, count: usize) -> Self {
        let input = size as f64;
        let c = (((index as f64 + 0.5) * scale + pad) * (input / 4.) / input - 0.5 - offset as f64)
            .clamp(0., (count - 1) as f64);
        Self {
            lo: c.floor() as usize,
            hi: c.ceil() as usize,
            f: c - c.floor(),
        }
    }
    #[inline]
    fn value(self, row: &[f32]) -> f64 {
        f64::from(row[self.lo]) * (1. - self.f) + f64::from(row[self.hi]) * self.f
    }
}

impl Frame {
    pub(super) fn emit(
        &mut self,
        hit: Candidate,
        grid: Grid,
        tile: Tile,
        cells: &[f32],
    ) -> Option<()> {
        if grid.w == 0 || grid.h == 0 {
            return Some(());
        }
        if grid.w.checked_mul(grid.h)? != cells.len() {
            return None;
        }
        let boundary = |v: f64, pad: f64, scale: f64, end: usize| {
            (((v - pad) / scale).round() as usize).min(end)
        };
        let l = boundary(hit.left, tile.px, tile.sx, tile.w);
        let t = boundary(hit.top, tile.py, tile.sy, tile.h);
        let r = boundary(hit.right, tile.px, tile.sx, tile.w);
        let b = boundary(hit.bottom, tile.py, tile.sy, tile.h);
        if r <= l || b <= t {
            return Some(());
        }
        let start = if self.separate {
            let length = (r - l) * (b - t);
            let off = self.bytes.len();
            if off + length > MAX_MASKS {
                return None;
            }
            self.bytes.resize(off + length, 0);
            self.regions.push(Region {
                left: l,
                top: t,
                right: r,
                bottom: b,
                class: hit.class,
                score: hit.score,
                clipped: l <= 2 || t <= 2 || r + 2 >= tile.w || b + 2 >= tile.h,
                offset: off,
            });
            off
        } else {
            0
        };
        self.samples.clear();
        self.samples
            .extend((l..r).map(|u| Sample::at(u, tile.sx, tile.px, tile.iw, grid.x, grid.w)));
        // Each low-resolution row contributes to several scanlines.
        // Cache its horizontal interpolation in f64. The last mix still
        // rounds in exactly the same order, even right on the zero contour.
        let width = r - l;
        let mut source = [usize::MAX; 2];
        for v in t..b {
            let y = Sample::at(v, tile.sy, tile.py, tile.ih, grid.y, grid.h);
            // The neighbours are either equal or consecutive.
            for j in [y.lo, y.hi] {
                let key = j & 1;
                if source[key] != j {
                    let row = &cells[j * grid.w..(j + 1) * grid.w];
                    let values = &mut self.rows[key];
                    values.clear();
                    values.extend(self.samples.iter().map(|s| s.value(row)));
                    source[key] = j;
                }
            }
            let above = &self.rows[y.lo & 1];
            let below = &self.rows[y.hi & 1];
            let row = if self.separate {
                start + (v - t) * width
            } else {
                v * tile.w + l
            };
            let out = &mut self.bytes[row..row + width];
            let (f, g) = (1. - y.f, y.f);
            if self.separate {
                for (p, (&a, &b)) in out.iter_mut().zip(above.iter().zip(below)) {
                    *p = u8::from(a * f + b * g > 0.);
                }
            } else {
                for (p, (&a, &b)) in out.iter_mut().zip(above.iter().zip(below)) {
                    if a * f + b * g > 0. {
                        *p = 1;
                    }
                }
            }
        }
        Some(())
    }
    pub(super) fn local(
        &mut self,
        det: Detections<'_>,
        threshold: f64,
        tile: Tile,
    ) -> Option<usize> {
        if !self.separate && self.bytes.len() != tile.w * tile.h {
            return None;
        }
        let boxes = det.select(threshold);
        let mut cells = Vec::new();
        let mut effort = 0;
        for &hit in &boxes {
            let grid = det.project(hit, tile, &mut cells);
            effort += cells.len() * det.channels;
            if effort > 256 * 1024 * 1024 {
                return None;
            }
            self.emit(hit, grid, tile, &cells)?;
        }
        Some(boxes.len())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stable_and_cross_class_suppression() {
        let mut v = vec![0.; 7 * 4 + 10 * 10];
        v[..24].copy_from_slice(&[
            1., 10., 1., 2., 12., 11., 12., 32., 7., 5., 7., 6., 8., 1., 8., 8., 0.6, 0.6, 0.7,
            0.249, 0.6, 0.3, 0.6, 0.25,
        ]);
        let d = Detections::from(&v, 4, 2, 1, 10, 10).unwrap();
        let kept = d.select(0.25);
        assert_eq!(kept.iter().map(|b| b.index).collect::<Vec<_>>(), [2, 1, 3]);
        assert_eq!(kept[2].class, 1);
        assert!(Detections::from(&v[..v.len() - 1], 4, 2, 1, 10, 10).is_none());
    }
}
