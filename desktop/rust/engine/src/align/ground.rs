//! Fit a generated patch to its context. Coarse translations are tested
//! independently. Ties use scan order so that repeated screen dots have
//! the same anchor across CPU counts, followed by a subpixel refinement.
use super::math::Mat;
use rayon::prelude::*;

struct Level {
    w: usize,
    h: usize,
    reference: Vec<f32>,
    picture: Vec<f32>,
    valid: Vec<u8>,
    count: usize,
}

#[derive(Clone, Copy)]
struct Sample {
    at: usize,
    t: f64,
}

fn axis(a: f64, b: f64, n: usize) -> Vec<Option<Sample>> {
    (0..n)
        .map(|p| {
            let v = a * p as f64 + b;
            if !(0. ..=(n - 1) as f64).contains(&v) {
                return None;
            }
            let at = (v as usize).min(n - 2);
            Some(Sample {
                at,
                t: v - at as f64,
            })
        })
        .collect()
}
impl Level {
    fn read(data: &mut &[u8], w: usize, h: usize, cap: usize) -> Option<Self> {
        if !(8..=cap).contains(&w) || !(8..=cap).contains(&h) {
            return None;
        }
        let size = w * h;
        let (raw, tail) = data.split_at_checked(size * 9)?;
        *data = tail;
        let (f, valid) = raw.split_at(size * 8);
        let (a, b) = f.split_at(size * 4);
        let floats = |src: &[u8]| {
            src.as_chunks::<4>()
                .0
                .iter()
                .map(|b| f32::from_le_bytes(*b))
                .collect::<Vec<_>>()
        };
        let picture = floats(b);
        let reference = floats(a);
        if picture
            .iter()
            .chain(&reference)
            .any(|&v| !v.is_finite() || !(0. ..=255.).contains(&v))
        {
            return None;
        }
        Some(Self {
            w,
            h,
            picture,
            reference,
            valid: valid.to_owned(),
            count: valid.iter().filter(|&&b| b != 0).count(),
        })
    }
    fn scaled(&self, [sx, sy, tx, ty]: [f64; 4]) -> Mat {
        let cx = (self.w - 1) as f64 * 0.5;
        let cy = (self.h - 1) as f64 * 0.5;
        [
            1. / sx,
            0.,
            cx - (cx + tx) / sx,
            0.,
            1. / sy,
            cy - (cy + ty) / sy,
            0.,
            0.,
            1.,
        ]
    }
    fn axes(&self, p: [f64; 4]) -> f64 {
        let m = self.scaled(p);
        self.error(&axis(m[0], m[2], self.w), &axis(m[4], m[5], self.h))
    }
    fn error(&self, xs: &[Option<Sample>], ys: &[Option<Sample>]) -> f64 {
        let mut sum = 0.;
        let mut count = 0usize;
        for (y, &sy) in ys.iter().enumerate() {
            let Some(Sample { at: j, t: dy }) = sy else {
                continue;
            };
            let row = j * self.w;
            let a = &self.picture[row..row + self.w];
            let b = &self.picture[row + self.w..row + 2 * self.w];
            let current = y * self.w;
            for (x, &sx) in xs.iter().enumerate() {
                let Some(Sample { at: i, t: dx }) = sx else {
                    continue;
                };
                if self.valid[current + x] == 0 {
                    continue;
                }
                let top = f64::from(a[i]) * (1. - dx) + f64::from(a[i + 1]) * dx;
                let bottom = f64::from(b[i]) * (1. - dx) + f64::from(b[i + 1]) * dx;
                let pixel = top * (1. - dy) + bottom * dy;
                sum += (pixel - f64::from(self.reference[current + x])).abs();
                count += 1;
            }
        }
        if count < 40 || (count as f64) < self.count as f64 * 0.6 {
            f64::INFINITY
        } else {
            sum / count as f64
        }
    }
    fn coarse(&self) -> Option<(f64, f64, f64)> {
        if self.count < 40 {
            return None;
        }
        let reach = (self.w.max(self.h) as f64 * 0.08).ceil() as i32;
        let side = (2 * reach + 1) as usize;
        let mut scales = Vec::with_capacity(11);
        let mut scale = 0.9;
        while scale <= 1.1001 {
            let mut xs = Vec::with_capacity(side);
            let mut ys = Vec::with_capacity(side);
            for t in -reach..=reach {
                let m = self.scaled([scale, scale, t as f64, t as f64]);
                xs.push(axis(m[0], m[2], self.w));
                ys.push(axis(m[4], m[5], self.h));
            }
            scales.push((scale, xs, ys));
            scale += 0.02;
        }
        // Keep the coordinates separate to evaluate the arithmetic in
        // exactly the same order as the scalar reference.
        let (error, order) = (0..scales.len() * side)
            .into_par_iter()
            .map(|i| {
                let (_, xs, ys) = &scales[i / side];
                let mut best = (f64::INFINITY, usize::MAX);
                for (x, columns) in xs.iter().enumerate() {
                    let e = self.error(columns, &ys[i % side]);
                    if e < best.0 {
                        best = (e, i * side + x);
                    }
                }
                best
            })
            .min_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)))?;
        if !error.is_finite() {
            return None;
        }
        let delta = |i: usize| (i % side) as f64 - reach as f64;
        Some((
            scales[order / (side * side)].0,
            delta(order),
            delta(order / side),
        ))
    }
    fn refine(&self, coarse: &Self) -> Option<Mat> {
        let (s, tx, ty) = coarse.coarse()?;
        let r = self.w as f64 / coarse.w as f64;
        let mut p = [s, s, tx * r, ty * r];
        let mut e = self.axes(p);
        let mut steps = [0.01, 0.01, r, r];
        for _ in 0..40 {
            if steps[2] <= 0.1 {
                break;
            }
            let mut better = false;
            for k in 0..4 {
                // A step to the right can change where the step to the
                // left starts. Preserve this sequential dependency.
                for sign in [1., -1.] {
                    let mut q = p;
                    q[k] += sign * steps[k];
                    let eq = self.axes(q);
                    if eq < e {
                        e = eq;
                        p = q;
                        better = true;
                    }
                }
            }
            if !better {
                steps.iter_mut().for_each(|v| *v *= 0.5);
            }
        }
        Some(self.scaled(p))
    }
}

/// Return the transform on the fine grid. A valid but empty search
/// result is distinct from a malformed or incomplete pair of images.
pub fn fit(mut data: &[u8], sizes: [usize; 4]) -> Option<Option<Mat>> {
    let [w, h, fw, fh] = sizes;
    let coarse = Level::read(&mut data, w, h, 96)?;
    let fine = Level::read(&mut data, fw, fh, 320)?;
    if !data.is_empty() {
        return None;
    }
    Some(fine.refine(&coarse))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sparse_and_invalid_grids() {
        let mut pixels = vec![0; 9 * 8 * 8 * 2];
        assert_eq!(fit(&pixels, [8; 4]), Some(None));
        pixels[0..4].copy_from_slice(&f32::NAN.to_le_bytes());
        assert_eq!(fit(&pixels, [8; 4]), None);
        assert_eq!(fit(&pixels, [usize::MAX; 4]), None);
        assert_eq!(fit(&pixels[..120], [8; 4]), None);
    }
    #[test]
    fn order_breaks_ties_on_constant_artwork() {
        let scope = |threads| {
            let pool = rayon::ThreadPoolBuilder::new()
                .num_threads(threads)
                .build()
                .unwrap();
            let mut pixels = vec![0; 9 * 24 * 24 * 2];
            for v in pixels.as_chunks_mut::<{ 9 * 24 * 24 }>().0 {
                v[8 * 24 * 24..].fill(1);
            }
            pool.install(|| fit(&pixels, [24; 4]).unwrap().unwrap())
        };
        let single = scope(1);
        assert_eq!(single, scope(4));
        assert_eq!(single[0], 1. / 0.9);
    }
}
