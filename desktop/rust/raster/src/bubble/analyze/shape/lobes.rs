//! Repeat lobes between adjacent valleys in the resized perimeter. Preserve
//! the original junctions where a tail begins or ends.
use super::{MAX, Map, Point, Shape, Stroke, Tail, cos, hypot, path, sin};
struct Strip {
    points: Vec<Point>,
    cum: Vec<f64>,
    length: f64,
}
impl Strip {
    fn at(&self, s: f64) -> (Point, f64) {
        let s = s.clamp(0., self.length);
        let last = self.points.len() - 1;
        let hi = self.cum.partition_point(|&v| v <= s).clamp(1, last);
        let lo = hi - 1;
        let t = (s - self.cum[lo]) / (self.cum[hi] - self.cum[lo]).max(1e-9);
        let p = std::array::from_fn(|c| {
            self.points[lo][c] + (self.points[hi][c] - self.points[lo][c]) * t
        });
        let a = self.points[lo.saturating_sub(3)];
        let b = self.points[(hi + 3).min(last)];
        (p, path::angle(a, b))
    }
}
#[inline]
fn orient(point: Point, base: Point, old: f64, (p, a): (Point, f64), scale: f64) -> Point {
    let dx = point[0] - base[0];
    let dy = point[1] - base[1];
    let (c, s) = (cos(old), sin(old));
    let along = (dx * c + dy * s) * scale;
    let across = dx * s - dy * c;
    let (c, s) = (cos(a), sin(a));
    [p[0] + along * c + across * s, p[1] + along * s - across * c]
}
impl Shape<'_> {
    pub fn repeat(&self, map: &Map, tail: Option<&Tail>, stroke: &mut Stroke) -> Option<()> {
        let n = self.n;
        let start = tail.map_or(self.valleys[0] as usize, |t| (t.start + t.length) % n);
        if start >= n {
            return None;
        }
        let length = tail.map_or(n, |t| n - t.length);
        let along = |k: usize| (start + k) % n;
        let mut next = Vec::<Point>::with_capacity(length + 1);
        let mut old = vec![0.];
        let mut cum = vec![0.];
        for k in 0..=length {
            let i = along(k.min(length - usize::from(tail.is_some())));
            let p = map.point(self.base[i]);
            if k > 0 {
                let [x, y] = next[k - 1];
                cum.push(cum[k - 1] + hypot(p[0] - x, p[1] - y));
                let a = self.base[along(k - 1)];
                let b = self.base[along(k)];
                old.push(old[k - 1] + hypot(b[0] - a[0], b[1] - a[1]));
            }
            next.push(p);
        }
        let total = *cum.last()?;
        if !total.is_finite() {
            return None;
        }
        let strip = Strip {
            points: next,
            cum,
            length: total,
        };
        let mut marks = vec![0, length];
        for &v in self.valleys {
            if !(0.0..n as f64).contains(&v) {
                return None;
            }
            let k = (v as usize + n - start) % n;
            if k < length {
                marks.push(k);
            }
        }
        marks.sort_unstable();
        marks.dedup();
        let segs: Vec<(usize, usize)> = marks.windows(2).map(|p| (p[0], p[1])).collect();
        let mut repeat = segs.as_slice();
        let mut first = None;
        let mut last = None;
        if tail.is_some() {
            if let Some((head, others)) = repeat.split_first() {
                first = Some(*head);
                repeat = others;
            }
            if let Some((end, others)) = repeat.split_last() {
                last = Some(*end);
                repeat = others;
            }
        }
        let count = if repeat.is_empty() {
            0
        } else {
            (repeat.len() as f64 * (total / old[length].max(1.)))
                .round()
                .max(1.) as usize
        };
        if count > MAX {
            return None;
        }
        let sequence = first
            .into_iter()
            .chain(
                (0..count)
                    .map(|k| repeat[(k as u64 * repeat.len() as u64 / count as u64) as usize]),
            )
            .chain(last);
        let measure = |(a, b)| old[b] - old[a];
        let mut laid = sequence.clone().map(measure).sum::<f64>();
        if laid == 0. {
            laid = repeat.iter().copied().map(measure).sum();
        }
        let scale = total / if laid == 0. { 1. } else { laid };
        let mut s0 = 0.;
        for (start, end) in sequence {
            if stroke.xy.len() + end - start > MAX {
                return None;
            }
            let mid = (start + end).div_ceil(2);
            let im = along(mid);
            let middle = strip.at(s0 + (old[mid] - old[start]) * scale);
            let span = (end - start) as f64;
            for k in start..end {
                let i = along(k);
                let here = strip.at(s0 + (old[k] - old[start]) * scale);
                let p = self.points[i];
                let flexible = orient(p, self.base[i], self.angles[i], here, 1.);
                let rigid = orient(p, self.base[im], self.angles[im], middle, scale);
                let t = (k - start) as f64 / span;
                let u = (t.min(1. - t) / 0.22).clamp(0., 1.);
                let whole = u * u * (3. - 2. * u);
                stroke.push(
                    std::array::from_fn(|c| flexible[c] + (rigid[c] - flexible[c]) * whole),
                    i,
                );
            }
            s0 += measure((start, end)) * scale;
        }
        Some(())
    }
}
