//! Subpixel refinement by maximizing enhanced correlation on up to four
//! resolutions. The weighted sums are evaluated in scan order to avoid
//! changing the chosen iteration on nearly identical pages.
use super::{Item, Kind, Kind::*, Point, image::Gray, math::*};
use std::borrow::Cow;

pub(super) struct Level {
    img: Gray,
    gx: Vec<f32>,
    gy: Vec<f32>,
    sx: f64,
    sy: f64,
}
pub(super) fn ladder(img: &Gray, [w, h]: Size) -> Vec<Level> {
    let mut list = Vec::new();
    let mut step = Cow::Borrowed(img);
    loop {
        let smooth = step.smooth(1.);
        let (gx, gy) = smooth.gradients();
        list.push(Level {
            img: smooth,
            gx,
            gy,
            sx: step.w as f64 / w as f64,
            sy: step.h as f64 / h as f64,
        });
        if step.w.min(step.h) < 300 || list.len() >= 4 {
            break;
        }
        step = Cow::Owned(
            step.resized([step.w.div_ceil(2), step.h.div_ceil(2)])
                .into_owned(),
        );
    }
    list
}
struct Frame {
    k: f64,
    reference: Point,
    moving: Point,
}
struct Quality {
    rho: f64,
    delta: Option<Vector>,
}

impl Frame {
    fn step<const N: usize>(&self, target: &Level, image: &Level, q: &Mat) -> Option<Quality> {
        let mut h = [[0.; 8]; 8];
        let mut sg = [0.; 8];
        let mut sgt = sg;
        let mut sgi = sg;
        let mut count = 0.;
        let mut st = 0.;
        let mut si = 0.;
        let mut stt = 0.;
        let mut sii = 0.;
        let mut sti = 0.;
        let [w, hgt] = target.img.size();
        let [iw, ih] = image.img.size();
        let k = self.k;
        let kx = image.sx * k;
        let ky = image.sy * k;
        for y in 0..hgt {
            let v = ((y as f64 + 0.5) / target.sy - 0.5 - self.reference.1) / k;
            for x in 0..w {
                let at = y * w + x;
                if target.img.v[at] == 0 {
                    continue;
                }
                let u = ((x as f64 + 0.5) / target.sx - 0.5 - self.reference.0) / k;
                let depth = q[6] * u + q[7] * v + q[8];
                let up = (q[0] * u + q[1] * v + q[2]) / depth;
                let vp = (q[3] * u + q[4] * v + q[5]) / depth;
                let xi = (up * k + self.moving.0 + 0.5) * image.sx - 0.5;
                let yi = (vp * k + self.moving.1 + 0.5) * image.sy - 0.5;
                if !(xi >= 0. && yi >= 0. && xi < (iw - 1) as f64 && yi < (ih - 1) as f64) {
                    continue;
                }
                let ix = xi as usize;
                let iy = yi as usize;
                let base = iy * iw + ix;
                let valid = &image.img.v[base..];
                if valid[0] & valid[1] & valid[iw] & valid[iw + 1] == 0 {
                    continue;
                }
                let fx = xi - ix as f64;
                let fy = yi - iy as f64;
                let weights = [
                    (1. - fx) * (1. - fy),
                    fx * (1. - fy),
                    (1. - fx) * fy,
                    fx * fy,
                ];
                let interp = |values: &[f32]| {
                    let p = &values[base..];
                    f64::from(p[0]) * weights[0]
                        + f64::from(p[1]) * weights[1]
                        + f64::from(p[iw]) * weights[2]
                        + f64::from(p[iw + 1]) * weights[3]
                };
                let iv = interp(&image.img.d);
                let tv = f64::from(target.img.d[at]);
                count += 1.;
                st += tv;
                si += iv;
                stt += tv * tv;
                sii += iv * iv;
                sti += tv * iv;
                if N == 0 {
                    continue;
                }
                let dx = interp(&image.gx) * kx;
                let dy = interp(&image.gy) * ky;
                let g = match N {
                    2 => [dx, dy, 0., 0., 0., 0., 0., 0.],
                    4 => [dx * u + dy * v, -dx * v + dy * u, dx, dy, 0., 0., 0., 0.],
                    6 => [dx * u, dx * v, dx, dy * u, dy * v, dy, 0., 0.],
                    _ => {
                        let inv = 1. / depth;
                        let along = -(dx * up + dy * vp) * inv;
                        [
                            dx * u * inv,
                            dx * v * inv,
                            dx * inv,
                            dy * u * inv,
                            dy * v * inv,
                            dy * inv,
                            along * u,
                            along * v,
                        ]
                    }
                };
                for a in 0..N {
                    let ga = g[a];
                    sg[a] += ga;
                    sgt[a] += ga * tv;
                    sgi[a] += ga * iv;
                    for b in a..N {
                        h[a][b] += ga * g[b];
                    }
                }
            }
        }
        if count < 400. {
            return None;
        }
        let mt = st / count;
        let mi = si / count;
        let corr = sti - count * mt * mi;
        let t2 = stt - count * mt * mt;
        let i2 = sii - count * mi * mi;
        if t2 <= 1e-9 || i2 <= 1e-9 {
            return None;
        }
        let mut score = Quality {
            rho: corr / (t2 * i2).sqrt(),
            delta: None,
        };
        if N == 0 {
            return Some(score);
        }
        let mut ip = [0.; 8];
        let mut tp = ip;
        for a in 0..N {
            let (prior, rows) = h.split_at_mut(a);
            for (dst, src) in rows[0][..a].iter_mut().zip(prior) {
                *dst = src[a];
            }
            ip[a] = sgi[a] - mi * sg[a];
            tp[a] = sgt[a] - mt * sg[a];
        }
        if let Some(inv) = solve(h, ip, N) {
            let mut ip_dot = 0.;
            let mut tp_dot = 0.;
            for a in 0..N {
                ip_dot += ip[a] * inv[a];
                tp_dot += tp[a] * inv[a];
            }
            if corr > tp_dot {
                let lambda = (i2 - ip_dot) / (corr - tp_dot);
                let mut ep = [0.; 8];
                for a in 0..N {
                    ep[a] = lambda * tp[a] - ip[a];
                }
                score.delta = solve(h, ep, N);
            }
        }
        Some(score)
    }
}
fn family(q: Mat, kind: Kind) -> Mat {
    let h = normalize(q);
    match kind {
        Shift => translate(h[2], h[5]),
        Similarity => {
            let a = (h[0] + h[4]) * 0.5;
            let b = (h[3] - h[1]) * 0.5;
            [a, -b, h[2], b, a, h[5], 0., 0., 1.]
        }
        Affine => [h[0], h[1], h[2], h[3], h[4], h[5], 0., 0., 1.],
        Projective => h,
    }
}
fn stepped(mut q: Mat, delta: Vector, kind: Kind) -> Mat {
    match kind {
        Shift => {
            q[2] += delta[0];
            q[5] += delta[1];
        }
        Similarity => {
            q[0] += delta[0];
            q[4] += delta[0];
            q[3] += delta[1];
            q[1] -= delta[1];
            q[2] += delta[2];
            q[5] += delta[3];
        }
        _ => {
            for i in 0..kind.need() * 2 {
                q[i] += delta[i];
            }
        }
    }
    family(q, kind)
}
pub(super) fn refine(target: &Item, moving: &Item, initial: Mat, kind: Kind) -> Option<Mat> {
    let center = |[w, h]: Size| Point((w - 1) as f64 / 2., (h - 1) as f64 / 2.);
    let k = target.full[0].max(target.full[1]) as f64 / 2.;
    let frame = Frame {
        k,
        reference: center(target.full),
        moving: center(moving.full),
    };
    let axes = |Point(x, y): Point| [1. / k, 0., -x / k, 0., 1. / k, -y / k, 0., 0., 1.];
    let nt = axes(frame.reference);
    let ni = axes(frame.moving);
    let mut q = family(normalize(mul(ni, mul(initial, inverse(nt)?))), kind);
    let (a, b) = rayon::join(|| target.ladder(), || moving.ladder());
    let before = frame.step::<0>(&a[0], &b[0], &q)?.rho;
    let unit = [
        Point(-1., -1.),
        Point(1., -1.),
        Point(1., 1.),
        Point(-1., 1.),
    ];
    for i in (0..a.len().min(b.len())).rev() {
        let (t, m) = (&a[i], &b[i]);
        let mut best = f64::NEG_INFINITY;
        let mut best_q = q;
        for _ in 0..if i == 0 { 15 } else { 40 } {
            let value = match kind {
                Shift => frame.step::<2>(t, m, &q),
                Similarity => frame.step::<4>(t, m, &q),
                Affine => frame.step::<6>(t, m, &q),
                Projective => frame.step::<8>(t, m, &q),
            };
            let Some(look) = value else {
                break;
            };
            if look.rho < best - 1e-4 {
                break;
            }
            if look.rho > best {
                best = look.rho;
                best_q = q;
            }
            let Some(delta) = look.delta else {
                break;
            };
            let next = stepped(q, delta, kind);
            if !next.iter().all(|v| v.is_finite()) {
                break;
            }
            let change = apart(&next, &q, unit) * k * m.sx.max(m.sy);
            q = next;
            if change < 0.002 {
                if let Some(last) = frame.step::<0>(t, m, &q)
                    && last.rho > best
                {
                    best_q = q;
                }
                break;
            }
        }
        q = best_q;
    }
    if frame.step::<0>(&a[0], &b[0], &q)?.rho < before {
        return None;
    }
    Some(normalize(mul(inverse(ni)?, mul(q, nt))))
}
