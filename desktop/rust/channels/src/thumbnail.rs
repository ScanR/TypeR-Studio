//! Area coverage in page coordinates. Resampling the bounding box of an
//! edit instead can move a thin stroke between thumbnail pixels on redo.
type Pixel = [u8; 4];

#[derive(Clone, Copy)]
struct Span {
    start: usize,
    stop: usize,
    left: u32,
    right: u32,
}
impl Span {
    fn weight(self, t: usize, full: u32) -> u32 {
        if t == self.start {
            self.left
        } else if t + 1 == self.stop {
            self.right
        } else {
            full
        }
    }
}
struct Axis {
    first: usize,
    start: usize,
    length: usize,
    taps: Vec<Span>,
}
impl Axis {
    fn new(
        long: i64,
        side: i64,
        input: usize,
        origin: i32,
        output: usize,
        from: usize,
        to: usize,
    ) -> Option<Self> {
        if !(1..=60000).contains(&input) || !(1..=160).contains(&output) || from >= to || to > input
        {
            return None;
        }
        let offset = i64::from(origin) * side;
        let edge = |v: usize| (offset + v as i64 * side).clamp(0, output as i64 * long);
        let first = edge(from) / long;
        let last = (edge(to) + long - 1) / long;
        if first >= last {
            return None;
        }
        let mut taps = Vec::with_capacity((last - first) as usize);
        let bound = |i: i64| (i * long - offset).clamp(0, input as i64 * side);
        for i in first..last {
            let lo = bound(i);
            let hi = bound(i + 1);
            let start = lo / side;
            let stop = (hi + side - 1) / side;
            if start >= stop {
                return None;
            }
            taps.push(Span {
                start: start as usize,
                stop: stop as usize,
                left: ((start + 1) * side).min(hi).saturating_sub(lo) as u32,
                right: (hi - (stop - 1) * side) as u32,
            });
        }
        let start = taps.first()?.start;
        let length = taps.last()?.stop - start;
        Some(Self {
            first: first as usize,
            start,
            length,
            taps,
        })
    }
}
// Native PSD previews must reproduce the result of reading an RGBA
// canvas back from WebKit. Uniform alpha is common even within a mixed
// page. Check all four samples while adding the row, no extra pass.
#[cfg(all(target_os = "macos", target_arch = "aarch64", target_feature = "neon"))]
#[inline]
fn uniform<const N: usize>(pixels: &[[u8; N]]) -> Option<[u32; 4]> {
    if N != 4 || pixels.len() < 8 {
        return None;
    }
    let k = pixels[0][3];
    if pixels[pixels.len() - 1][3] != k || pixels[pixels.len() / 2][3] != k {
        return None;
    }
    let a = u32::from(k);
    let scale = RECIPROCAL[k as usize];
    let (blocks, tail) = pixels.as_chunks::<4>();
    use core::arch::aarch64::*;
    // SAFETY: NEON is enabled for this target. Each block contains
    // exactly four contiguous [u8;4] pixels. vld1q_u8 allows unaligned
    // reads and vst1q_u32 writes exactly the four lanes of the result.
    let mut sum = [0_u32; 4];
    unsafe {
        let mut low = vdupq_n_u32(0);
        let mut high = low;
        for block in blocks {
            let packed = vld1q_u8(block.as_ptr().cast());
            let alpha = vshrq_n_u32(vreinterpretq_u32_u8(packed), 24);
            if vmaxvq_u32(veorq_u32(alpha, vdupq_n_u32(a))) != 0 {
                return None;
            }
            let lift = |bytes| {
                if k == 255 {
                    return bytes;
                }
                // As in recovered(), use exact rounded division by 255.
                let t = vaddq_u16(vmulq_n_u16(bytes, k.into()), vdupq_n_u16(128));
                let digit = vshrq_n_u16(vaddq_u16(t, vshrq_n_u16(t, 8)), 8);
                let straight = |v| vmovn_u32(vrshrq_n_u32(vmulq_n_u32(vmovl_u16(v), scale), 23));
                vcombine_u16(
                    straight(vget_low_u16(digit)),
                    straight(vget_high_u16(digit)),
                )
            };
            let pair = vaddq_u16(
                lift(vmovl_u8(vget_low_u8(packed))),
                lift(vmovl_high_u8(packed)),
            );
            low = vaddw_u16(low, vget_low_u16(pair));
            high = vaddw_high_u16(high, pair);
        }
        vst1q_u32(sum.as_mut_ptr(), vaddq_u32(low, high));
    }
    for p in tail {
        if p[3] != k {
            return None;
        }
        for c in 0..3 {
            sum[c] += recovered(u32::from(p[c]), a, scale);
        }
    }
    Some([sum[0] * a, sum[1] * a, sum[2] * a, pixels.len() as u32 * a])
}

#[derive(Clone, Copy, Default)]
struct Cell([u64; 4]);
impl Cell {
    #[inline]
    fn sample<const N: usize, const DISPLAY: bool>(pixel: [u8; N]) -> [u32; 4] {
        let a = if N == 4 { u32::from(pixel[3]) } else { 255 };
        let [r, g, b] = if N == 1 {
            [u32::from(pixel[0]); 3]
        } else {
            [
                u32::from(pixel[0]),
                u32::from(pixel[1]),
                u32::from(pixel[2]),
            ]
        };
        if DISPLAY {
            let colour = |value| recovered(value, a, RECIPROCAL[a as usize]) * a;
            return [colour(r), colour(g), colour(b), a];
        }
        [r * a, g * a, b * a, a]
    }
    // A row of 60k opaque white pixels still fits a u32 accumulator.
    #[inline]
    fn sum<const N: usize, const DISPLAY: bool>(pixels: &[[u8; N]]) -> [u32; 4] {
        if N == 1 {
            let v = pixels.iter().map(|p| u32::from(p[0])).sum::<u32>() * 255;
            return [v, v, v, pixels.len() as u32 * 255];
        }
        let mut sum = [0_u32; 4];
        #[cfg(all(target_os = "macos", target_arch = "aarch64", target_feature = "neon"))]
        if DISPLAY && let Some(s) = uniform(pixels) {
            return s;
        }
        #[cfg(not(all(target_os = "macos", target_arch = "aarch64", target_feature = "neon")))]
        if DISPLAY && let Some(first) = pixels.first() {
            // Large contiguous areas usually have one opacity. Hoist
            // the reciprocal and let the compiler vectorize the row.
            let k = first[3];
            if pixels.iter().map(|p| u32::from(p[3] ^ k)).sum::<u32>() == 0 {
                let a = u32::from(k);
                if a == 255 {
                    for p in pixels {
                        sum[0] += u32::from(p[0]);
                        sum[1] += u32::from(p[1]);
                        sum[2] += u32::from(p[2]);
                    }
                } else {
                    let scale = RECIPROCAL[k as usize];
                    for p in pixels {
                        sum[0] += recovered(u32::from(p[0]), a, scale);
                        sum[1] += recovered(u32::from(p[1]), a, scale);
                        sum[2] += recovered(u32::from(p[2]), a, scale);
                    }
                }
                return [sum[0] * a, sum[1] * a, sum[2] * a, pixels.len() as u32 * a];
            }
        }
        for &px in pixels {
            for (v, c) in sum.iter_mut().zip(Cell::sample::<N, DISPLAY>(px)) {
                *v += c;
            }
        }
        sum
    }
    #[inline]
    fn add(&mut self, values: [u32; 4], weight: u32) {
        for (sum, value) in self.0.iter_mut().zip(values) {
            *sum += u64::from(value) * u64::from(weight);
        }
    }
    fn finish(self, area: u64) -> Pixel {
        let [r, g, b, a] = self.0;
        if a == 0 {
            return [0; 4];
        }
        let colour = |q| ((q + a / 2) / a) as u8;
        [
            colour(r),
            colour(g),
            colour(b),
            ((a + area / 2) / area) as u8,
        ]
    }
}

pub struct Plan {
    x: Axis,
    y: Axis,
    side: u32,
    area: u64,
    cursor: usize,
    cells: Vec<Cell>,
    rect: [usize; 8],
}
impl Plan {
    pub fn region(
        long: u32,
        side: u32,
        [w, h]: [usize; 2],
        [dx, dy]: [i32; 2],
        [tw, th]: [usize; 2],
        [left, top, right, bottom]: [usize; 4],
    ) -> Option<Self> {
        if !(1..=60000).contains(&long) || !(1..=160).contains(&side) {
            return None;
        }
        let axis = |input, origin, output, a, b| {
            Axis::new(
                i64::from(long),
                i64::from(side),
                input,
                origin,
                output,
                a,
                b,
            )
        };
        let x = axis(w, dx, tw, left, right)?;
        let y = axis(h, dy, th, top, bottom)?;
        Some(Self::new(x, y, long, side))
    }
    pub fn rect(&self) -> &[usize; 8] {
        &self.rect
    }
    pub fn finish(self, dst: &mut Vec<Pixel>) -> bool {
        if !self.ready() {
            return false;
        }
        dst.clear();
        dst.extend(self.cells.into_iter().map(|cell| cell.finish(self.area)));
        true
    }
    pub fn scan(&mut self, bytes: &[u8], stride: usize, channels: usize) -> bool {
        if self.x.start != 0 || self.y.start != 0 || !(1..=60000).contains(&stride) {
            return false;
        }
        match channels {
            1 => self.feed_rows::<1, false>(bytes.as_chunks::<1>().0, stride),
            3 if bytes.len().is_multiple_of(3) => {
                self.feed_rows::<3, false>(bytes.as_chunks::<3>().0, stride)
            }
            _ => false,
        }
    }
    fn new(x: Axis, y: Axis, long: u32, side: u32) -> Self {
        let rect = [
            x.start,
            y.start,
            x.length,
            y.length,
            x.first,
            y.first,
            x.taps.len(),
            y.taps.len(),
        ];
        let cells = vec![Cell::default(); rect[6] * rect[7]];
        Self {
            x,
            y,
            side,
            area: u64::from(long).pow(2),
            cursor: rect[1],
            cells,
            rect,
        }
    }
    pub fn feed(&mut self, data: &[Pixel]) -> bool {
        self.feed_rows::<4, false>(data, self.x.length)
    }
    fn feed_rows<const N: usize, const DISPLAY: bool>(
        &mut self,
        data: &[[u8; N]],
        stride: usize,
    ) -> bool {
        if stride < self.x.length || data.is_empty() || !data.len().is_multiple_of(stride) {
            return false;
        }
        let end = self.cursor + data.len() / stride;
        let stop = self.y.start + self.y.length;
        if N == 4 && end > stop {
            return false;
        }
        // The small destination rounds to the nearest pixel. The final
        // area can end midway through the original last rows or columns.
        let end = end.min(stop);
        let side = self.side;
        for (line, band) in self
            .cells
            .chunks_exact_mut(self.x.taps.len())
            .zip(&self.y.taps)
        {
            let start = self.cursor.max(band.start);
            let stop = end.min(band.stop);
            for y in start..stop {
                let wy = band.weight(y, side);
                let offset = (y - self.cursor) * stride;
                let input = &data[offset..offset + self.x.length];
                for (cell, tap) in line.iter_mut().zip(&self.x.taps) {
                    let row = &input[tap.start - self.x.start..tap.stop - self.x.start];
                    cell.add(Cell::sample::<N, DISPLAY>(row[0]), tap.left * wy);
                    if row.len() == 1 {
                        continue;
                    }
                    cell.add(
                        Cell::sample::<N, DISPLAY>(row[row.len() - 1]),
                        tap.right * wy,
                    );
                    let sum = Cell::sum::<N, DISPLAY>(&row[1..row.len() - 1]);
                    cell.add(sum, side * wy);
                }
            }
        }
        self.cursor = end;
        true
    }
    fn ready(&self) -> bool {
        self.cursor == self.y.start + self.y.length
    }
}

// A WebKit canvas on macOS stores a premultiplied byte and rounds
// back to a straight byte on readback. The upward reciprocal preserves
// half-way cases. The error stays below 255 / 2^23, smaller than the
// nearest other fraction's distance from one half (at least 1 / 510).
const RECIPROCAL: [u32; 256] = {
    let mut values = [0; 256];
    let mut i = 1;
    while i < 256 {
        values[i] = (255u32 << 23).div_ceil(i as u32);
        i += 1;
    }
    values
};
#[inline]
fn recovered(value: u32, alpha: u32, scale: u32) -> u32 {
    let premultiplied = (value * alpha + 127) / 255;
    (premultiplied * scale + (1 << 22)) >> 23
}

/// Append a flattened PSD's initial thumbnail after the unchanged RGBA image.
/// It must show precisely the same values as a later incremental readback.
pub fn append_webkit(pixels: &mut Vec<Pixel>, width: usize, height: usize, side: u32) -> bool {
    let long = width.max(height);
    if !(1..=60000).contains(&long) || !(1..=160).contains(&side) || pixels.len() != width * height
    {
        return false;
    }
    let out = |n: usize| ((n * side as usize + long / 2) / long).max(1);
    let Some(mut plan) = Plan::region(
        long as u32,
        side,
        [width, height],
        [0, 0],
        [out(width), out(height)],
        [0, 0, width, height],
    ) else {
        return false;
    };
    if !plan.feed_rows::<4, true>(&pixels[..plan.y.length * width], width) || !plan.ready() {
        return false;
    }
    pixels.extend(plan.cells.into_iter().map(|cell| cell.finish(plan.area)));
    true
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn every_webkit_colour_and_opacity_matches_two_integer_roundings() {
        for alpha in 0..=255u32 {
            for value in 0..=255 {
                let p = (value * alpha + 127) / 255;
                let expected = (p * 255 + alpha / 2).checked_div(alpha).unwrap_or_default();
                assert_eq!(
                    recovered(value, alpha, RECIPROCAL[alpha as usize]),
                    expected
                );
            }
        }
    }
    #[test]
    fn same_alpha_interior_has_exact_coverage_even_across_short_tails() {
        for a in 0..=255_u8 {
            let mut row: Vec<_> = (0..=255_u8)
                .map(|i| [i, i.wrapping_mul(151), 255 - i, a])
                .collect();
            let check = |row: &[Pixel]| {
                let mut expected = [0_u32; 4];
                for &[r, g, b, a] in row {
                    let alpha = u32::from(a);
                    for (dst, src) in expected.iter_mut().zip([r, g, b]) {
                        let p = (u32::from(src) * alpha + 127) / 255;
                        let straight = (p * 255 + alpha / 2).checked_div(alpha).unwrap_or_default();
                        *dst += straight * alpha;
                    }
                    expected[3] += alpha;
                }
                assert_eq!(Cell::sum::<4, true>(row), expected, "{a} {}", row.len());
            };
            for n in [0, 1, 2, 3, 7, 8, 9, 10, 11, 15, 16, 17, 255, 256] {
                check(&row[..n]);
            }
            // A single different alpha can occur anywhere, including in
            // the unsampled tail after a long, seemingly uniform stretch.
            for index in 0..35 {
                row[index][3] = a.wrapping_add(1);
                check(&row[..35]);
                row[index][3] = a;
            }
        }
        let white = vec![[255; 4]; 60000];
        assert_eq!(
            Cell::sum::<4, true>(&white),
            [3_901_500_000, 3_901_500_000, 3_901_500_000, 15_300_000]
        );
    }
    #[test]
    fn flattened_thumbnails_preserve_originals_and_match_canvas_readback() {
        for (w, h, side) in [
            (240, 350, 28usize),
            (351, 152, 132),
            (33, 29, 44),
            (15, 1490, 20),
            (1343, 752, 56),
        ] {
            let long = w.max(h);
            let out = |n: usize| ((n * side + long / 2) / long).max(1);
            let input: Vec<_> = (0..w * h)
                .map(|i| {
                    let alpha = match (i / w) % 5 {
                        0 => 255,
                        1 => 0,
                        2 => 223,
                        _ => (i * 31) as u8,
                    };
                    [(i * 97) as u8, (i * 17) as u8, (i * 5) as u8, alpha]
                })
                .collect();
            let canvas: Vec<_> = input
                .iter()
                .map(|p| {
                    let mut sample = *p;
                    let a = f64::from(p[3]);
                    for c in &mut sample[..3] {
                        *c = ((f64::from(*c) * a / 255.).round() * 255. / a).round() as u8;
                    }
                    sample
                })
                .collect();
            let mut image = input.clone();
            assert!(append_webkit(&mut image, w, h, side as u32));
            assert_eq!(input, &image[..w * h]);
            let mut reference = Plan::region(
                long as u32,
                side as u32,
                [w, h],
                [0, 0],
                [out(w), out(h)],
                [0, 0, w, h],
            )
            .unwrap();
            let [_, _, width, height, ..] = *reference.rect();
            for row in canvas.chunks_exact(w).take(height) {
                assert!(reference.feed(&row[..width]));
            }
            let mut expected = Vec::new();
            assert!(reference.finish(&mut expected));
            assert_eq!(expected, &image[w * h..]);
        }
        assert!(!append_webkit(&mut Vec::new(), 1024, 1024, 28));
    }
    fn reference(
        paper: &[Pixel],
        w: usize,
        (dx, dy): (i32, i32),
        (x, y): (usize, usize),
        long: u32,
        side: u32,
    ) -> Pixel {
        let d = i64::from(long);
        let s = i64::from(side);
        let overlap = |j: usize, at: i32, output: usize| {
            let v = d * output as i64;
            let u = (j as i64 + i64::from(at)) * s;
            ((v + d).min(u + s) - v.max(u)).max(0) as u64
        };
        let mut area = 0;
        let mut rgb = [0_u64; 3];
        for (i, p) in paper.iter().enumerate() {
            let factor = overlap(i % w, dx, x) * overlap(i / w, dy, y) * u64::from(p[3]);
            area += factor;
            for k in 0..3 {
                rgb[k] += factor * u64::from(p[k]);
            }
        }
        let mut out = [0; 4];
        for k in 0..3 {
            out[k] = (rgb[k] + area / 2).checked_div(area).unwrap_or_default() as u8;
        }
        let cell = u64::from(long).pow(2);
        out[3] = ((area + cell / 2) / cell) as u8;
        out
    }
    #[test]
    fn page_coordinates_define_the_same_sample_for_every_crop_and_stripe() {
        for (w, h, long, side, dx, dy) in [
            (31, 21, 31, 9, 0, 0),
            (37, 38, 51, 13, 7, 5),
            (21, 19, 21, 32, 1, 1),
            (33, 28, 19, 7, -8, -7),
            (12, 33, 73, 3, 43, 29),
            (61, 11, 45, 19, -9, 4),
            (5, 3, 2, 7, -1, 0),
            (47, 50, 45, 13, -8, -7),
            (1, 117, 131, 5, 0, 0),
        ] {
            let paper: Vec<_> = (0..w * h)
                .map(|i| {
                    [
                        (i / 11) as u8,
                        (i * 37) as u8,
                        (i * 113) as u8,
                        if i % 3 == 1 { 0 } else { (i * 5) as u8 },
                    ]
                })
                .collect();
            for clip in [false, true] {
                let target = side as usize;
                let axis = |input, origin| {
                    Axis::new(
                        i64::from(long),
                        i64::from(side),
                        input,
                        origin,
                        target,
                        if clip { input / 3 } else { 0 },
                        if clip { 2 * input / 3 + 1 } else { input },
                    )
                };
                let mut plan = Plan::new(axis(w, dx).unwrap(), axis(h, dy).unwrap(), long, side);
                let [left, top, sw, sh, x, y, tw, th] = plan.rect;
                let data: Vec<_> = paper
                    .chunks_exact(w)
                    .skip(top)
                    .take(sh)
                    .flat_map(|r| r[left..left + sw].iter().copied())
                    .collect();
                for chunk in data.chunks(if clip { sw } else { 3 * sw }) {
                    assert!(plan.feed(chunk));
                }
                assert!(plan.ready());
                assert!(!plan.feed(&data));
                for j in 0..th {
                    for i in 0..tw {
                        let expected = reference(&paper, w, (dx, dy), (x + i, y + j), long, side);
                        let actual = plan.cells[i + j * tw].finish(plan.area);
                        assert_eq!(actual, expected, "{w} {h} {clip} {i} {j}");
                    }
                }
            }
        }
    }
}
