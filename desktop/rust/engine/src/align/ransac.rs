//! Robust transform estimation between two sets of matching details.
//! Keep sample generation and the order of the four models deterministic.
use super::{Item, Kind, Kind::*, Point, features, math::*};
type Pairs = [(Point, Point)];

fn fit(kind: Kind, pairs: &Pairs, indices: &[usize]) -> Option<Mat> {
    let n = indices.len() as f64;
    if n == 0. {
        return None;
    }
    let mut p = Point(0., 0.);
    let mut q = p;
    for &i in indices {
        p = p + pairs[i].0;
        q = q + pairs[i].1;
    }
    p = p.div(n);
    q = q.div(n);
    let Point(mx, my) = p;
    let Point(mu, mv) = q;
    let centered = || indices.iter().map(|&i| (pairs[i].0 - p, pairs[i].1 - q));
    match kind {
        Shift => Some(translate(mu - mx, mv - my)),
        Similarity => {
            let mut sxx = 0.;
            let mut sa = 0.;
            let mut sb = 0.;
            for (p, q) in centered() {
                sxx += p.dot(p);
                sa += p.dot(q);
                sb += p.cross(q);
            }
            if sxx <= 1e-9 {
                return None;
            }
            let a = sa / sxx;
            let b = sb / sxx;
            Some([
                a,
                -b,
                mu - (a * mx - b * my),
                b,
                a,
                mv - (b * mx + a * my),
                0.,
                0.,
                1.,
            ])
        }
        Affine => {
            let (mut xx, mut xy, mut yy) = (0., 0., 0.);
            let mut xp = Point(0., 0.);
            let mut yp = xp;
            for (Point(x, y), q) in centered() {
                xx += x * x;
                xy += x * y;
                yy += y * y;
                xp = xp + q * x;
                yp = yp + q * y;
            }
            let det = xx * yy - xy * xy;
            if det.abs() <= 1e-9 * (xx + yy) * (xx + yy) {
                return None;
            }
            let Point(a, c) = (xp * yy - yp * xy).div(det);
            let Point(b, d) = (yp * xx - xp * xy).div(det);
            Some([
                a,
                b,
                mu - a * mx - b * my,
                c,
                d,
                mv - c * mx - d * my,
                0.,
                0.,
                1.,
            ])
        }
        Projective => {
            let mut dp = 0.;
            let mut dq = 0.;
            for (p, q) in centered() {
                dp += p.len();
                dq += q.len();
            }
            if dp <= 1e-9 || dq <= 1e-9 {
                return None;
            }
            let k = std::f64::consts::SQRT_2 * n;
            let sp = k / dp;
            let sq = k / dq;
            let mut normal = [[0.; 8]; 8];
            let mut rhs = [0.; 8];
            let mut add = |r: Vector, v: f64| {
                for (i, &ri) in r.iter().enumerate() {
                    if ri == 0. {
                        continue;
                    }
                    rhs[i] += ri * v;
                    for (dst, rj) in normal[i].iter_mut().zip(r) {
                        *dst += ri * rj;
                    }
                }
            };
            for (p, q) in centered() {
                let Point(x, y) = p * sp;
                let Point(u, v) = q * sq;
                add([x, y, 1., 0., 0., 0., -x * u, -y * u], u);
                add([0., 0., 0., x, y, 1., -x * v, -y * v], v);
            }
            let mut h = ID;
            h[..8].copy_from_slice(&solve(normal, rhs, 8)?);
            let tp = [sp, 0., -sp * mx, 0., sp, -sp * my, 0., 0., 1.];
            let tq = [1. / sq, 0., mu, 0., 1. / sq, mv, 0., 0., 1.];
            Some(normalize(mul(tq, mul(h, tp))))
        }
    }
}

pub(super) fn sane(m: &Mat, size: Size) -> bool {
    if !m.iter().all(|v| v.is_finite()) {
        return false;
    }
    let mut placed = corners(size);
    for p in &mut placed {
        if !(0.25..=4.).contains(&(m[6] * p.0 + m[7] * p.1 + m[8])) {
            return false;
        }
        *p = project(m, *p);
    }
    let mut sign = 0.;
    let mut lo = f64::INFINITY;
    let mut hi = 0f64;
    for i in 0..4 {
        let side = placed[(i + 1) % 4] - placed[i];
        let cross = side.cross(placed[(i + 2) % 4] - placed[(i + 1) % 4]);
        if cross == 0. || (i != 0 && cross.signum() != sign) {
            return false;
        }
        sign = cross.signum();
        let k = side.len() / size[i % 2] as f64;
        if !(0.125..=8.).contains(&k) {
            return false;
        }
        lo = lo.min(k);
        hi = hi.max(k);
    }
    hi / lo < 4.
}

struct Fit {
    kind: Kind,
    h: Mat,
    keep: Vec<usize>,
}
impl Fit {
    fn count(&self) -> usize {
        self.keep.len()
    }
    fn confident(&self, pairs: &Pairs, target: Size) -> bool {
        if self.count() < 10 {
            return false;
        }
        let inside = pairs
            .iter()
            .filter(|(p, _)| {
                let Point(x, y) = project(&self.h, *p);
                x >= 0. && y >= 0. && x < target[0] as f64 && y < target[1] as f64
            })
            .count();
        self.count() as f64 > 5.9 + 0.22 * inside as f64
    }
    fn spread(&self, pairs: &Pairs, [w, h]: Size) -> bool {
        let mut x0 = f64::INFINITY;
        let mut x1 = f64::NEG_INFINITY;
        let mut y0 = x0;
        let mut y1 = x1;
        for &i in &self.keep {
            let Point(x, y) = pairs[i].0;
            x0 = x0.min(x);
            x1 = x1.max(x);
            y0 = y0.min(y);
            y1 = y1.max(y);
        }
        x1 - x0 >= w as f64 * 0.4 && y1 - y0 >= h as f64 * 0.4
    }
}
fn estimate(kind: Kind, pairs: &Pairs, limit: f64, size: Size, rng: &mut Random) -> Option<Fit> {
    let n = pairs.len();
    let need = kind.need();
    if n < need + 3 {
        return None;
    }
    let threshold = limit * limit;
    let mut best = None;
    let mut count = 0;
    let mut pick = [0; 4];
    let max = [300, 1500, 2500, 4000][need - 1];
    let mut tries = max;
    let mut t = 0;
    let inside = |m: &Mat, i: usize| {
        let (p, q) = pairs[i];
        let d = project(m, p) - q;
        d.dot(d) < threshold
    };
    while t < tries {
        t += 1;
        let mut close = false;
        for i in 0..need {
            let mut k = rng.draw(n);
            while pick[..i].contains(&k) {
                k = rng.draw(n);
            }
            pick[i] = k;
            for &j in &pick[..i] {
                if (pairs[k].0 - pairs[j].0).len() < limit * 4. {
                    close = true;
                }
            }
        }
        if close {
            continue;
        }
        let Some(h) = fit(kind, pairs, &pick[..need]).filter(|m| sane(m, size)) else {
            continue;
        };
        let score = (0..n).filter(|&i| inside(&h, i)).count();
        if score > count {
            count = score;
            best = Some(h);
            let share = count as f64 / n as f64;
            let needed = 0.001f64.ln() / (1. - share.powi(need as i32)).max(1e-12).ln();
            tries = max.min(t.max(needed.ceil() as usize));
        }
    }
    let mut h = best?;
    let inliers = |m: &Mat| (0..n).filter(|&i| inside(m, i)).collect::<Vec<_>>();
    let mut keep = inliers(&h);
    for _ in 0..5 {
        let Some(next) = fit(kind, pairs, &keep).filter(|m| sane(m, size)) else {
            break;
        };
        let better = inliers(&next);
        if better.len() < keep.len() {
            break;
        }
        let same = better.len() == keep.len();
        h = next;
        keep = better;
        if same {
            break;
        }
    }
    Some(Fit { kind, h, keep })
}

pub(super) struct Link {
    pub h: Mat,
    pub count: usize,
    pub kind: Kind,
    pub spread: f64,
    pub resized: bool,
}
pub(super) fn between(
    moving: &Item,
    target: &Item,
    wanted: Option<Kind>,
    scale: f64,
    rng: &mut Random,
) -> Option<Link> {
    let size = moving.full;
    let pairs = features::matches(&moving.details, &target.details);
    if pairs.len() < 8 {
        return None;
    }
    let mut ok = Vec::new();
    for limit in [3., 7.5, 15.] {
        for kind in [Shift, Similarity, Affine, Projective] {
            if let Some(model) = estimate(kind, &pairs, limit / scale, size, rng)
                && model.confident(&pairs, target.full)
                && (limit == 3. || model.spread(&pairs, size))
            {
                ok.push(model);
            }
        }
        if !ok.is_empty() {
            break;
        }
    }
    let most = ok.iter().map(Fit::count).max()?;
    let enough = |m: &&Fit| m.count() as f64 >= most as f64 * 0.97;
    let chosen = ok.iter().find(enough)?;
    let mut kind = chosen.kind;
    let mut count = chosen.count();
    let mut h = chosen.h;
    let mut resized = false;
    if let Some(want) = wanted.filter(|&k| k != kind) {
        let picks = &ok.iter().find(|f| f.count() == most)?.keep;
        h = if let Some(own) = ok.iter().find(|f| f.kind == want && enough(f)) {
            own.h
        } else {
            fit(want, &pairs, picks)?
        };
        if !sane(&h, size) {
            return None;
        }
        kind = want;
        count = most;
        if want == Shift
            && let Some(scaled) = fit(Similarity, &pairs, picks)
            && sane(&scaled, size)
            && apart(&scaled, &h, corners(size)) > 3.
        {
            h = scaled;
            kind = Similarity;
            resized = true;
        }
    }
    let mut spread = 0.;
    let mut off = Vec::with_capacity(pairs.len());
    let mut near = Vec::with_capacity(pairs.len());
    for _ in 0..8 {
        off.clear();
        near.clear();
        for &(p, q) in &pairs {
            let d = (project(&h, p) - q).len();
            off.push(d);
            if d < 15. / scale {
                near.push(d);
            }
        }
        if near.len() < kind.need() * 4 {
            break;
        }
        let mid = near.len() / 2;
        spread = 1.4826 * *near.select_nth_unstable_by(mid, f64::total_cmp).1;
        let keep = off
            .iter()
            .enumerate()
            .filter_map(|(i, &d)| (d < (3. / scale).max(2.5 * spread)).then_some(i))
            .collect::<Vec<_>>();
        let Some(next) = fit(kind, &pairs, &keep).filter(|m| sane(m, size)) else {
            break;
        };
        let change = apart(&next, &h, corners(size));
        h = next;
        if change < 0.05 {
            break;
        }
    }
    Some(Link {
        h,
        count,
        kind,
        spread,
        resized,
    })
}
