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
struct Scores<'a> {
    rows: &'a [f32],
    n: usize,
    features: usize,
}
impl<'a> Scores<'a> {
    fn new(data: &'a [f32], [n, classes, channels, pw, ph]: [usize; 5]) -> Option<Self> {
        if !(1..=65536).contains(&n)
            || !(1..=10).contains(&classes)
            || !(1..=128).contains(&channels)
            || !(1..=1024).contains(&pw)
            || !(1..=1024).contains(&ph)
        {
            return None;
        }
        let features = 4 + classes;
        Some(Self {
            rows: data.get(..n * features)?,
            n,
            features,
        })
    }
    fn select(&self, threshold: f64) -> Vec<Candidate> {
        let n = self.n;
        let v = self.rows;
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
}
// A full tensor is still accepted from older editors and serves as a
// fallback when the selected boxes cover too many prototype cells.
pub(super) struct Detections<'a> {
    scores: Scores<'a>,
    weights: &'a [f32],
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
        let scores = Scores::new(data, [n, classes, channels, pw, ph])?;
        let size = scores.rows.len() + channels * n;
        if data.len() != size + channels * pw * ph {
            return None;
        }
        let (values, prototype) = data.split_at(size);
        Some(Self {
            weights: &values[scores.rows.len()..],
            scores,
            channels,
            prototype,
            pw,
            ph,
        })
    }
    fn project(&self, hit: Candidate, tile: Tile, cells: &mut Vec<f32>) -> Grid {
        let grid = Grid::for_box(hit, tile, self.pw, self.ph);
        let Grid { w, h, .. } = grid;
        cells.clear();
        cells.resize(w * h, 0.);
        for c in 0..self.channels {
            grid.add(
                cells,
                &self.prototype[c * self.pw * self.ph..],
                self.pw,
                self.weights[c * self.scores.n + hit.index],
            );
        }
        grid
    }
}
#[derive(Clone, Copy)]
pub(super) struct Grid {
    pub x: usize,
    pub y: usize,
    pub w: usize,
    pub h: usize,
}

impl Grid {
    fn for_box(hit: Candidate, tile: Tile, pw: usize, ph: usize) -> Self {
        let edge = |v: f64, span: usize, size: usize, offset: f64| {
            (((v * span as f64 / size as f64).floor() + offset) as usize).min(span)
        };
        let x = edge(hit.left, pw, tile.iw, -3.);
        let y = edge(hit.top, ph, tile.ih, -3.);
        let w = edge(hit.right, pw, tile.iw, 5.).saturating_sub(x);
        let h = edge(hit.bottom, ph, tile.ih, 5.).saturating_sub(y);

        Self { x, y, w, h }
    }
    fn add(self, cells: &mut [f32], plane: &[f32], pw: usize, weight: f32) {
        if self.w == 0 {
            return;
        }
        let weight = f64::from(weight);
        let start = self.y * pw + self.x;
        for (j, row) in cells.chunks_exact_mut(self.w).enumerate() {
            let from = start + j * pw;
            for (dst, src) in row.iter_mut().zip(&plane[from..from + self.w]) {
                *dst = (f64::from(*dst) + weight * f64::from(*src)) as f32;
            }
        }
    }
}

// One working set for all retained boxes. Stream channels in order and
// reuse the same input area rather than keeping every plane in Wasm.
struct Patch {
    hit: Candidate,
    grid: Grid,
    at: usize,
}
struct Batch {
    remaining: usize,
    n: usize,
    pw: usize,
    ph: usize,
    tile: Tile,
    separate: bool,
}
#[derive(Default)]
pub(super) struct Projection {
    patches: Vec<Patch>,
    cells: Vec<f32>,
    batch: Option<Batch>,
}
impl Projection {
    pub fn begin(
        &mut self,
        values: &[f32],
        shape: [usize; 5],
        threshold: f64,
        tile: Option<Tile>,
    ) -> Option<usize> {
        self.batch = None;
        self.patches.clear();
        let tile = tile?;
        let scores = Scores::new(values, shape)?;
        let [n, classes, channels, pw, ph] = shape;
        let mut size = 0;
        for hit in scores.select(threshold) {
            let grid = Grid::for_box(hit, tile, pw, ph);
            self.patches.push(Patch {
                hit,
                grid,
                at: size,
            });
            size += grid.w * grid.h;
            // Do not turn a pathological stack of overlapping detections
            // into a large permanent allocation. The whole-tensor path
            // processes those one at a time with its existing work limit.
            if size > 1024 * 1024 {
                return None;
            }
        }
        if self.patches.is_empty() {
            return Some(0);
        }
        self.cells.clear();
        self.cells.resize(size, 0.);
        self.batch = Some(Batch {
            remaining: channels,
            n,
            pw,
            ph,
            tile,
            separate: classes > 1,
        });
        Some(self.patches.len())
    }
    pub fn apply(&mut self, values: &[f32]) -> Option<()> {
        // Any malformed or incomplete batch invalidates the current run.
        let mut batch = self.batch.take()?;
        if batch.remaining == 0 {
            return None;
        }
        let n = batch.n;
        let data = values.get(..n + batch.pw * batch.ph)?;
        let (weights, plane) = data.split_at(n);
        for patch in &self.patches {
            let end = patch.at + patch.grid.w * patch.grid.h;
            let cells = &mut self.cells[patch.at..end];
            patch
                .grid
                .add(cells, plane, batch.pw, weights[patch.hit.index]);
        }
        batch.remaining -= 1;
        self.batch = Some(batch);
        Some(())
    }
    pub fn finish(&mut self, frame: &mut Frame) -> Option<usize> {
        let batch = self.batch.take()?;
        if batch.remaining != 0 {
            return None;
        }
        frame.separate = batch.separate;
        frame.regions.clear();
        if batch.separate {
            frame.bytes.clear();
        } else if frame.bytes.len() != batch.tile.w * batch.tile.h {
            return None;
        }
        for patch in &self.patches {
            let end = patch.at + patch.grid.w * patch.grid.h;
            frame.emit(
                patch.hit,
                patch.grid,
                batch.tile,
                &self.cells[patch.at..end],
            )?;
        }
        Some(self.patches.len())
    }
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
        let boxes = det.scores.select(threshold);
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
    fn reject_incomplete_or_excess_planes_without_touching_the_mask() {
        let tile = Tile::checked([8., 8., 8., 8., 1., 1., 0., 0.]).unwrap();
        let data = [4., 4., 8., 8., 1.];
        let shape = [1, 1, 2, 2, 2];
        let mut projection = Projection::default();
        let mut frame = Frame {
            bytes: vec![37; 64],
            ..Frame::default()
        };
        let channel = [1., 1., 1., 1., 1.];
        let start =
            |p: &mut Projection| assert_eq!(p.begin(&data, shape, 0.3, Some(tile)), Some(1));
        start(&mut projection);
        projection.apply(&channel).unwrap();
        assert_eq!(projection.finish(&mut frame), None);
        assert!(projection.apply(&channel).is_none());
        start(&mut projection);
        assert!(projection.apply(&channel[..4]).is_none());
        assert!(projection.apply(&channel).is_none());
        start(&mut projection);
        projection.apply(&channel).unwrap();
        projection.apply(&channel).unwrap();
        assert!(projection.apply(&channel).is_none());
        assert_eq!(projection.finish(&mut frame), None);
        assert_eq!(frame.bytes, [37; 64]);
        start(&mut projection);
        assert_eq!(projection.begin(&data, shape, 1.1, Some(tile)), Some(0));
        assert!(projection.apply(&channel).is_none());
        start(&mut projection);
        projection.apply(&channel).unwrap();
        projection.apply(&channel).unwrap();
        assert_eq!(projection.finish(&mut frame), Some(1));
        assert_eq!(frame.bytes, [1; 64]);
        assert_eq!(projection.finish(&mut frame), None);
    }

    #[test]
    fn crowded_prototypes_fall_back_before_reserving_cells() {
        let tile = Tile::checked([960., 960., 960., 960., 1., 1., 0., 0.]).unwrap();
        // Both boxes survive suppression, with more than 1M cells together.
        let data = [336., 624., 480., 480., 672., 672., 960., 960., 1., 1.];
        let mut projection = Projection::default();
        assert_eq!(
            projection.begin(&data, [2, 1, 1, 1024, 1024], 0.3, Some(tile)),
            None
        );
        assert!(projection.cells.is_empty());
        assert!(projection.batch.is_none());
        assert_eq!(
            projection.begin(&data, [2, 1, 1, 32, 32], 0.3, Some(tile)),
            Some(2)
        );
        assert!(projection.cells.len() <= 2048);
    }

    #[test]
    fn stable_and_cross_class_suppression() {
        let mut v = vec![0.; 7 * 4 + 10 * 10];
        v[..24].copy_from_slice(&[
            1., 10., 1., 2., 12., 11., 12., 32., 7., 5., 7., 6., 8., 1., 8., 8., 0.6, 0.6, 0.7,
            0.249, 0.6, 0.3, 0.6, 0.25,
        ]);
        let d = Detections::from(&v, 4, 2, 1, 10, 10).unwrap();
        let kept = d.scores.select(0.25);
        assert_eq!(kept.iter().map(|b| b.index).collect::<Vec<_>>(), [2, 1, 3]);
        assert_eq!(kept[2].class, 1);
        assert!(Detections::from(&v[..v.len() - 1], 4, 2, 1, 10, 10).is_none());
    }
}
