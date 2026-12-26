//! Distance to the nearest sampled colour. For many samples, build the
//! lower envelope of squared distances once per scan line. A query then
//! advances a single cursor regardless of how many droppers were used.
#[derive(Clone, Copy, Debug, Default)]
struct RowPoint {
    x: f64,
    vertical: f64,
    start: f64,
}

#[derive(Default)]
pub(super) struct Local {
    line: Vec<RowPoint>,
    cursor: usize,
}

impl Local {
    pub(super) fn sweep(&mut self, points: &[[f64; 2]], y: f64, radius: f64) {
        self.line.clear();
        self.cursor = 0;
        for &[x, py] in points {
            let d = (y - py).abs();
            if d > radius {
                continue;
            }
            let vertical = d * d;
            let mut start = f64::NEG_INFINITY;
            while let Some(left) = self.line.last() {
                if left.x == x {
                    if vertical >= left.vertical {
                        start = f64::INFINITY;
                        break;
                    }
                    self.line.pop();
                    continue;
                }
                start = 0.5 * ((vertical - left.vertical) / (x - left.x) + x + left.x);
                if start > left.start {
                    break;
                }
                self.line.pop();
                start = f64::NEG_INFINITY;
            }
            if start.is_finite() || start < 0. {
                self.line.push(RowPoint { x, vertical, start });
            }
        }
    }
    #[inline]
    pub(super) fn distance(&mut self, x: f64) -> f64 {
        if self.line.is_empty() {
            return f64::INFINITY;
        }
        while self.cursor + 1 < self.line.len() && self.line[self.cursor + 1].start <= x {
            self.cursor += 1;
        }
        let p = self.line[self.cursor];
        (x - p.x) * (x - p.x) + p.vertical
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn nearest_sample_matches_an_exhaustive_search() {
        let mut line = Local::default();
        let mut points: Vec<_> = (0..200)
            .map(|i| {
                [
                    f64::from((i * 43) % 59) * 2.5 - 2.,
                    f64::from((357 * i) % 103) * 1.3,
                ]
            })
            .collect();
        points.sort_by(|a, b| a[0].total_cmp(&b[0]));
        for y in 0..184 {
            let y = f64::from(y);
            line.sweep(&points, y, 16.);
            for x in 0..210 {
                let x = f64::from(x);
                let d = points
                    .iter()
                    .map(|&[a, b]| (x - a) * (x - a) + (y - b) * (y - b))
                    .fold(256., f64::min);
                assert_eq!(line.distance(x).min(256.), d);
            }
        }
    }
}
