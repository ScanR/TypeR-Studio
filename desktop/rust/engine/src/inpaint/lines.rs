//! Restore lines that cross the measured screentone. First pair compatible
//! endpoints by their tangents. Then join corners and T-junctions.
use super::{grid::Point, level::dilate, screen::Region};
use crate::byte;
use std::array;

struct Segment {
    center: Point,
    direction: Point,
    last: f64,
    width: f64,
    span: f64,
    line: bool,
    pixels: Vec<usize>,
}

struct End {
    p: Point,
    direction: Point,
    width: f64,
    rgb: [f64; 3],
    pixels: Vec<usize>,
    sure: bool,
}
fn coords(i: usize, w: usize) -> Point {
    Point((i % w) as f64, (i / w) as f64)
}
fn pixel(p: Point, w: usize, h: usize) -> Option<usize> {
    let x = (p.0 + 0.5).floor();
    let y = (p.1 + 0.5).floor();
    (x >= 0. && y >= 0. && x < w as f64 && y < h as f64).then(|| y as usize * w + x as usize)
}

fn segment(input: &[usize], w: usize, tip: Point, r: f64) -> Option<Segment> {
    let mut pixels = Vec::new();
    let mut center = Point::default();
    for &i in input {
        let p = coords(i, w);
        if (p - tip).dot(p - tip) > r * r {
            continue;
        }
        center = center + p;
        pixels.push(i);
    }
    if pixels.len() < 8 {
        return None;
    }
    center = center.div(pixels.len() as f64);
    let (mut xx, mut xy, mut yy) = (0., 0., 0.);
    for &i in &pixels {
        let Point(x, y) = coords(i, w) - center;
        xx += x * x;
        xy += x * y;
        yy += y * y;
    }
    let angle = 0.5 * (2. * xy).atan2(xx - yy);
    let mut direction = Point(angle.cos(), angle.sin());
    if (tip - center).dot(direction) < 0. {
        direction = direction * (-1.);
    }
    let Point(x, y) = direction;
    let along = xx * x * x + 2. * xy * x * y + yy * y * y;
    let across = xx + yy - along;
    let position = |i| (coords(i, w) - center).dot(direction);
    let mut first = f64::INFINITY;
    let mut last = f64::NEG_INFINITY;
    for &i in &pixels {
        let v = position(i);
        first = first.min(v);
        last = last.max(v);
    }
    let span = last - first;
    let mut slices = vec![0usize; span as usize + 1];
    for &i in &pixels {
        slices[(position(i) - first) as usize] += 1;
    }
    slices.retain(|&v| v > 0);
    slices.sort_unstable();
    let thin = slices[slices.len() * 8 / 10];
    let width = if thin < 6 {
        thin
    } else {
        slices[slices.len() * 9 / 10]
    } as f64;
    let line = span >= 8. && span >= 2.5 * width && across <= 0.12 * along;
    Some(Segment {
        center,
        direction,
        last,
        width,
        span,
        line,
        pixels,
    })
}

fn endpoint(region: &Region<'_>, input: &[usize], tip: Point) -> Option<End> {
    let mut best = None;
    let mut previous = 0;
    for radius in [22., 44., 88.] {
        let Some(found) = segment(input, region.w, tip, radius) else {
            break;
        };
        if found.pixels.len() == previous {
            break;
        }
        previous = found.pixels.len();
        if found.line {
            best = Some(found);
        } else if best.is_some() {
            break;
        }
        if best.as_ref().is_some_and(|s| radius >= 4. * s.width) {
            break;
        }
    }
    let Segment {
        center,
        direction,
        last,
        width,
        span,
        pixels,
        ..
    } = best?;
    if width > 40. {
        return None;
    }
    let mut colors: Vec<_> = pixels.iter().map(|&i| region.gray[i]).collect();
    let mid = colors.len() / 2;
    let core = *colors.select_nth_unstable_by(mid, f32::total_cmp).1;
    let mut rgb = [0.; 3];
    let mut count = 0;
    for &i in &pixels {
        if region.gray[i] > core {
            continue;
        }
        let j = 4 * region.at(i);
        for (sum, &v) in rgb.iter_mut().zip(&region.data[j..]) {
            *sum += f64::from(v);
        }
        count += 1;
    }
    Some(End {
        p: if width < 6. {
            center + direction * last
        } else {
            tip
        },
        direction,
        width,
        rgb: rgb.map(|v| v / f64::from(count)),
        pixels,
        sure: span >= 16f64.max(3. * width),
    })
}

fn ends(region: &Region<'_>, extra: &[u8], dark: f64) -> Vec<End> {
    let Region { w, h, pitch, .. } = *region;
    let n = w * h;
    let mut seen = vec![0u8; n];
    let mut ends = vec![];
    let long = (1.5 * pitch).round().max(10.) as u16;
    let beside = dilate(extra, w, h, (0.45 * pitch).ceil().clamp(2., 6.) as usize);
    for seed in 0..n {
        if extra[seed] == 0 || seen[seed] != 0 {
            continue;
        }
        let mut piece = vec![seed];
        let mut own = vec![];
        seen[seed] = 1;
        let mut k = 0;
        while k < piece.len() && piece.len() < 60_000 {
            let i = piece[k];
            k += 1;
            if extra[i] != 0 {
                own.push(i);
            }
            region.adjacent(i, |j| {
                if seen[j] != 0 || region.hole[j] != 0 || region.used[j] == 0 {
                    return;
                }
                if extra[j] == 0 && !(f64::from(region.gray[j]) < dark && beside[j] != 0) {
                    return;
                }
                seen[j] = 1;
                piece.push(j);
            });
        }
        let reach = own.iter().map(|&i| region.far[i]).max().unwrap_or(0);
        let tips: Vec<_> = own
            .iter()
            .copied()
            .filter(|&i| region.far[i] <= 3)
            .collect();
        if tips.is_empty() || tips.len() > 4000 {
            continue;
        }
        let mut group = vec![false; tips.len()];
        let mut centers = vec![];
        for start in 0..tips.len() {
            if group[start] {
                continue;
            }
            let mut queue = vec![start];
            let mut p = Point::default();
            group[start] = true;
            let mut index = 0;
            while index < queue.len() {
                let a = coords(tips[queue[index]], w);
                p = p + a;
                index += 1;
                for o in 0..tips.len() {
                    if group[o] {
                        continue;
                    }
                    let Point(dx, dy) = coords(tips[o], w) - a;
                    if dx.abs() > 3. || dy.abs() > 3. {
                        continue;
                    }
                    group[o] = true;
                    queue.push(o);
                }
            }
            centers.push(p.div(queue.len() as f64));
        }
        if reach < long && centers.len() < 2 {
            continue;
        }
        for tip in centers {
            if let Some(end) = endpoint(region, &own, tip) {
                ends.push(end);
            }
        }
    }
    ends
}

fn curve(a: &End, b: &End, t: f64, straight: bool) -> Point {
    if straight {
        return a.p + (b.p - a.p) * t;
    }
    let length = (b.p - a.p).len();
    let h00 = 2. * t * t * t - 3. * t * t + 1.;
    let h10 = t * t * t - 2. * t * t + t;
    let h01 = -2. * t * t * t + 3. * t * t;
    let h11 = t * t * t - t * t;
    a.p * h00 + a.direction * h10 * length + b.p * h01 - b.direction * h11 * length
}
pub(super) struct Lines {
    pub wall: Vec<u8>,
    pub over: Vec<[u8; 4]>,
    near: Vec<u8>,
    drawn: bool,
}
impl Lines {
    fn stroke(
        &mut self,
        region: &Region<'_>,
        a: &End,
        b: &End,
        length: f64,
        point: impl Fn(f64) -> Point,
    ) {
        for &i in a.pixels.iter().chain(&b.pixels) {
            self.wall[i] = 1;
        }
        self.drawn = true;
        let steps = (length * 2.).ceil() as usize + 1;
        let (w, h) = (region.w as i32, region.h as i32);
        for k in 0..=steps {
            let t = k as f64 / steps as f64;
            let p = point(t);
            let half = (a.width * (1. - t) + b.width * t) / 2.;
            let span = (half + 1.).ceil() as i32;
            let (x, y) = ((p.0 + 0.5).floor() as i32, (p.1 + 0.5).floor() as i32);
            for y in (y - span).max(0)..=(y + span).min(h - 1) {
                for x in (x - span).max(0)..=(x + span).min(w - 1) {
                    let alpha = (half + 0.5 - (Point(f64::from(x), f64::from(y)) - p).len())
                        .clamp(0., 1.)
                        * 255.;
                    let i = (y * w + x) as usize;
                    if alpha >= 128. {
                        self.wall[i] = 1;
                    }
                    self.near[i] = 1;
                    if region.hole[i] != 0 && alpha > f64::from(self.over[i][3]) {
                        self.over[i] = array::from_fn(|c| {
                            if c == 3 {
                                byte(alpha)
                            } else {
                                byte(a.rgb[c] * (1. - t) + b.rgb[c] * t)
                            }
                        });
                    }
                }
            }
        }
    }
    fn along(&mut self, region: &Region<'_>, end: &End, length: f64) {
        self.stroke(region, end, end, length, |t| {
            end.p + end.direction * length * t
        });
    }
}
pub(super) fn restore(region: &Region<'_>, extra: &[u8], dark: f64) -> Option<Lines> {
    let ends = ends(region, extra, dark);
    if ends.len() < 2 {
        return None;
    }
    let (w, h) = (region.w, region.h);
    let mut slivers = vec![0u8; w * h];
    for end in &ends {
        if !end.sure {
            for &i in &end.pixels {
                slivers[i] = 1;
            }
        }
    }
    let under = dilate(&slivers, w, h, 3);
    let mut pairs = Vec::new();
    for (i, a) in ends.iter().enumerate() {
        for (j, b) in ends.iter().enumerate().skip(i + 1) {
            let reach = (b.p - a.p).len();
            if reach < 3. || a.width.max(b.width) > 2.2 * a.width.min(b.width) {
                continue;
            }
            let bend =
                |a: &End, b: &End| (a.direction.dot(b.p - a.p) / reach).clamp(-1., 1.).acos();
            let ba = bend(a, b);
            let bb = bend(b, a);
            if ba > 0.45 || bb > 0.45 || ba + bb > 0.7 {
                continue;
            }
            let steps = reach.ceil().max(4.) as usize;
            let mut within = 0;
            for k in 0..=steps {
                let p = curve(a, b, k as f64 / steps as f64, false);
                if pixel(p, w, h)
                    .is_some_and(|q| region.far[q] <= 4 || (a.sure && b.sure && under[q] != 0))
                {
                    within += 1;
                }
            }
            if f64::from(within) < 0.9 * (steps + 1) as f64 {
                continue;
            }
            let cost = ba + bb + reach / 2000. + if a.sure && b.sure { 0. } else { 10. };
            pairs.push((cost, i, j, ba < 0.12 && bb < 0.12));
        }
    }
    pairs.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut taken = vec![false; ends.len()];
    let mut lines = Lines {
        wall: vec![0; w * h],
        over: vec![[0; 4]; w * h],
        near: vec![0; w * h],
        drawn: false,
    };
    for (_, i, j, straight) in pairs {
        if taken[i] || taken[j] {
            continue;
        }
        for k in [i, j] {
            if !ends[k].sure && pixel(ends[k].p, w, h).is_some_and(|q| lines.near[q] != 0) {
                taken[k] = true;
            }
        }
        if taken[i] || taken[j] {
            continue;
        }
        taken[i] = true;
        taken[j] = true;
        let (a, b) = (&ends[i], &ends[j]);
        lines.stroke(region, a, b, (b.p - a.p).len(), |t| {
            curve(a, b, t, straight)
        });
    }
    let inside = |p| pixel(p, w, h).filter(|&i| region.far[i] <= 4);
    let stays = |end: &End, length: f64| {
        (0..=length as usize)
            .step_by(2)
            .all(|s| inside(end.p + end.direction * s as f64).is_some())
    };
    let mut meets = Vec::new();
    for (i, a) in ends.iter().enumerate() {
        if taken[i] || !a.sure {
            continue;
        }
        for (j, b) in ends.iter().enumerate().skip(i + 1) {
            if taken[j] || !b.sure {
                continue;
            }
            let cross = a.direction.cross(b.direction);
            if cross.abs() < 0.3 {
                continue;
            }
            let sa = (b.p - a.p).cross(b.direction) / cross;
            let sb = (b.p - a.p).cross(a.direction) / cross;
            if !(2.0..=300.).contains(&sa)
                || !(2.0..=300.).contains(&sb)
                || !stays(a, sa)
                || !stays(b, sb)
            {
                continue;
            }
            meets.push((sa + sb, i, j, sa, sb));
        }
    }
    meets.sort_by(|a, b| a.0.total_cmp(&b.0));
    for (_, i, j, sa, sb) in meets {
        if taken[i] || taken[j] {
            continue;
        }
        taken[i] = true;
        taken[j] = true;
        lines.along(region, &ends[i], sa);
        lines.along(region, &ends[j], sb);
    }
    for (i, end) in ends.iter().enumerate() {
        if taken[i] || !end.sure {
            continue;
        }
        let mut gone = end.width + 2.;
        while gone < 300. {
            let Some(j) = inside(end.p + end.direction * gone) else {
                break;
            };
            if lines.wall[j] != 0 {
                lines.along(region, end, gone);
                break;
            }
            gone += 0.5;
        }
    }
    lines.drawn.then_some(lines)
}
