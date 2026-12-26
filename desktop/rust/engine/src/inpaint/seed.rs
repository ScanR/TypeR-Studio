//! Grow the fill front along the strongest contours. The queue retains the
//! original insertion order on ties, including when a priority is updated.
use super::{Level, Match, Rng, STRUCTURE};
const EXHAUSTIVE: usize = 30_000;

struct Front {
    filled: Vec<u8>,
    confidence: Vec<f32>,
    from: Vec<u32>,
    scores: Vec<f32>,
    trust: Vec<f32>,
    queue: Vec<usize>,
}

impl Front {
    fn new(hole: &[u8]) -> Self {
        let n = hole.len();
        Self {
            filled: hole.iter().map(|&v| 1 - v).collect(),
            confidence: hole.iter().map(|&v| f32::from(1 - v)).collect(),
            from: vec![u32::MAX; n],
            scores: vec![-1.; n],
            trust: vec![0.; n],
            queue: Vec::new(),
        }
    }
    fn assess(&mut self, l: &Level, i: usize) {
        let (w, r) = (l.w, l.half);
        let f = &self.filled;
        if f[i] != 0 {
            self.scores[i] = -1.;
            return;
        }
        let nx = f64::from(f[i + 1]) - f64::from(f[i - 1]);
        let ny = f64::from(f[i + w]) - f64::from(f[i - w]);
        if nx == 0. && ny == 0. && f[i - w - 1] | f[i - w + 1] | f[i + w - 1] | f[i + w + 1] == 0 {
            self.scores[i] = -1.;
            return;
        }
        let mut trust = 0.;
        let mut strongest = 0.;
        let mut iso = [0.; 2];
        for line in 0..=2 * r {
            let row = i - r * w - r + line * w;
            for (offset, &known) in f[row..=row + 2 * r].iter().enumerate() {
                let j = row + offset;
                trust += f64::from(self.confidence[j]);
                if known == 0 {
                    continue;
                }
                let [gx, gy] = l.grad[j].map(f64::from);
                let mag = gx * gx + gy * gy;
                if mag > strongest {
                    strongest = mag;
                    iso = [-gy, gx];
                }
            }
        }
        trust /= ((r * 2 + 1).pow(2)) as f64;
        let iso = (iso[0] * nx + iso[1] * ny).abs() / nx.hypot(ny).max(1.) / 255. + 0.001;
        if self.scores[i] < 0. {
            self.queue.push(i);
        }
        self.scores[i] = (trust * iso) as f32;
        self.trust[i] = trust as f32;
    }

    fn best(&mut self) -> Option<usize> {
        let mut score = -1.;
        let mut found = None;
        self.queue.retain(|&i| {
            let p = self.scores[i];
            if p < 0. {
                return false;
            }
            if p > score {
                score = p;
                found = Some(i);
            }
            true
        });
        found
    }

    fn distance(&self, l: &Level, t: usize, q: usize, limit: f64) -> f64 {
        let (w, r) = (l.w, l.half);
        let mut d = 0.;
        let f = &self.filled;
        for line in 0..=2 * r {
            let offset = r * w + r;
            let it = t - offset + line * w;
            let iq = q - offset + line * w;
            for dx in 0..=2 * r {
                let i = it + dx;
                if f[i] == 0 {
                    continue;
                }
                let j = iq + dx;
                let [r, g, b] = l.rgb[i].map(f64::from);
                let a = l.rgb[j];
                let dr = r - f64::from(a[0]);
                let dg = g - f64::from(a[1]);
                let db = b - f64::from(a[2]);
                let mut p = dr * dr + dg * dg + db * db;
                if i >= w && i + w < f.len() && f[i - 1] & f[i + 1] & f[i - w] & f[i + w] != 0 {
                    let gx = f64::from(l.grad[i][0]) - f64::from(l.grad[j][0]);
                    let gy = f64::from(l.grad[i][1]) - f64::from(l.grad[j][1]);
                    p += STRUCTURE * gx * gx;
                    p += STRUCTURE * gy * gy;
                }
                d += p;
            }
            if d >= limit {
                break;
            }
        }
        d
    }
    fn source(&self, l: &Level, t: usize, rng: &mut Rng) -> Option<usize> {
        let (w, h, r) = (l.w, l.h, l.half);
        let mut best = None;
        let mut score = f64::INFINITY;
        let mut consider = |x: usize, y: usize| {
            if x >= w || y >= h {
                return;
            }
            let q = y * w + x;
            if l.valid[q] == 0 {
                return;
            }
            let d = self.distance(l, t, q, score);
            if d < score {
                best = Some(q);
                score = d;
            }
        };
        for dy in 0..=2 * r {
            for dx in 0..=2 * r {
                let j = t - r * w - r + dy * w + dx;
                let s = self.from[j];
                if s == u32::MAX {
                    continue;
                }
                let s = s as usize;
                consider((s % w + r).wrapping_sub(dx), (s / w + r).wrapping_sub(dy));
            }
        }
        if l.sources.len() <= EXHAUSTIVE {
            for &q in &l.sources {
                let q = q as usize;
                consider(q % w, q / w);
            }
        } else {
            let nearest = l.nearest[t];
            if nearest.x >= 0 {
                consider(nearest.x as usize, nearest.y as usize);
                for radius in [4, 2, 1] {
                    for _ in 0..4 {
                        consider(
                            (nearest.x + rng.offset(radius)) as usize,
                            (nearest.y + rng.offset(radius)) as usize,
                        );
                    }
                }
            }
            for _ in 0..256 {
                let q = l.sources[rng.index(l.sources.len())] as usize;
                consider(q % w, q / w);
            }
        }
        best
    }
}

impl Level {
    pub(super) fn seed(&mut self, rng: &mut Rng) {
        if self.sources.is_empty() {
            return;
        }
        let (w, h, r) = (self.w, self.h, self.half);
        let Some([left, right, top, bottom]) = self.bounds() else {
            return;
        };
        let (x0, x1) = (r.max(left.saturating_sub(1)), (right + 1).min(w - r - 1));
        let (y0, y1) = (r.max(top.saturating_sub(1)), (bottom + 1).min(h - r - 1));
        let mut front = Front::new(&self.hole);
        let mut pending = 0;
        self.update_all();
        for y in y0..=y1 {
            for x in x0..=x1 {
                let i = y * w + x;
                pending += usize::from(self.hole[i]);
                front.assess(self, i);
            }
        }
        while pending != 0 {
            let Some(t) = front.best() else {
                break;
            };
            let Some(q) = front.source(self, t, rng) else {
                break;
            };
            let (tx, ty) = (t % w, t / w);
            for y in ty - r..=ty + r {
                for x in tx - r..=tx + r {
                    let i = y * w + x;
                    if front.filled[i] != 0 {
                        continue;
                    }
                    let s = (q + i) - t;
                    self.rgb[i] = self.rgb[s];
                    front.filled[i] = 1;
                    front.confidence[i] = front.trust[t];
                    front.from[i] = s as u32;
                    if x >= x0 && x <= x1 && y >= y0 && y <= y1 {
                        pending -= 1;
                    }
                }
            }
            if pending == 0 {
                break;
            }
            self.update(tx - r, tx + r, ty - r, ty + r);
            let d = 2 * r + 1;
            for y in y0.max(ty.saturating_sub(d))..=y1.min(ty + d) {
                for x in x0.max(tx.saturating_sub(d))..=x1.min(tx + d) {
                    front.assess(self, y * w + x);
                }
            }
        }
        for (i, &s) in front.from.iter().enumerate() {
            if self.hole[i] != 0 {
                self.conf[i] = 0.05f32.max(front.confidence[i]);
            }
            if s == u32::MAX || self.valid[s as usize] == 0 {
                continue;
            }
            let s = s as usize;
            self.nearest[i] = Match {
                x: (s % w) as i32,
                y: (s / w) as i32,
                ..Match::default()
            };
        }
    }
}
