use super::*;

struct Mask {
    w: usize,
    h: usize,
    origin: Point,
    cover: Vec<u8>,
    edges: Vec<[usize; 2]>,
    top: usize,
    bottom: usize,
}
impl Mask {
    fn new(w: usize, h: usize, origin: Point) -> Self {
        Self {
            w,
            h,
            origin,
            // A fill with no stroked outline never needs this plane.
            cover: Vec::new(),
            edges: vec![[w, 0]; h],
            top: h,
            bottom: 0,
        }
    }
    fn disc(&mut self, cx: f64, cy: f64, r: f64, soft: bool, budget: &mut Budget) -> Option<()> {
        if r <= 0.05 {
            return Some(());
        }
        let cx = cx - self.origin[0];
        let cy = cy - self.origin[1];
        let top = ((cy - r - 1.) as usize).min(self.h);
        let bottom = (((cy + r + 1.).ceil() + 1.) as usize).min(self.h);
        let left = ((cx - r - 1.) as usize).min(self.w);
        let right = (((cx + r + 1.).ceil() + 1.) as usize).min(self.w);
        if left >= right || top >= bottom {
            return Some(());
        }
        budget.take((bottom - top) * (right - left))?;
        if self.cover.is_empty() {
            self.cover.resize(self.w * self.h, 0);
        }
        self.top = self.top.min(top);
        self.bottom = self.bottom.max(bottom);
        let outer = if soft { r + 0.5 } else { r };
        for y in top..bottom {
            let dy = y as f64 + 0.5 - cy;
            // Keep the original f64 coverage test on the boundary.
            let span = (outer * outer - dy * dy).max(0.).sqrt();
            let left = left.max((cx - span) as usize);
            let right = right.min((cx + span).ceil() as usize);
            if left >= right {
                continue;
            }
            let range = &mut self.edges[y];
            range[0] = range[0].min(left);
            range[1] = range[1].max(right);
            let row = &mut self.cover[y * self.w..(y + 1) * self.w];
            let fringe = |offset: usize, data: &mut [u8]| {
                for (i, c) in data.iter_mut().enumerate() {
                    if *c == 255 {
                        continue;
                    }
                    let dx = (offset + i) as f64 + 0.5 - cx;
                    let d = (dx * dx + dy * dy).sqrt();
                    let strength = if soft {
                        ((r - d + 0.5) * 255.) as u8
                    } else if d <= r {
                        255
                    } else {
                        0
                    };
                    *c = (*c).max(strength);
                }
            };
            let data = &mut row[left..right];
            if right - left < 8 {
                fringe(left, data);
                continue;
            }
            let radius = r - 0.5;
            let inner = if soft {
                (radius * radius - dy * dy).max(0.).sqrt()
            } else {
                span
            };
            // Each of these whole columns lies within the solid circle.
            // Leave both borders to the same floating-point coverage test.
            let lo = left.max((cx - inner).ceil() as usize);
            let hi = right.min((cx + inner) as usize);
            if hi <= lo {
                fringe(left, data);
                continue;
            }
            data[lo - left..hi - left].fill(255);
            fringe(left, &mut data[..lo - left]);
            fringe(hi, &mut data[hi - left..]);
        }
        Some(())
    }
    fn stroke(&mut self, item: &Drawing, style: &pen::Style, budget: &mut Budget) -> Option<()> {
        let width = |v: &Vertex, work: &mut Budget| Some(item.pen.radius * style.width(v, work)?);
        let first = item.line.first()?;
        let mut a = first;
        let mut ra = width(a, budget)?;
        for b in item
            .line
            .iter()
            .skip(1)
            .chain(item.filled().then_some(first))
        {
            let rb = width(b, budget)?;
            let dx = b.p[0] - a.p[0];
            let dy = b.p[1] - a.p[1];
            let steps = ((hypot(dx, dy) / (ra.min(rb) / 3.).max(0.5)).ceil() as usize).max(1);
            budget.take(steps)?;
            for k in 0..steps {
                let t = k as f64 / steps as f64;
                self.disc(
                    a.p[0] + dx * t,
                    a.p[1] + dy * t,
                    ra + (rb - ra) * t,
                    style.soft,
                    budget,
                )?;
            }
            a = b;
            ra = rb;
        }
        self.disc(a.p[0], a.p[1], ra, style.soft, budget)
    }
}

struct Edge {
    a: Point,
    b: Point,
    sign: i32,
}
// Nonzero winding at pixel centres. The intersection order is stable
// for coincident edges; zero-width intervals do not contribute twice.
fn spans(
    item: &Drawing,
    mask: &Mask,
    budget: &mut Budget,
    mut apply: impl FnMut(usize, usize),
) -> Option<()> {
    let [x0, y0] = mask.origin;
    let mut edges = Vec::new();
    let mut prev = item.line.last()?.p;
    let mut last = 0;
    for v in &item.line {
        let next = v.p;
        if prev[1] != next[1] {
            let (a, b, sign) = if prev[1] < next[1] {
                (prev, next, 1)
            } else {
                (next, prev, -1)
            };
            last = last.max(((b[1] - y0).ceil() as usize + 1).min(mask.h));
            edges.push(Edge {
                a: [a[0] - x0, a[1] - y0],
                b: [b[0] - x0, b[1] - y0],
                sign,
            });
        }
        prev = next;
    }
    if edges.is_empty() {
        return Some(());
    }
    edges.sort_by(|a, b| a.a[1].total_cmp(&b.a[1]));
    let mut live: Vec<&Edge> = Vec::new();
    let mut hits = Vec::new();
    let mut start = 0;
    for y in edges[0].a[1].floor() as usize..last {
        let cy = y as f64 + 0.5;
        while start < edges.len() && edges[start].a[1] <= cy {
            live.push(&edges[start]);
            start += 1;
        }
        hits.clear();
        live.retain(|e| e.b[1] > cy);
        budget.take(live.len())?;
        for e in live.iter().rev() {
            let x = e.a[0] + ((e.b[0] - e.a[0]) * (cy - e.a[1])) / (e.b[1] - e.a[1]);
            hits.push((x, e.sign));
        }
        hits.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut winding = 0;
        for pair in hits.windows(2) {
            winding += pair[0].1;
            if winding == 0 {
                continue;
            }
            let lo = (pair[0].0 - 0.5).ceil() as usize;
            let hi = ((pair[1].0 - 0.5).ceil() as usize).min(mask.w);
            if lo < hi {
                budget.take(hi - lo)?;
                apply(y * mask.w + lo, y * mask.w + hi);
            }
        }
    }
    Some(())
}
// The non-zero winding spans of one balloon are disjoint. A bit can
// therefore be toggled twice to hide its own fill while drawing its
// border. The interiors shared with other balloons stay hidden.
#[derive(Clone, Copy, Default)]
struct Interiors {
    filled: u64,
    shared: u64,
}
impl Interiors {
    fn span<const OUTLINE: bool>(map: &mut [Self], start: usize, end: usize) {
        let first = start / 64;
        let last = (end - 1) / 64;
        for (i, word) in map[first..=last].iter_mut().enumerate() {
            let at = (i + first) * 64;
            let bits = (u64::MAX << start.saturating_sub(at))
                & (u64::MAX >> (at + 64).saturating_sub(end));
            if OUTLINE {
                word.filled ^= bits & !word.shared;
            } else {
                word.shared |= word.filled & bits;
                word.filled |= bits;
            }
        }
    }
}

pub(super) struct Canvas<'a> {
    mask: Mask,
    alpha: &'a mut [u8],
    gray: &'a mut [u8],
    inside: Vec<Interiors>,
}
impl<'a> Canvas<'a> {
    pub(super) fn new(
        w: usize,
        h: usize,
        x: f64,
        y: f64,
        alpha: &'a mut [u8],
        gray: &'a mut [u8],
    ) -> Self {
        Self {
            mask: Mask::new(w, h, [x, y]),
            alpha,
            gray,
            inside: Vec::new(),
        }
    }
    pub(super) fn fill(&mut self, item: &Drawing, budget: &mut Budget) -> Option<()> {
        let union = item.kind == Kind::Balloon;
        if union && self.inside.is_empty() {
            self.inside
                .resize(self.alpha.len().div_ceil(64), Interiors::default());
        }
        spans(item, &self.mask, budget, |from, to| {
            self.alpha[from..to].fill(255);
            self.gray[from..to].fill(item.fill);
            if union {
                Interiors::span::<false>(&mut self.inside, from, to);
            }
        })
    }
    pub(super) fn trace(
        &mut self,
        draw: &Drawing,
        style: &pen::Style,
        budget: &mut Budget,
    ) -> Option<()> {
        let mask = &mut self.mask;
        mask.stroke(draw, style, budget)?;
        if mask.top >= mask.bottom {
            return Some(());
        }
        let union = draw.kind == Kind::Balloon;
        // Temporarily tag this balloon's own span. This avoids an
        // additional full-page stencil for every vector layer.
        if union {
            spans(draw, mask, budget, |from, to| {
                Interiors::span::<true>(&mut self.inside, from, to);
            })?;
        }
        let strength = if draw.opacity == 0. {
            1.
        } else {
            draw.opacity.clamp(0., 1.)
        };
        for y in mask.top..mask.bottom {
            let [left, right] = mask.edges[y];
            if left >= right {
                continue;
            }
            budget.take(right - left)?;
            for i in y * mask.w + left..y * mask.w + right {
                let coverage = std::mem::take(&mut mask.cover[i]);
                if coverage == 0 || union && self.inside[i / 64].filled & (1 << (i % 64)) != 0 {
                    continue;
                }
                let c = f64::from(coverage) / 255. * strength;
                if c == 1. {
                    self.gray[i] = draw.pen.ink;
                    self.alpha[i] = 255;
                    continue;
                }
                let a = f64::from(self.alpha[i]) / 255.;
                let total = c + a * (1. - c);
                self.gray[i] = ((f64::from(draw.pen.ink) * c
                    + f64::from(self.gray[i]) * a * (1. - c))
                    / total)
                    .round() as u8;
                self.alpha[i] = (total * 255.).round() as u8;
            }
            mask.edges[y] = [mask.w, 0];
        }
        mask.top = mask.h;
        mask.bottom = 0;
        if union {
            spans(draw, mask, budget, |from, to| {
                Interiors::span::<true>(&mut self.inside, from, to);
            })?;
        }
        Some(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clipped_disc_rows_keep_all_boundaries_and_partial_coverage() {
        for soft in [false, true] {
            for r in [
                0.0625,
                0.499999999,
                0.5,
                0.75,
                1.,
                2.5,
                3.125,
                6.,
                21.5,
                6000.,
            ] {
                for (cx, cy) in [
                    (-1.25, 0.),
                    (0., 0.5),
                    (4.5, 7.5),
                    (5.00000000001, 4.),
                    (7.5, 8.99999999999),
                    (14.21, 14.234),
                    (15.5, 14.5),
                    (5998.5, -12.),
                ] {
                    let mut mask = Mask::new(15, 14, [0., 0.]);
                    mask.disc(cx, cy, r, soft, &mut Budget(MAX_WORK)).unwrap();
                    for i in 0..15 * 14 {
                        let got = mask.cover.get(i).copied().unwrap_or_default();
                        let dx = (i % 15) as f64 + 0.5 - cx;
                        let dy = (i / 15) as f64 + 0.5 - cy;
                        let d = (dx * dx + dy * dy).sqrt();
                        let expected = if soft {
                            ((r - d + 0.5).clamp(0., 1.) * 255.) as u8
                        } else {
                            u8::from(d <= r) * 255
                        };
                        assert_eq!(
                            got, expected,
                            "pixel {i}, center {cx} {cy}, radius {r}, soft {soft}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn overlapping_discs_clip_and_preserve_every_coverage_level() {
        let w = 137;
        let h = 89;
        let origin = [-19., 10.];
        let mut seed = 0x9fe5_75c7u32;
        let mut next = || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            f64::from(seed) / 4294967296.
        };
        let mut mask = Mask::new(w, h, origin);
        assert!(mask.cover.is_empty());
        // A shape entirely off the page must not allocate a bitmap.
        let mut budget = Budget(MAX_WORK);
        mask.disc(-40., 0., 5., true, &mut budget).unwrap();
        assert!(mask.cover.is_empty());
        let mut expected = vec![0u8; w * h];
        for i in 0..376 {
            let soft = i % 3 != 0;
            let x = (next() - 0.15) * w as f64 * 1.3;
            let y = (next() - 0.15) * h as f64 * 1.3;
            let r = 0.1 + next() * if i % 17 == 0 { 82. } else { 22. };
            let cx = x + origin[0];
            let cy = y + origin[1];
            if i % 7 == 0 {
                expected.fill(0);
                mask.cover.fill(0);
            }
            mask.disc(cx, cy, r, soft, &mut budget).unwrap();
            expected.iter_mut().enumerate().for_each(|(at, c)| {
                let dx = (at % w) as f64 + 0.5 - (cx - origin[0]);
                let dy = (at / w) as f64 + 0.5 - (cy - origin[1]);
                let d = (dx * dx + dy * dy).sqrt();
                let level = if soft {
                    ((r - d + 0.5).clamp(0., 1.) * 255.) as u8
                } else {
                    u8::from(d <= r) * 255
                };
                *c = (*c).max(level);
                assert_eq!(
                    mask.cover.get(at).copied().unwrap_or_default(),
                    *c,
                    "disc {i}, pixel {at}"
                );
            });
        }
    }

    #[test]
    fn coverage_matches_the_general_over_operator_on_every_alpha_pair() {
        let w = 261;
        let h = 256;
        for opacity in [
            0.,
            1.,
            0.875,
            0.037,
            0.5,
            0.64,
            -0.01,
            1.3,
            1e-15,
            f64::from_bits(1),
        ] {
            let draw = Drawing {
                kind: Kind::Stroke,
                fill: 0,
                pen: Pen {
                    radius: 0.,
                    style: 0,
                    ink: 143,
                },
                opacity,
                line: vec![Vertex {
                    p: [0., 0.],
                    pressure: 1.,
                    taper: 1.,
                }],
            };
            let mut alpha = vec![0; w * h];
            let mut gray = vec![0; w * h];
            let mut canvas = Canvas::new(w, h, 0., 0., &mut alpha, &mut gray);
            // Exercise unaligned spans and trailing samples.
            let coverage = |x: usize| {
                if (3..w - 2).contains(&x) {
                    (x - 3) as u8
                } else {
                    0
                }
            };
            canvas.mask.cover.resize(w * h, 0);
            canvas.mask.top = 0;
            canvas.mask.bottom = h;
            for y in 0..h {
                canvas.mask.edges[y] = [2, w - 1];
                for x in 0..w {
                    let i = y * w + x;
                    canvas.mask.cover[i] = coverage(x);
                    canvas.alpha[i] = y as u8;
                    canvas.gray[i] = i.wrapping_mul(71) as u8;
                }
            }
            canvas
                .trace(&draw, &pen::Style::default(), &mut Budget(MAX_WORK))
                .unwrap();
            let strength = if opacity == 0. {
                1.
            } else {
                opacity.clamp(0., 1.)
            };
            for y in 0..h {
                for x in 0..w {
                    let i = y * w + x;
                    let original = i.wrapping_mul(71) as u8;
                    let amount = coverage(x);
                    let (ink, a) = if amount == 0 {
                        (original, y as u8)
                    } else {
                        let c = f64::from(amount) / 255. * strength;
                        let a = y as f64 / 255.;
                        let total = c + a * (1. - c);
                        let value = (143. * c + f64::from(original) * a * (1. - c)) / total;
                        (value.round() as u8, (total * 255.).round() as u8)
                    };
                    assert_eq!(
                        (canvas.gray[i], canvas.alpha[i], canvas.mask.cover[i]),
                        (ink, a, 0),
                        "pixel {x} {y} @ {opacity}"
                    );
                }
            }
        }
    }

    #[test]
    fn drawing_a_border_excludes_only_its_own_fill() {
        let spans = [
            (4, 64),
            (64, 128),
            (74, 191),
            (3, 5),
            (128, 191),
            (172, 271),
        ];
        let mut coverage = vec![Interiors::default(); 5];
        for (start, end) in spans {
            Interiors::span::<false>(&mut coverage, start, end);
        }
        let masked = |map: &[Interiors], i: usize| map[i / 64].filled & (1 << (i % 64)) != 0;
        for (n, (start, end)) in spans.into_iter().enumerate() {
            Interiors::span::<true>(&mut coverage, start, end);
            for i in 0..320 {
                let other = spans
                    .iter()
                    .enumerate()
                    .any(|(m, &(a, b))| m != n && (a..b).contains(&i));
                assert_eq!(masked(&coverage, i), other, "balloon {n}, pixel {i}");
            }
            Interiors::span::<true>(&mut coverage, start, end);
        }
        for i in 0..320 {
            assert_eq!(masked(&coverage, i), (3..271).contains(&i));
        }
    }
}
