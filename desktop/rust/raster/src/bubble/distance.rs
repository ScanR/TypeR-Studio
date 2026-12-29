//! Exact Euclidean distance. For a binary mask the first pass needs only
//! two linear scans. A lower envelope of parabolas then solves each row.
//! Reuse a single four-byte surface instead of two full-size f64 grids.
#[derive(Default)]
pub(super) struct Transform {
    dist: Vec<f32>,
    stack: Vec<Parabola>,
}
struct Parabola {
    x: f64,
    height: f64,
    start: f64,
}
impl Transform {
    pub fn run(&mut self, w: usize, h: usize, seed: impl Fn(usize) -> bool) -> &[f32] {
        self.transform::<false>(w, h, seed)
    }
    pub fn squared(&mut self, w: usize, h: usize, seed: impl Fn(usize) -> bool) -> &[f32] {
        self.transform::<true>(w, h, seed)
    }
    fn transform<const SQUARED: bool>(
        &mut self,
        w: usize,
        h: usize,
        seed: impl Fn(usize) -> bool,
    ) -> &[f32] {
        let d = &mut self.dist;
        let n = w * h;
        d.resize(n, 0.);
        for (x, v) in d.iter_mut().take(w).enumerate() {
            *v = if seed(x) { 0. } else { f32::INFINITY };
        }
        for i in w..n {
            d[i] = if seed(i) { 0. } else { d[i - w] + 1. };
        }
        for i in (0..n - w).rev() {
            d[i] = d[i].min(d[i + w] + 1.);
        }
        let stack = &mut self.stack;
        for row in d.chunks_exact_mut(w) {
            stack.clear();
            for (x, &dy) in row.iter().enumerate() {
                if !dy.is_finite() {
                    continue;
                }
                let (x, dy) = (x as f64, dy as f64);
                let height = if SQUARED {
                    f64::from((dy * dy) as f32)
                } else {
                    dy * dy
                };
                let mut start = f64::NEG_INFINITY;
                while let Some(prev) = stack.last() {
                    start =
                        (height + x * x - (prev.height + prev.x * prev.x)) / (2. * (x - prev.x));
                    if start > prev.start {
                        break;
                    }
                    stack.pop();
                }
                stack.push(Parabola { x, height, start });
            }
            if stack.is_empty() {
                row.fill(if SQUARED { 1e20 } else { 1e10 });
                continue;
            }
            let mut k = 0;
            for (x, v) in row.iter_mut().enumerate() {
                let x = x as f64;
                while k + 1 < stack.len() && stack[k + 1].start < x {
                    k += 1;
                }
                let dx = x - stack[k].x;
                let d = dx * dx + stack[k].height;
                *v = if SQUARED { d } else { d.sqrt() } as f32;
            }
        }
        d
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_for_every_small_mask() {
        let mut t = Transform::default();
        for (w, h) in [(1usize, 10), (10, 1), (3, 4), (4, 3)] {
            for bits in 0..1 << (w * h) {
                let seed = |p: usize| bits & (1 << p) != 0;
                let distances = t.run(w, h, seed);
                for (i, d) in distances.iter().enumerate() {
                    let best = (0..w * h)
                        .filter(|&j| seed(j))
                        .map(|j| (i % w).abs_diff(j % w).pow(2) + (i / w).abs_diff(j / w).pow(2))
                        .min();
                    assert_eq!(*d, best.map_or(1e10, |v| (v as f64).sqrt() as f32));
                }
            }
        }
    }
}
