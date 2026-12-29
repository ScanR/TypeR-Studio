use super::{DEG, Edge, Line, PI, apart};

/// Gaussian blur with repeated endpoints. Preserve single-precision
/// intermediate planes, and accumulate in double precision like the editor.
fn blur(src: &mut [f32], w: usize, h: usize, sigma: usize, tmp: &mut [f32]) {
    let r = 3 * sigma;
    let mut k = Vec::with_capacity(2 * r + 1);
    let mut sum = 0.;
    for i in 0..=2 * r {
        let d = i as f64 - r as f64;
        let v = (-d * d / (2 * sigma * sigma) as f64).exp() as f32;
        sum += v as f64;
        k.push(v);
    }
    for p in &mut k {
        *p = (*p as f64 / sum) as f32;
    }
    for (row, out) in src.chunks_exact(w).zip(tmp.chunks_exact_mut(w)) {
        for (x, value) in out.iter_mut().enumerate() {
            let mut s = 0.;
            if x >= r && x + r < w {
                for (&v, &weight) in row[x - r..=x + r].iter().zip(&k) {
                    s += v as f64 * weight as f64;
                }
            } else {
                for (i, &weight) in k.iter().enumerate() {
                    s += row[(x + i).saturating_sub(r).min(w - 1)] as f64 * weight as f64;
                }
            }
            *value = s as f32;
        }
    }
    let mut sums = vec![0.; w];
    for (y, row) in src.chunks_exact_mut(w).enumerate() {
        sums.fill(0.);
        for (i, &weight) in k.iter().enumerate() {
            let start = (y + i).saturating_sub(r).min(h - 1) * w;
            for (s, &v) in sums.iter_mut().zip(&tmp[start..start + w]) {
                *s += v as f64 * weight as f64;
            }
        }
        for (value, &s) in row.iter_mut().zip(&sums) {
            *value = s as f32;
        }
    }
}

pub(super) fn analyze(gray: &[f32], w: usize, h: usize, lines: bool) -> (Vec<Edge>, Vec<f32>) {
    let n = h * w;
    let mut energy = gray.to_owned();
    let mut ink = vec![0.; n];
    let mut xx = vec![0.; n];
    let mut xy = vec![0.; n];
    let mut yy = vec![0.; n];
    blur(&mut energy, w, h, 1, &mut ink);
    for y in 1..h - 1 {
        for i in (y * w + 1)..((y + 1) * w - 1) {
            let x = (energy[i + 1] as f64 - energy[i - 1] as f64) * 0.5;
            let y = (energy[i + w] as f64 - energy[i - w] as f64) * 0.5;
            xx[i] = (x * x) as f32;
            xy[i] = (x * y) as f32;
            yy[i] = (y * y) as f32;
        }
    }
    for plane in [&mut xx, &mut xy, &mut yy] {
        blur(plane, w, h, 2, &mut ink);
    }
    let mut peak = 0f32;
    for i in 0..n {
        energy[i] = xx[i] + yy[i];
        peak = peak.max(energy[i]);
    }
    let mut edges = Vec::new();
    ink.fill(0.);
    if peak == 0. {
        return (edges, ink);
    }
    let low = peak as f64 * 0.0036;
    let sample = |x: f64, y: f64| {
        let i = y.floor() as usize * w + x.floor() as usize;
        let (u, v) = (x.fract(), y.fract());
        let row = |i: usize| energy[i] as f64 * (1. - u) + energy[i + 1] as f64 * u;
        row(i) * (1. - v) + row(i + w) * v
    };
    for y in 2..h - 3 {
        for x in 2..w - 3 {
            let i = y * w + x;
            let e = energy[i] as f64;
            if e < low {
                continue;
            }
            let dx = xx[i] as f64 - yy[i] as f64;
            let dy = 2. * xy[i] as f64;
            let coherence = (dx * dx + dy * dy).sqrt() / e;
            ink[i] = (coherence * coherence * ((e / peak as f64).sqrt() / 0.3).min(1.)) as f32;
            if !lines || coherence < 0.6 {
                continue;
            }
            let direction = dy.atan2(dx) * 0.5;
            let (ny, nx) = direction.sin_cos();
            let (x, y) = (x as f64, y as f64);
            let before = sample(x - nx, y - ny);
            let after = sample(x + nx, y + ny);
            if e < before || e <= after {
                continue;
            }
            let bend = before - 2. * e + after;
            let shift = if bend < 0. {
                (0.5 * (before - after) / bend).clamp(-0.5, 0.5)
            } else {
                0.
            };
            let angle = (direction + PI * 0.5).rem_euclid(PI);
            edges.push(Edge {
                x: x + nx * shift,
                y: y + ny * shift,
                angle,
            });
        }
    }
    (edges, ink)
}

const BINS: usize = 360;
const BLOCK: usize = 64;
/// Votes only decrease as lines are consumed. Revisit a block of the
/// Hough accumulator only when its strongest bin lost votes.
struct Votes {
    table: Vec<i32>,
    peaks: Vec<usize>,
    width: usize,
    reach: i32,
    centers: [f64; 2],
    trig: Vec<[f64; 2]>,
}
impl Votes {
    fn new(w: usize, h: usize) -> Self {
        let centers = [w as f64 / 2., h as f64 / 2.];
        let reach = centers[0].hypot(centers[1]).ceil() as i32 + 2;
        let width = (2 * reach + 1) as usize;
        let n = BINS * width;
        let trig = (0..BINS)
            .map(|a| {
                let (s, c) = (a as f64 * PI / BINS as f64).sin_cos();
                [c, s]
            })
            .collect();
        Self {
            table: vec![0; n],
            peaks: vec![usize::MAX; n.div_ceil(BLOCK)],
            width,
            reach,
            centers,
            trig,
        }
    }
    fn vote(&mut self, edge: &Edge, sign: i32) {
        let middle = (edge.angle * BINS as f64 / PI).round() as i32;
        for k in -2..=2i32 {
            let raw = middle + k;
            let a = raw.rem_euclid(BINS as i32) as usize;
            let flip = if (0..BINS as i32).contains(&raw) {
                1.
            } else {
                -1.
            };
            let [cos, sin] = self.trig[a];
            let t = -(edge.x - self.centers[0]) * sin + (edge.y - self.centers[1]) * cos;
            let r = (flip * t + 0.5).floor() as i32 + self.reach;
            if r >= 0 && (r as usize) < self.width {
                let pos = a * self.width + r as usize;
                self.table[pos] += sign * (3 - k.abs());
                if self.peaks[pos / BLOCK] == pos {
                    self.peaks[pos / BLOCK] = usize::MAX;
                }
            }
        }
    }
    fn peak(&mut self) -> (usize, i32) {
        let (mut pos, mut high) = (0, 0);
        for (i, p) in self.peaks.iter_mut().enumerate() {
            if *p == usize::MAX {
                let start = i * BLOCK;
                let end = (start + BLOCK).min(self.table.len());
                *p = start;
                for k in start + 1..end {
                    if self.table[k] > self.table[*p] {
                        *p = k;
                    }
                }
            }
            if self.table[*p] > high {
                high = self.table[*p];
                pos = *p;
            }
        }
        (pos, high)
    }
}

pub(super) fn detect(edges: &[Edge], w: usize, h: usize, least: f64) -> (Vec<Line>, Vec<bool>) {
    let mut votes = Votes::new(w, h);
    for e in edges {
        votes.vote(e, 1);
    }
    let mut active: Vec<usize> = (0..edges.len()).collect();
    let mut kept = vec![false; edges.len()];
    let mut members = Vec::new();
    let mut lines = Vec::new();
    for _ in 0..400 {
        let (peak, top) = votes.peak();
        if (top as f64) < least * 1.5 {
            break;
        }
        let r = (peak % votes.width) as f64 - votes.reach as f64;
        let [mut dx, mut dy] = votes.trig[peak / votes.width];
        let mut x = votes.centers[0] - r * dy;
        let mut y = votes.centers[1] + r * dx;
        for pass in 0..3 {
            let near = if pass == 0 { 2.5 } else { 1.25 };
            let angle = dy.atan2(dx);
            members.clear();
            let (mut sx, mut sy) = (0., 0.);
            for &i in &active {
                let e = edges[i];
                if ((e.x - x) * dy - (e.y - y) * dx).abs() > near
                    || apart(e.angle, angle) > 6. * DEG
                {
                    continue;
                }
                members.push(i);
                sx += e.x;
                sy += e.y;
            }
            if members.len() < 2 {
                break;
            }
            x = sx / members.len() as f64;
            y = sy / members.len() as f64;
            let (mut xx, mut xy, mut yy) = (0., 0., 0.);
            for &i in &members {
                let u = edges[i].x - x;
                let v = edges[i].y - y;
                xx += u * u;
                xy += u * v;
                yy += v * v;
            }
            (dy, dx) = ((2. * xy).atan2(xx - yy) / 2.).sin_cos();
        }
        votes.table[peak] = 0;
        votes.peaks[peak / BLOCK] = usize::MAX;
        if members.len() < 2 {
            continue;
        }
        let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
        for &i in &members {
            let e = &edges[i];
            votes.vote(e, -1);
            let distance = (e.x - x) * dx + (e.y - y) * dy;
            low = low.min(distance);
            high = high.max(distance);
        }
        // Both lists are sorted, so all remaining sums retain their order.
        let mut gone = members.iter().peekable();
        active.retain(|i| {
            if gone.peek() == Some(&i) {
                gone.next();
                false
            } else {
                true
            }
        });
        let length = members.len() as f64;
        if length < least || length < 0.4 * (high - low) {
            continue;
        }
        for &i in &members {
            kept[i] = true;
        }
        lines.push(Line {
            x,
            y,
            dx,
            dy,
            length,
            clear: 0.,
        });
    }
    (lines, kept)
}
