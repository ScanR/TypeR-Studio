//! Multiscale oriented patches. Preserve row-major tie breaks at every
//! scale, even when parallelizing the patch search and descriptor matches.
use super::{Point, image::*, math::Size};
use rayon::prelude::*;
use std::borrow::Cow;

pub(super) struct Detail {
    pub point: Point,
    desc: [f32; 64],
}
struct Corner {
    k: usize,
    x: usize,
    y: usize,
}
const REACH: usize = 30;
const MIN: usize = REACH * 2 + 24;

fn corners(img: &Gray, response: &[f32], want: usize) -> Vec<Corner> {
    let [w, h] = img.size();
    let mut peaks = Vec::new();
    for y in REACH..h - REACH {
        for x in REACH..w - REACH {
            let k = y * w + x;
            let r = response[k];
            if f64::from(r) < 1e-4
                || r <= response[k - 1]
                || r < response[k + 1]
                || r <= response[k - w - 1]
                || r <= response[k - w]
                || r <= response[k - w + 1]
                || r < response[k + w - 1]
                || r < response[k + w]
                || r < response[k + w + 1]
            {
                continue;
            }
            peaks.push(k);
        }
    }
    peaks.sort_by(|&a, &b| response[b].total_cmp(&response[a]));
    peaks.truncate(6000);
    if img.v.contains(&0) {
        let s = w + 1;
        let mut holes = vec![0i32; s * (h + 1)];
        for y in 0..h {
            let mut row = 0;
            for x in 0..w {
                row += i32::from(img.v[y * w + x] == 0);
                holes[(y + 1) * s + x + 1] = holes[y * s + x + 1] + row;
            }
        }
        peaks.retain(|&k| {
            let x = k % w;
            let y = k / w;
            let (l, r) = (x - REACH, x + REACH + 1);
            let (t, b) = ((y - REACH) * s, (y + REACH + 1) * s);
            holes[b + r] - holes[t + r] - holes[b + l] + holes[t + l] == 0
        });
    }
    let candidates: Vec<_> = peaks
        .into_iter()
        .map(|k| Corner {
            k,
            x: k % w,
            y: k / w,
        })
        .collect();
    let mut order: Vec<_> = candidates
        .par_iter()
        .enumerate()
        .map(|(i, p)| {
            let limit = f64::from(response[p.k]) / 0.9;
            let mut best = usize::MAX;
            for q in &candidates[..i] {
                if f64::from(response[q.k]) < limit {
                    break;
                }
                let dx = q.x.abs_diff(p.x);
                let dy = q.y.abs_diff(p.y);
                best = best.min(dx * dx + dy * dy);
            }
            (i, best)
        })
        .collect();
    order.sort_by_key(|&(_, dist)| std::cmp::Reverse(dist));
    order
        .into_iter()
        .take(want)
        .map(|(i, _)| {
            let c = &candidates[i];
            Corner {
                k: c.k,
                x: c.x,
                y: c.y,
            }
        })
        .collect()
}

fn peak(m: f32, c: f32, p: f32) -> f64 {
    let [m, c, p] = [m, c, p].map(f64::from);
    let den = m - 2. * c + p;
    if den < 0. {
        (0.5 * (m - p) / den).clamp(-0.5, 0.5)
    } else {
        0.
    }
}

fn sample(src: &[f32], w: usize, x: f64, y: f64) -> f64 {
    // Descriptor corners are at most 25 px from the centre, within REACH.
    let ix = x.floor() as usize;
    let iy = y.floor() as usize;
    let fx = x - ix as f64;
    let fy = y - iy as f64;
    let k = iy * w + ix;
    let lerp = |j: usize| f64::from(src[j]) * (1. - fx) + f64::from(src[j + 1]) * fx;
    lerp(k) * (1. - fy) + lerp(k + w) * fy
}

fn level(img: &Gray, base: Size, want: usize) -> Vec<Detail> {
    let [w, h] = img.size();
    let (gx, gy) = img.smooth(1.).gradients();
    let tensor = |p: &[f32], q: &[f32]| {
        let values = p.iter().zip(q).map(|(x, y)| x * y).collect::<Vec<_>>();
        blur(&values, [w, h], 1.5)
    };
    let (a, (b, c)) = rayon::join(
        || tensor(&gx, &gx),
        || rayon::join(|| tensor(&gy, &gy), || tensor(&gx, &gy)),
    );
    let response: Vec<_> = a
        .iter()
        .zip(&b)
        .zip(&c)
        .map(|((&a, &b), &c)| {
            let [a, b, c] = [a, b, c].map(f64::from);
            ((a * b - c * c) / (a + b + 1e-12)) as f32
        })
        .collect();
    drop((a, b, c));
    let peaks = corners(img, &response, want);
    if peaks.is_empty() {
        return Vec::new();
    }
    let turn = kernel(4.5);
    let r = turn.len() / 2;
    let soft = blur(&img.d, [w, h], 2.);
    let to_x = base[0] as f64 / w as f64;
    let to_y = base[1] as f64 / h as f64;
    let selected = peaks
        .par_iter()
        .map(|&Corner { k, x, y }| {
            let px = x as f64 + peak(response[k - 1], response[k], response[k + 1]);
            let py = y as f64 + peak(response[k - w], response[k], response[k + w]);
            let at = (py.round() as usize - r) * w + px.round() as usize - r;
            let mut d = Point(0., 0.);
            for (j, &kj) in turn.iter().enumerate() {
                for (i, &ki) in turn.iter().enumerate() {
                    let idx = at + j * w + i;
                    d = d + Point(f64::from(gx[idx]), f64::from(gy[idx])) * (kj * ki);
                }
            }
            let norm = d.len();
            let Point(ux, uy) = if norm > 1e-9 {
                d.div(norm)
            } else {
                Point(1., 0.)
            };
            let mut desc = [0f32; 64];
            let mut mean = 0.;
            for (idx, value) in desc.iter_mut().enumerate() {
                let v = ((idx / 8) as f64 - 3.5) * 5.;
                let u = ((idx % 8) as f64 - 3.5) * 5.;
                let s = sample(&soft, w, px + ux * u - uy * v, py + uy * u + ux * v);
                *value = s as f32;
                mean += s;
            }
            mean /= 64.;
            let mut spread = 0.;
            for d in &mut desc {
                *d = (f64::from(*d) - mean) as f32;
                spread += f64::from(*d) * f64::from(*d);
            }
            let sd = (spread / 64.).sqrt();
            if sd < 1e-3 {
                return None;
            }
            for d in &mut desc {
                *d = (f64::from(*d) / sd) as f32;
            }
            Some(Detail {
                point: Point((px + 0.5) * to_x - 0.5, (py + 0.5) * to_y - 0.5),
                desc,
            })
        })
        .collect::<Vec<_>>();
    selected.into_iter().flatten().collect()
}

pub(super) fn details(img: &Gray) -> Vec<Detail> {
    let mut sizes = Vec::with_capacity(8);
    let mut area = 0;
    let mut size = img.size();
    while sizes.len() < 8 && size[0].min(size[1]) >= MIN {
        sizes.push(size);
        area += size[0] * size[1];
        size = size.map(|v| (v as f64 / std::f64::consts::SQRT_2).round() as usize);
    }
    let mut out = Vec::new();
    let mut current = Cow::Borrowed(img);
    for (i, [w, h]) in sizes.into_iter().enumerate() {
        if i != 0 {
            current = Cow::Owned(current.smooth(0.5).resized([w, h]).into_owned());
        }
        let want = (2500. * (w * h) as f64 / area as f64).round() as usize;
        out.extend(level(&current, img.size(), want.max(40)));
    }
    out
}

pub(super) fn matches(a: &[Detail], b: &[Detail]) -> Vec<(Point, Point)> {
    let rows = a
        .par_iter()
        .map(|left| {
            let mut min = f64::INFINITY;
            let mut next = f64::INFINITY;
            let mut best = None;
            for right in b {
                let mut d = 0.;
                for (x, y) in left
                    .desc
                    .as_chunks::<8>()
                    .0
                    .iter()
                    .zip(right.desc.as_chunks::<8>().0)
                {
                    let mut s = 0.;
                    for i in 0..8 {
                        let diff = f64::from(x[i]) - f64::from(y[i]);
                        s += diff * diff;
                    }
                    d += s;
                    if d >= next {
                        break;
                    }
                }
                if d < min {
                    next = min;
                    min = d;
                    best = Some((left.point, right.point));
                } else if d < next {
                    next = d;
                }
            }
            best.filter(|_| min < 0.64 * next)
        })
        .collect::<Vec<_>>();
    rows.into_iter().flatten().collect()
}
