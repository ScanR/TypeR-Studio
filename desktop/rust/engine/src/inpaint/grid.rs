//! Locate the two shortest independent translations of a dot lattice.
// The coarse search is parallel. All reductions within a lag and the final
//! choice between tied peaks stay in reference order.
use super::field;
pub(super) use crate::geometry::Point;
use rayon::prelude::*;
use std::collections::HashMap;

const LAG: i32 = 26;
impl Point {
    fn apart(self, other: Self) -> bool {
        self.cross(other).abs() > 0.5 * self.len() * other.len()
    }
    fn rounded(self) -> (i32, i32) {
        ((self.0 + 0.5).floor() as i32, (self.1 + 0.5).floor() as i32)
    }
}

struct Pattern<'a> {
    w: usize,
    enabled: &'a [u8],
    pixels: Vec<f32>,
    sample: Vec<(usize, i32)>,
}
impl Pattern<'_> {
    fn alike(&self, dx: i32, dy: i32, stride: usize) -> f64 {
        let w = self.w as i32;
        let move_by = dy * w + dx;
        let last = self.enabled.len() as i32 - move_by;
        let from = (-dx).max(0);
        let to = w.min(w - dx);
        let (mut product, mut own, mut pairs) = (0., 0., 0usize);
        for &(i, x) in self.sample.iter().step_by(stride) {
            if x < from || x >= to || i as i32 >= last {
                continue;
            }
            let j = (i as i32 + move_by) as usize;
            if self.enabled[j] == 0 {
                continue;
            }
            let a = f64::from(self.pixels[i]);
            product += a * f64::from(self.pixels[j]);
            own += a * a;
            pairs += 1;
        }
        if pairs * stride >= 150 && own > 0. {
            product / own
        } else {
            -1.
        }
    }
    fn at(&self, p: Point) -> f64 {
        let Point(x, y) = if p.1 < 0. { p * (-1.) } else { p };
        let (dx, dy) = (x.floor() as i32, y.floor() as i32);
        let (tx, ty) = (x - f64::from(dx), y - f64::from(dy));
        let w = self.w as i32;
        let offset = dy * w + dx;
        let last = self.enabled.len() as i32 - offset - w - 1;
        let from = (-dx).max(0);
        let to = w.min(w - dx - 1);
        let (mut product, mut own, mut other, mut pairs) = (0., 0., 0., 0usize);
        let used = self.enabled;
        for &(i, x) in &self.sample {
            if x < from || x >= to || i as i32 >= last {
                continue;
            }
            let j = (i as i32 + offset) as usize;
            let k = j + self.w;
            if used[j] & used[j + 1] & used[k] & used[k + 1] == 0 {
                continue;
            }
            let v = |p: usize| f64::from(self.pixels[p]);
            let a = v(i);
            let b = (v(j) * (1. - tx) + v(j + 1) * tx) * (1. - ty)
                + (v(k) * (1. - tx) + v(k + 1) * tx) * ty;
            product += a * b;
            own += a * a;
            other += b * b;
            pairs += 1;
        }
        if pairs >= 150 && own > 0. && other > 0. {
            product / (own * other).sqrt()
        } else {
            -1.
        }
    }
    fn peaks(&self) -> Option<(Point, Point)> {
        let mut probes = Vec::new();
        for y in 0..=LAG {
            for x in -LAG..=LAG {
                if (y != 0 || x > 0) && (6..=LAG * LAG).contains(&(x * x + y * y)) {
                    probes.push((x, y));
                }
            }
        }
        let values: Vec<_> = probes
            .par_iter()
            .map(|&(x, y)| {
                if self.sample.len() >= 2400 && self.alike(x, y, 4) < 0.1 {
                    None
                } else {
                    Some(self.alike(x, y, 1))
                }
            })
            .collect();
        let mut scores = Scores::new(self);
        for (&q, &val) in probes.iter().zip(&values) {
            if let Some(v) = val {
                scores.cached.insert(q, v);
            }
        }
        let mut peaks = vec![];
        let mut best = 0f64;
        'probe: for ((x, y), value) in probes.into_iter().zip(values) {
            let Some(v) = value else { continue };
            if v < 0.2 {
                continue;
            }
            for ey in y - 1..=y + 1 {
                for ex in x - 1..=x + 1 {
                    if scores.get(ex, ey) > v {
                        continue 'probe;
                    }
                }
            }
            let point = Point(f64::from(x), f64::from(y));
            let mut dip = 1f64;
            for k in [0.35, 0.5, 0.65] {
                let (dx, dy) = (point * k).rounded();
                dip = dip.min(scores.get(dx, dy));
            }
            if dip > v - 0.3 {
                continue;
            }
            peaks.push((point, v));
            best = best.max(v);
        }
        peaks.retain(|p| p.1 > 0.45 * best);
        peaks.sort_by(|a, b| a.0.len().total_cmp(&b.0.len()));
        let first = peaks.first()?.0;
        let second = peaks.iter().find(|p| first.apart(p.0))?.0;
        Some((first, second))
    }
    fn sharpen(&self, mut out: Point, strength: f64) -> (Point, usize) {
        let mut far = 1;
        let mut k = 2usize;
        while k < 1024 && (out * k as f64).len() <= 64. {
            let mut p = out * k as f64;
            let mut top = self.at(p);
            for s in [0.5, 0.25, 0.1] {
                for _ in 0..8 {
                    let mut better = None;
                    for delta in [Point(s, 0.), Point(-s, 0.), Point(0., s), Point(0., -s)] {
                        let value = self.at(p + delta);
                        if value > top {
                            top = value;
                            better = Some(p + delta);
                        }
                    }
                    if let Some(next) = better {
                        p = next;
                    } else {
                        break;
                    }
                }
            }
            if top < 0.5 * strength || (p - out * k as f64).len() > 2. {
                break;
            }
            out = p.div(k as f64);
            far = k;
            k *= 2;
        }
        (out, far)
    }
}

struct Scores<'a> {
    pattern: &'a Pattern<'a>,
    cached: HashMap<(i32, i32), f64>,
}
impl<'a> Scores<'a> {
    fn new(pattern: &'a Pattern<'a>) -> Self {
        Self {
            pattern,
            cached: HashMap::new(),
        }
    }
    fn get(&mut self, x: i32, y: i32) -> f64 {
        let (x, y) = if y < 0 || y == 0 && x < 0 {
            (-x, -y)
        } else {
            (x, y)
        };
        *self
            .cached
            .entry((x, y))
            .or_insert_with(|| self.pattern.alike(x, y, 1))
    }
    fn exact(&mut self, x: i32, y: i32) -> Point {
        let c = self.get(x, y);
        let along = |before: f64, after: f64| {
            let bend = before - 2. * c + after;
            if bend < 0. {
                ((before - after) / (2. * bend)).clamp(-0.5, 0.5)
            } else {
                0.
            }
        };
        Point(
            f64::from(x) + along(self.get(x - 1, y), self.get(x + 1, y)),
            f64::from(y) + along(self.get(x, y - 1), self.get(x, y + 1)),
        )
    }
    fn refine(&mut self, p: Point) -> Option<Point> {
        let mut out = self.exact(p.0 as i32, p.1 as i32);
        let mut steps = 0;
        let mut before = 0.;
        for k in 2..64 {
            let (tx, ty) = (out * f64::from(k)).rounded();
            let reach = f64::from(tx).hypot(f64::from(ty));
            if reach > 72. || reach <= before {
                break;
            }
            before = reach;
            let mut at = (tx, ty);
            let mut top = -2.;
            for y in ty - 1..=ty + 1 {
                for x in tx - 1..=tx + 1 {
                    let s = self.get(x, y);
                    if s > top {
                        top = s;
                        at = (x, y);
                    }
                }
            }
            if top < 0.15 {
                break;
            }
            out = self.exact(at.0, at.1).div(f64::from(k));
            steps += 1;
        }
        (steps >= 2.min((72. / p.len()).floor() as i32 - 1)).then_some(out)
    }
}

pub(super) fn detect(
    gray: &[f32],
    used: &[u8],
    w: usize,
    h: usize,
    list: &[usize],
    retry_harmonics: bool,
) -> Option<(Point, Point)> {
    for r in [3, 6] {
        match measure(gray, used, w, h, list, r) {
            Some(Some(grid)) => return Some(grid),
            Some(None) if !retry_harmonics => return None,
            _ => {}
        }
    }
    None
}

// Distinguish a missing peak (retry on a wider neighborhood) from a
// detected half-period, which would draw every other dot in a fill.
fn measure(
    gray: &[f32],
    used: &[u8],
    w: usize,
    h: usize,
    list: &[usize],
    r: usize,
) -> Option<Option<(Point, Point)>> {
    let (mut flat, _) = field::mean(gray, used, w, h, r, 1e-3, 3);
    let mut spread = 0.;
    let mut pixels = vec![0f32; w * h];
    for &i in list {
        let d = f64::from(gray[i]) - f64::from(flat[i]);
        spread += d * d;
        pixels[i] = d as f32;
    }
    if spread / (list.len() as f64) < 60. {
        return None;
    }
    let every = ((list.len() + 4500) / 9000).max(1);
    let sample = list
        .iter()
        .step_by(every)
        .map(|&i| (i, (i % w) as i32))
        .collect();
    let mut pattern = Pattern {
        w,
        enabled: used,
        pixels,
        sample,
    };
    let (first, second) = pattern.peaks()?;
    let near = (0.6 * first.len().max(second.len())).round().max(1.) as usize;
    if near < r {
        let (values, have) = field::mean(gray, used, w, h, near, 1e-3, 3);
        for &i in list {
            if have[i] != 0 {
                flat[i] = values[i];
            }
            pattern.pixels[i] = gray[i] - flat[i];
        }
    }
    let mut scores = Scores::new(&pattern);
    let mut a = scores.refine(first)?;
    let mut b = scores.refine(second)?;
    for _ in 0..2 {
        let least = 0.5 * pattern.at(a).min(pattern.at(b));
        if least <= 0. {
            return None;
        }
        let mut found = vec![a, b];
        for k in 2..=3 {
            for m in -k..=k {
                for n in 0..=k {
                    if (m % k == 0 && n % k == 0) || (n == 0 && m < 0) {
                        continue;
                    }
                    let step = (a * f64::from(m) + b * f64::from(n)).div(f64::from(k));
                    if step.dot(step) < 6. {
                        continue;
                    }
                    let val = pattern.at(step);
                    if val > least
                        && [Point(-1., 0.), Point(1., 0.), Point(0., -1.), Point(0., 1.)]
                            .iter()
                            .all(|&d| val >= pattern.at(step + d))
                    {
                        found.push(step);
                    }
                }
            }
        }
        if found.len() == 2 {
            break;
        }
        found.sort_by(|a, b| a.len().total_cmp(&b.len()));
        a = found[0];
        b = *found.iter().find(|&&q| a.apart(q))?;
    }
    let (la, lb) = (pattern.at(a), pattern.at(b));
    let least = 0.5 * la.min(lb);
    if least <= 0.1 {
        return None;
    }
    if pattern.at(a * 0.5) > 0.5 * la
        || pattern.at(b * 0.5) > 0.5 * lb
        || pattern.at((a + b) * 0.5) > least
        || pattern.at((a - b) * 0.5) > least
    {
        return Some(None);
    }
    let ((mut one, far_a), (mut two, far_b)) =
        rayon::join(|| pattern.sharpen(a, la), || pattern.sharpen(b, lb));
    if far_a != far_b {
        let (sure, other) = if far_a > far_b {
            (one, &mut two)
        } else {
            (two, &mut one)
        };
        let mut turned = Point(-sure.1, sure.0);
        if turned.dot(*other) < 0. {
            turned = turned * (-1.);
        }
        if (turned - *other).len() < 0.06 * turned.len() {
            *other = turned;
        }
    }
    Some(Some((one, two)))
}
