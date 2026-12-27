//! Follow the inside pixels, keep the sharp points of shouts, then
//! move the clockwise centreline outwards by exactly half a pixel.
use super::{Point, atan2, cos, exp, hypot, sin, wrap};
const NEIGHBORS: [(isize, isize); 8] = [
    (1, 0),
    (1, 1),
    (0, 1),
    (-1, 1),
    (-1, 0),
    (-1, -1),
    (0, -1),
    (1, -1),
];
pub const MAX_POINTS: usize = 65536;

fn trace(mask: &[u8], w: usize, left: f64, top: f64) -> Option<Vec<Point>> {
    let start = mask.iter().position(|&v| v != 0)?;
    let first = ((start % w) as isize, (start / w) as isize);
    let mut at = first;
    let mut second = None;
    let mut from = 4;
    let mut points = vec![];
    let h = mask.len() / w;
    for _ in 0..(mask.len() * 4).min(MAX_POINTS + 1) {
        points.push([at.0 as f64 + left + 0.5, at.1 as f64 + top + 0.5]);
        let mut moved = false;
        for k in 1..=8 {
            let d = (from + k) % 8;
            let (dx, dy) = NEIGHBORS[d];
            let next = (at.0 + dx, at.1 + dy);
            if next.0 as usize >= w
                || next.1 as usize >= h
                || mask[(next.1 as usize) * w + next.0 as usize] == 0
            {
                continue;
            }
            if at == first && second == Some(next) {
                points.pop();
                return Some(points);
            }
            let (a, b) = NEIGHBORS[(d + 7) % 8];
            from = NEIGHBORS
                .iter()
                .position(|&v| v == (a - dx, b - dy))
                .unwrap_or((d + 4) % 8);
            at = next;
            second.get_or_insert(next);
            moved = true;
            break;
        }
        if !moved {
            return Some(points);
        }
    }
    None
}

pub(super) fn resample(points: &[Point], spacing: f64) -> Option<Vec<Point>> {
    let n = points.len();
    let mut lengths = Vec::with_capacity(n + 1);
    let mut length = 0.;
    lengths.push(length);
    for (i, &a) in points.iter().enumerate() {
        let b = points[(i + 1) % n];
        length += hypot(b[0] - a[0], b[1] - a[1]);
        lengths.push(length);
    }
    let count = (((length / spacing) + 0.5).floor() as usize).max(8);
    if n == 0 || count > MAX_POINTS {
        return None;
    }
    let mut out = Vec::with_capacity(count);
    let mut i = 0;
    for k in 0..count {
        let at = k as f64 * length / count as f64;
        while i + 1 < n && lengths[i + 1] < at {
            i += 1;
        }
        let d = lengths[i + 1] - lengths[i];
        let t = (at - lengths[i]) / if d > 0. { d } else { 1. };
        let (a, b) = (points[i], points[(i + 1) % n]);
        out.push(std::array::from_fn(|c| a[c] + (b[c] - a[c]) * t));
    }
    Some(out)
}
pub(super) fn angle(a: Point, b: Point) -> f64 {
    atan2(b[1] - a[1], b[0] - a[0])
}
pub(super) fn angles(points: &[Point], reach: usize) -> Vec<f64> {
    let n = points.len();
    (0..n)
        .map(|i| angle(points[(i + n - reach) % n], points[(i + reach) % n]))
        .collect()
}
fn smooth(points: &[Point]) -> Vec<Point> {
    let n = points.len();
    let mut softness = Vec::with_capacity(n);
    for (i, &p) in points.iter().enumerate() {
        let before = angle(points[(i + n - 5) % n], p);
        let after = angle(p, points[(i + 5) % n]);
        let sharp = ((wrap(after - before).abs() - 0.8) / 0.7).clamp(0., 1.);
        softness.push(1.8 * (1. - sharp) + 0.35 * sharp);
    }
    let mut out = Vec::with_capacity(n);
    // Flat sections share their kernel. Near a point, limit the change
    // of sigma to 0.35 per pixel to avoid pulling in the tip.
    let mut last = -1.;
    let mut weights = [0.; 13];
    let mut sum = 0.;
    for i in 0..n {
        let mut sigma = softness[i];
        for k in 0..=6 {
            sigma = sigma.min(softness[(i + n + k - 3) % n] + k.abs_diff(3) as f64 * 0.35);
        }
        let radius = (sigma * 3.).ceil() as usize;
        if sigma != last {
            last = sigma;
            sum = 0.;
            for (k, v) in weights[..=2 * radius].iter_mut().enumerate() {
                let d = k as f64 - radius as f64;
                *v = exp(-(d * d) / (2. * sigma * sigma));
                sum += *v;
            }
        }
        let mut point = [0.; 2];
        for (k, &a) in weights[..=2 * radius].iter().enumerate() {
            let p = points[(i + k + n - radius) % n];
            point[0] += p[0] * a;
            point[1] += p[1] * a;
        }
        out.push([point[0] / sum, point[1] / sum]);
    }
    out
}
pub(super) fn contour(
    mask: &[u8],
    w: usize,
    left: f64,
    top: f64,
) -> Option<(Vec<Point>, Vec<f64>)> {
    let chain = trace(mask, w, left, top)?;
    if chain.len() < 12 {
        return Some((vec![], vec![]));
    }
    let mut pts = resample(&smooth(&resample(&chain, 1.)?), 1.)?;
    let mut area = 0.;
    for (i, &a) in pts.iter().enumerate() {
        let b = pts[(i + 1) % pts.len()];
        area += a[0] * b[1] - b[0] * a[1];
    }
    if area < 0. {
        pts.reverse();
    }
    let initial = angles(&pts, 2);
    for (p, a) in pts.iter_mut().zip(initial) {
        p[0] += sin(a) * 0.5;
        p[1] -= cos(a) * 0.5;
    }
    let dir = angles(&pts, 2);
    Some((pts, dir))
}
