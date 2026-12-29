use ttf_parser::OutlineBuilder;
type Planes<'a> = (
    super::outline::Style,
    [[Option<&'a Mask>; 2]; 2],
    Option<&'a mut super::overlay::Colours>,
    Option<&'a [[u8; 4]; 256]>,
);
#[derive(Clone, Copy, Default)]
struct Pt(f64, f64);
impl Pt {
    fn mid(self, p: Pt) -> Pt {
        Pt((self.0 + p.0) * 0.5, (self.1 + p.1) * 0.5)
    }
    fn flat(self, b: Pt, c: Pt) -> bool {
        let d = self.0 + c.0 - 2.0 * b.0;
        let e = self.1 + c.1 - 2.0 * b.1;
        d * d + e * e < 0.000625
    }
}
#[derive(Default)]
pub(super) struct Mask {
    w: usize,
    h: usize,
    origin: Pt,
    k: [f64; 2],
    deltas: Vec<f32>,
    start: Pt,
    at: Pt,
    budget: usize,
}
impl Mask {
    pub fn reset(&mut self, w: usize, h: usize) {
        self.w = w;
        self.h = h;
        self.budget = 16 * 1024 * 1024;
        let n = (w + 1) * h;
        self.deltas.clear();
        self.deltas.resize(n, 0.0);
    }
    pub fn origin(&mut self, x: f64, y: f64, k: [f64; 2]) {
        self.origin = Pt(x, y);
        self.k = k;
    }
    pub fn end(&mut self) {
        self.line(self.start);
    }
    fn project(&self, x: f32, y: f32) -> Pt {
        Pt(
            self.origin.0 + f64::from(x) * self.k[0],
            self.origin.1 - f64::from(y) * self.k[1],
        )
    }
    // A segment crossing a row adds its signed height to the coverage
    // of all pixels to its right. Store the first difference so this needs
    // only the two neighbours on short edges. Integrate the linear part
    // exactly between successive cell boundaries on the long edges.
    fn line(&mut self, end: Pt) {
        if self.budget == 0 {
            return;
        }
        let start = std::mem::replace(&mut self.at, end);
        if start.1 == end.1 {
            return;
        }
        let (p, q, sign) = if start.1 < end.1 {
            (start, end, 1.)
        } else {
            (end, start, -1.)
        };
        let cells = 1
            + (q.0 - p.0).abs().min(self.w as f64) as usize
            + (q.1 - p.1).min(self.h as f64) as usize;
        self.budget = self.budget.saturating_sub(cells);
        if self.budget == 0 {
            return;
        }
        let slope = (q.0 - p.0) / (q.1 - p.1);
        let width = self.w + 1;
        for j in (p.1.floor() as usize)..(q.1.ceil() as usize).min(self.h) {
            let t = p.1.max(j as f64);
            let b = q.1.min((j + 1) as f64);
            let a = p.0 + (t - p.1) * slope;
            let c = p.0 + (b - p.1) * slope;
            let l = a.min(c).clamp(0., self.w as f64);
            let r = a.max(c).clamp(0., self.w as f64);
            let row = &mut self.deltas[j * width..(j + 1) * width];
            let dy = (b - t) * sign;
            let i = l as usize;
            if i >= self.w {
                continue;
            }
            if r <= i as f64 + 1.0 {
                let u = dy * ((l + r) * 0.5 - i as f64);
                row[i] += (dy - u) as f32;
                row[i + 1] += u as f32;
            } else {
                let k = dy / (r - l);
                let last = r.ceil() as usize;
                let mut x = l;
                for n in i..last {
                    let right = r.min((n + 1) as f64);
                    let weight = k * (right - x);
                    let u = weight * ((x + right) * 0.5 - n as f64);
                    row[n] += (weight - u) as f32;
                    row[n + 1] += u as f32;
                    x = right;
                }
            }
        }
    }
    fn quad(&mut self, control: Pt, end: Pt, depth: usize) {
        if depth >= 12 || self.at.flat(control, end) {
            self.line(end);
            return;
        }
        let a = self.at.mid(control);
        let b = control.mid(end);
        self.quad(a, a.mid(b), depth + 1);
        self.quad(b, end, depth + 1);
    }
    fn cubic(&mut self, a: Pt, b: Pt, end: Pt, depth: usize) {
        if depth >= 12 || self.at.flat(a, b) && a.flat(b, end) {
            self.line(end);
            return;
        }
        let u = self.at.mid(a);
        let v = a.mid(b);
        let w = b.mid(end);
        let x = u.mid(v);
        let y = v.mid(w);
        self.cubic(u, x, x.mid(y), depth + 1);
        self.cubic(y, w, end, depth + 1);
    }
    // Resolve the union before shrinking. At small sizes one pixel may
    // straddle both sides of a narrow stem, covered by different copies.
    pub fn reduce(&mut self, n: usize) {
        let w = self.w / n;
        let h = self.h / n;
        let stride = self.w + 1;
        let norm = 1. / (n * n) as f32;
        for y in 0..h {
            let mut last = 0.;
            let mut running = [0f32; 4];
            for x in 0..w {
                let base = y * n * stride + x * n;
                let mut area = 0.;
                for (j, a) in running.iter_mut().take(n).enumerate() {
                    let at = base + j * stride;
                    for &step in &self.deltas[at..at + n] {
                        *a += step;
                        area += a.abs().min(1.);
                    }
                }
                let next = area * norm;
                self.deltas[y * (w + 1) + x] = next - last;
                last = next;
            }
        }
        self.w = w;
        self.h = h;
        self.deltas.truncate((w + 1) * h);
    }
    pub fn union(&mut self, other: &Self) {
        debug_assert_eq!((self.w, self.h), (other.w, other.h));
        let stride = self.w + 1;
        for (row, copy) in self
            .deltas
            .chunks_exact_mut(stride)
            .zip(other.deltas.chunks_exact(stride))
        {
            let (mut a, mut b, mut previous) = (0f32, 0f32, 0f32);
            for (dst, src) in row.iter_mut().zip(copy) {
                a += *dst;
                b += *src;
                let coverage = a.abs().max(b.abs());
                *dst = coverage - previous;
                previous = coverage;
            }
        }
    }
    // Joining forms of cursive letters share a short, horizontal stem.
    // Summing their winding integrals doubles the partially covered top
    // and bottom pixels. Resolve each letter first, then take the union
    // just over its bounds. Preserve the running sum beyond this glyph.
    pub fn joined(
        &mut self,
        local: &mut Self,
        path: &tiny_skia_path::Path,
        x: f64,
        y: f64,
        k: [f64; 2],
    ) -> Option<()> {
        let bounds = path.bounds();
        let x0 = ((x + f64::from(bounds.left()) * k[0]).floor() as usize).min(self.w);
        let x1 = ((x + f64::from(bounds.right()) * k[0]).ceil() as usize).min(self.w);
        let y0 = ((y - f64::from(bounds.bottom()) * k[1]).floor() as usize).min(self.h);
        let y1 = ((y - f64::from(bounds.top()) * k[1]).ceil() as usize).min(self.h);
        if x1 <= x0 || y1 <= y0 {
            return Some(());
        }
        let cost = (x1 + 1) * (y1 - y0);
        self.budget = self.budget.checked_sub(cost)?;
        local.reset(x1 - x0, y1 - y0);
        local.budget = self.budget;
        local.paint(path, x - x0 as f64, y - y0 as f64, k)?;
        self.budget = local.budget;
        for (dy, src) in local.deltas.chunks_exact(local.w + 1).enumerate() {
            let at = (y0 + dy) * (self.w + 1);
            let dst = &mut self.deltas[at..=at + x1];
            let mut original: f32 = dst[..x0].iter().sum();
            let mut previous = original;
            let mut ink = 0f32;
            for (out, &v) in dst[x0..x1].iter_mut().zip(src) {
                original += *out;
                ink += v;
                let next = if ink.abs() > original.abs() {
                    ink
                } else {
                    original
                };
                *out = next - previous;
                previous = next;
            }
            dst[x1] += original - previous;
        }
        Some(())
    }
    pub fn paint(
        &mut self,
        path: &tiny_skia_path::Path,
        x: f64,
        y: f64,
        k: [f64; 2],
    ) -> Option<()> {
        use tiny_skia_path::PathSegment::*;
        self.origin(x, y, k);
        for seg in path.segments() {
            match seg {
                MoveTo(p) => self.move_to(p.x, p.y),
                LineTo(p) => self.line_to(p.x, p.y),
                QuadTo(a, p) => self.quad_to(a.x, a.y, p.x, p.y),
                CubicTo(a, b, p) => self.curve_to(a.x, a.y, b.x, b.y, p.x, p.y),
                Close => self.close(),
            }
            if self.budget == 0 {
                return None;
            }
        }
        self.end();
        Some(())
    }
    // Coverage of one row, for sampling the thickness and cap height
    // directly from an outline, without a temporary full-size page.
    pub fn scanline(&self, row: usize) -> impl Iterator<Item = u8> + '_ {
        let start = row * (self.w + 1);
        let mut sum = 0_f32;
        self.deltas[start..start + self.w].iter().map(move |d| {
            sum += d;
            (sum.abs() * 255. + 0.5) as u8
        })
    }
    #[inline]
    fn coverage(v: f32, pad: f64) -> u8 {
        let v = v.abs();
        // The desktop downsamples by repeated halving, dropping small
        // fractional remainders only on partially covered pixels.
        if v >= 0.99999 {
            255
        } else {
            (255. * v + 0.5 - pad as f32) as u8
        }
    }

    /// One colour over a solid exterior stroke. An opaque pixel depends
    /// solely on the coverage of the face. Preserve the straight RGBA of
    /// translucent pixels, including thin outlines smaller than one pixel.
    pub fn on_stroke(
        &self,
        out: &mut [u8],
        pad: f64,
        [fill, outline]: [u32; 2],
        edge: Option<&Self>,
        (border, sweep): (&Self, Option<&Self>),
        table: &[[u8; 4]; 256],
    ) {
        let front = fill.to_le_bytes();
        let back = outline.to_le_bytes();
        let stride = self.w + 1;
        let mix = |a: u8, b: u8| {
            if a.saturating_add(b) == 255 {
                table[a as usize]
            } else if b == 0 {
                [front[0], front[1], front[2], a]
            } else if a == 0 {
                [back[0], back[1], back[2], b]
            } else {
                let ink = super::runs::Ink::new(front, back, a, [b, 0]);
                super::outline::Style::new(0, 255)
                    .shade(0, ink)
                    .paint(ink.face)
            }
        };
        for (row, line) in out.chunks_exact_mut(self.w * 4).enumerate() {
            let (mut center, mut extra, mut outer, mut other) = (0f32, 0f32, 0f32, 0f32);
            let pixels = line.as_chunks_mut::<4>().0;
            let start = row * stride;
            let mut last = mix(0, 0);
            for (i, chunk) in pixels.chunks_mut(8).enumerate() {
                let at = start + i * 8;
                // A constant span keeps the last rounded result. Check all
                // active masks before skipping their winding updates.
                let empty = |m: &Self| {
                    m.deltas[at..at + chunk.len()]
                        .iter()
                        .all(|n| n.to_bits() == 0)
                };
                if empty(self) && empty(border) && edge.is_none_or(empty) && sweep.is_none_or(empty)
                {
                    chunk.fill(last);
                    continue;
                }
                for (j, pixel) in chunk.iter_mut().enumerate() {
                    let at = at + j;
                    center += self.deltas[at];
                    if let Some(e) = edge {
                        extra += e.deltas[at];
                    }
                    outer += border.deltas[at];
                    if let Some(mask) = sweep {
                        other += mask.deltas[at];
                    }
                    let a = Self::coverage(center.abs().max(extra.abs()), pad);
                    let b = Self::coverage(outer.abs().max(other.abs()), pad);
                    last = mix(a, b);
                    *pixel = last;
                }
            }
        }
    }

    pub fn compose(
        &self,
        out: &mut [u8],
        pad: f64,
        [fill, outline]: [u32; 2],
        mut runs: Option<(&mut super::runs::Runs, bool)>,
        edge: Option<&Self>,
        (style, planes, mut colours, blended): Planes<'_>,
    ) {
        let front = fill.to_le_bytes();
        let back = outline.to_le_bytes();
        let coverage = |v| Self::coverage(v, pad);
        let stride = self.w + 1;
        let plain =
            runs.is_none() && planes[0][0].is_none() && planes[1][0].is_none() && !style.only();
        if plain && edge.is_none() {
            // Long runs of identical coverage are common both outside
            // and inside the letters. Skip only groups with no change.
            // Non-zero deltas must still be summed left to right in f32.
            let plain_ink;
            let palette = match blended {
                Some(table) => table,
                None => {
                    let [r, g, b, _] = front;
                    plain_ink = std::array::from_fn(|i| [r, g, b, i as u8]);
                    &plain_ink
                }
            };
            for (line, deltas) in out
                .chunks_exact_mut(self.w * 4)
                .zip(self.deltas.chunks_exact(stride))
            {
                let mut sum = 0.;
                let (parts, tail) = line.as_chunks_mut::<4>().0.as_chunks_mut::<8>();
                let mut value = palette[0];
                for (pixels, steps) in parts.iter_mut().zip(deltas.as_chunks::<8>().0) {
                    if steps.iter().all(|n| n.to_bits() == 0) {
                        pixels.fill(value);
                        continue;
                    }
                    for (dst, d) in pixels.iter_mut().zip(steps) {
                        sum += d;
                        value = palette[coverage(sum) as usize];
                        *dst = value;
                    }
                }
                for (dst, d) in tail.iter_mut().zip(&deltas[parts.len() * 8..]) {
                    sum += d;
                    *dst = palette[coverage(sum) as usize];
                }
            }
            return;
        }
        for (row, line) in out.chunks_exact_mut(self.w * 4).enumerate() {
            let (mut center, mut extra) = (0f32, 0f32);
            let mut contours = [[0f32; 2]; 2];
            for (col, pixel) in line.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                let at = row * stride + col;
                center += self.deltas[at];
                let mut ink = center.abs();
                if let Some(add) = edge {
                    extra += add.deltas[at];
                    ink = ink.max(extra.abs());
                }
                let a = coverage(ink);
                if plain {
                    *pixel = front;
                    pixel[3] = a;
                    if let Some(table) = blended {
                        *pixel = table[a as usize];
                    }
                    continue;
                }
                let mut layers = [0; 2];
                for (i, [main, sweep]) in planes.iter().enumerate() {
                    if let Some(mask) = main {
                        contours[i][0] += mask.deltas[at];
                        if let Some(extra) = sweep {
                            contours[i][1] += extra.deltas[at];
                        }
                        layers[i] = coverage(contours[i][0].abs().max(contours[i][1].abs()));
                    }
                }
                let mut ink = super::runs::Ink::new(front, back, a, layers);
                if let Some((runs, last)) = runs.as_mut() {
                    ink = runs.join(row * self.w + col, ink);
                    if !*last {
                        continue;
                    }
                }
                let entry = style.shade(row * self.w + col, ink);
                *pixel = entry.paint(ink.face);
                if let Some(table) = blended {
                    *pixel = table[pixel[3] as usize];
                }
                if let Some(cache) = &mut colours {
                    cache.keep(entry);
                }
            }
        }
    }
}
impl OutlineBuilder for Mask {
    fn move_to(&mut self, x: f32, y: f32) {
        self.start = self.project(x, y);
        self.at = self.start;
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.line(self.project(x, y));
    }
    fn quad_to(&mut self, x: f32, y: f32, x1: f32, y1: f32) {
        self.quad(self.project(x, y), self.project(x1, y1), 0);
    }
    fn curve_to(&mut self, x: f32, y: f32, x1: f32, y1: f32, x2: f32, y2: f32) {
        self.cubic(
            self.project(x, y),
            self.project(x1, y1),
            self.project(x2, y2),
            0,
        );
    }
    fn close(&mut self) {
        self.end();
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use tiny_skia_path::PathBuilder;
    fn rectangle(x: f32, y: f32, w: f32, h: f32, reverse: bool, b: &mut PathBuilder) {
        b.move_to(x, y);
        if reverse {
            b.line_to(x, y + h);
            b.line_to(x + w, y + h);
            b.line_to(x + w, y);
        } else {
            b.line_to(x + w, y);
            b.line_to(x + w, y + h);
            b.line_to(x, y + h);
        }
        b.close();
    }
    fn alpha(path: &tiny_skia_path::Path) -> Vec<u8> {
        let mut mask = Mask::default();
        mask.reset(20, 18);
        mask.paint(path, 0., 18., [1.; 2]).unwrap();
        let mut pixels = vec![0; 4 * 20 * 18];
        mask.compose(
            &mut pixels,
            0.,
            [0x00aa22, 0],
            None,
            None,
            Default::default(),
        );
        pixels.as_chunks::<4>().0.iter().map(|p| p[3]).collect()
    }
    #[test]
    fn coverage_palette_preserves_winding_rows_and_fractional_tails() {
        let table = std::array::from_fn(|i| [i as u8, 39, 224, 255 - i as u8]);
        for w in 1..=97 {
            let mut mask = Mask::default();
            mask.reset(w, 9);
            for (i, d) in mask.deltas.iter_mut().enumerate() {
                *d = match i % 53 {
                    0..=18 => (i as f32 * 0.046 - 0.38).sin() * 0.081,
                    27 => -0.625,
                    39 => 0.875,
                    40 => -0.125,
                    _ => 0.,
                };
            }
            // A zero edge exercises the independent general path without
            // changing coverage. It also checks the origin of each row.
            let mut edge = Mask::default();
            edge.reset(w, 9);
            for pad in [0., 0.75] {
                let mut reference = vec![0; w * 9 * 4];
                let mut actual = vec![0xff; w * 9 * 4];
                let colour = [0x0044ff, 0];
                mask.compose(
                    &mut reference,
                    pad,
                    colour,
                    None,
                    Some(&edge),
                    Default::default(),
                );
                mask.compose(&mut actual, pad, colour, None, None, Default::default());
                assert_eq!(reference, actual, "width {w}, pad {pad}");
                for pixel in reference.as_chunks_mut::<4>().0 {
                    *pixel = table[pixel[3] as usize];
                }
                for other in [None, Some(&edge)] {
                    mask.compose(
                        &mut actual,
                        pad,
                        colour,
                        None,
                        other,
                        (Default::default(), Default::default(), None, Some(&table)),
                    );
                    assert_eq!(reference, actual, "width {w}, pad {pad}");
                }
            }
        }
    }
    #[test]
    fn border_palette_matches_separate_paint_and_gamma() {
        let table = std::array::from_fn(|i| [i as u8, 29, (255 - i) as u8, 255]);
        let colours = [0x006ac0ff, 0x008a1429];
        for (w, h) in [(1, 13), (7, 19), (9, 17), (39, 7), (256, 256)] {
            let make = |channel: usize| {
                let mut m = Mask::default();
                m.reset(w, h);
                for (y, row) in m.deltas.chunks_exact_mut(w + 1).enumerate() {
                    let mut previous = 0.;
                    for (x, p) in row[..w].iter_mut().enumerate() {
                        let n = if w == 256 {
                            match channel {
                                0 => x,
                                1 => y,
                                _ => 0,
                            }
                        } else if (x + y) % 23 < 10 {
                            0
                        } else {
                            (x * 121 + y * 77 + channel * 23) % 256
                        };
                        let next = n as f32 / 255.;
                        *p = next - previous;
                        previous = next;
                    }
                }
                m
            };
            let ink = make(0);
            let edge = make(2);
            let border = make(1);
            let extra = make(3);
            for (edge, sweep, pad) in [
                (None, None, 0.),
                (Some(&edge), None, 0.75),
                (None, Some(&extra), 0.75),
                (Some(&edge), Some(&extra), 0.),
            ] {
                let mut raw = vec![0; 4 * w * h];
                let mut normal = raw.clone();
                let mut actual = vec![0xff; raw.len()];
                ink.compose(&mut raw, pad, colours, None, edge, Default::default());
                ink.compose(
                    &mut normal,
                    pad,
                    colours,
                    None,
                    edge,
                    (
                        super::super::outline::Style::new(0, 255),
                        [[Some(&border), sweep], [None, None]],
                        None,
                        None,
                    ),
                );
                for (a, px) in raw
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .zip(normal.as_chunks_mut::<4>().0)
                {
                    if px[3] == 255 {
                        *px = table[a[3] as usize];
                    }
                }
                ink.on_stroke(&mut actual, pad, colours, edge, (&border, sweep), &table);
                assert!(normal == actual, "width {w}, pad {pad}");
            }
        }
    }
    #[test]
    fn exact_area_on_fractional_pixel_origins() {
        for n in 0..=32 {
            let x = (n % 8) as f32 / 8. + 1.;
            let y = (n % 9) as f32 / 16. + 2.;
            let mut shape = PathBuilder::new();
            rectangle(x, y, 7.25, 8.5, n % 2 == 0, &mut shape);
            let coverage = alpha(&shape.finish().unwrap());
            for (at, value) in coverage.into_iter().enumerate() {
                let a = (at % 20) as f32;
                let b = (17 - at / 20) as f32;
                let overlap = |p: f32, v: f32, len: f32| ((p + 1.).min(v + len) - p.max(v)).max(0.);
                let exact = overlap(a, x, 7.25) * overlap(b, y, 8.5);
                assert_eq!(value, (exact * 255.).round() as u8);
            }
        }
    }
    #[test]
    fn counters_shrink_in_both_font_winding_conventions() {
        for winding in [true, false] {
            let mut shape = PathBuilder::new();
            rectangle(3., 3., 14., 12., winding, &mut shape);
            rectangle(6., 6., 8., 6., !winding, &mut shape);
            let base = shape.finish().unwrap();
            let widened = crate::path::expand(&base, 2., 8., false, false).unwrap();
            let plain = alpha(&base);
            let wide = alpha(&widened);
            for (x, y, from, to) in [
                (0, 0, 0, 0),
                (2, 9, 0, 255),
                (3, 9, 255, 255),
                (6, 9, 0, 255),
                (7, 9, 0, 0),
                (10, 9, 0, 0),
                (17, 9, 0, 255),
            ] {
                assert_eq!(plain[y * 20 + x], from);
                assert_eq!(wide[y * 20 + x], to);
            }
        }
    }
    #[test]
    fn adjacent_joins_do_not_thicken_shared_edges() {
        let mut a = PathBuilder::new();
        rectangle(2., 2.25, 8., 3.125, true, &mut a);
        let mut b = PathBuilder::new();
        rectangle(7., 2.25, 9., 3.125, true, &mut b);
        let mut full = PathBuilder::new();
        rectangle(2., 2.25, 14., 3.125, true, &mut full);
        let mut m = Mask::default();
        m.reset(20, 18);
        let mut local = Mask::default();
        for p in [a, b] {
            m.joined(&mut local, &p.finish().unwrap(), 0., 18., [1., 1.])
                .unwrap();
        }
        let mut pixels = vec![0; 4 * 20 * 18];
        m.compose(&mut pixels, 0., [0, 0], None, None, Default::default());
        assert_eq!(
            pixels
                .as_chunks::<4>()
                .0
                .iter()
                .map(|p| p[3])
                .collect::<Vec<_>>(),
            alpha(&full.finish().unwrap())
        );
    }
    #[test]
    fn straight_diagonal_splits_are_complementary() {
        let mut p = PathBuilder::new();
        p.move_to(1., 1.);
        p.line_to(17., 17.);
        p.line_to(1., 17.);
        p.close();
        let cover = alpha(&p.finish().unwrap());
        for y in 1..17 {
            for x in 1..17 {
                let target = match x.cmp(&y) {
                    std::cmp::Ordering::Less => 255,
                    std::cmp::Ordering::Greater => 0,
                    _ => 128,
                };
                assert_eq!(cover[(17 - y) * 20 + x], target);
            }
        }
    }
}
