//! PackBits pixel rows for PSD/PSB. Each row is independent, and channel
//! tables in the flattened image precede all of the encoded planes.
#[cfg(feature = "parallel")]
use rayon::prelude::*;

pub mod template;
pub mod thumbnail;
pub const LIMIT: usize = 32 * 1024 * 1024;

/// Encode one plane of a packed or interleaved row. At the start of
/// a planar run Photoshop accepts two equal samples. Literal termination
/// always requires three equal samples.
fn pack<const STEP: usize>(row: &[u8], channel: usize, dest: &mut Vec<u8>, planar: bool) {
    if STEP == 1 {
        planar_row(row, dest, planar);
        return;
    }
    // Gather one channel in strips. Except at the true row end, require
    // 130 available samples before each packet. A three-byte run can
    // start at the last byte of a literal.
    let len = row.len() / 4;
    let input = row.as_chunks::<4>().0;
    let mut at = 0;
    let mut buf = [0u8; 2176];
    while at < len {
        let count = (len - at).min(buf.len());
        let source = &input[at..at + count];
        for (src, t) in source.iter().zip(&mut buf[..count]) {
            *t = src[channel];
        }
        let mut done = 0;
        while done < count && (at + count == len || done <= count - 130) {
            done += emit(&buf[done..count], dest, planar);
        }
        at += done;
    }
}
#[inline]
fn planar_row(mut line: &[u8], dest: &mut Vec<u8>, planar: bool) {
    while !line.is_empty() {
        let used = emit(line, dest, planar);
        line = &line[used..];
    }
}
#[inline]
fn emit(line: &[u8], dest: &mut Vec<u8>, planar: bool) -> usize {
    let value = line[0];
    let end = 128.min(line.len());
    if end >= 2 && value == line[1] && (planar || (end > 2 && value == line[2])) {
        let mut i = if planar { 2 } else { 3 };
        if end >= 16 && line[4] == value && line[5] == value && line[..16] == [value; 16] {
            i = 16;
            if end == 128 && line[16..128] == [value; 112] {
                i = 128;
            } else {
                while i + 16 <= end && line[i..i + 16] == [value; 16] {
                    i += 16;
                }
            }
        }
        while i < end && line[i] == value {
            i += 1;
        }
        dest.extend_from_slice(&[(257 - i) as u8, value]);
        return i;
    }
    let mut i = 1;
    // Short literals often separate the dots of a printed pattern.
    if end >= 7 {
        while i < 5 {
            if line[i] == line[i + 1] && line[i] == line[i + 2] {
                dest.push((i - 1) as u8);
                dest.extend_from_slice(&line[..i]);
                return i;
            }
            i += 1;
        }
    }
    while i + 16 <= end && i + 18 <= line.len() {
        let a = &line[i..i + 18];
        // A single vector reduction avoids sixteen conditional branches.
        let mut repeat = false;
        for j in 0..16 {
            repeat |= (a[j] == a[j + 1]) & (a[j] == a[j + 2]);
        }
        if repeat {
            break;
        }
        i += 16;
    }
    while i < end {
        if i + 2 < line.len() && line[i] == line[i + 1] && line[i] == line[i + 2] {
            break;
        }
        i += 1;
    }
    dest.push((i - 1) as u8);
    dest.extend_from_slice(&line[..i]);
    i
}

pub fn unpack(mut source: &[u8], mut row: &mut [u8]) -> Option<()> {
    while !row.is_empty() {
        let (&control, tail) = source.split_first()?;
        match control {
            0..=127 => {
                let n = control as usize + 1;
                let (literal, tail) = tail.split_at_checked(n)?;
                let (write, rest) = row.split_at_mut_checked(n)?;
                write.copy_from_slice(literal);
                row = rest;
                source = tail;
            }
            128 => source = tail,
            _ => {
                let (write, rest) = row.split_at_mut_checked(257 - control as usize)?;
                let (&b, tail) = tail.split_first()?;
                write.fill(b);
                source = tail;
                row = rest;
            }
        }
    }
    Some(())
}

struct Stripe {
    counts: Vec<u8>,
    runs: Vec<u8>,
}
struct Plane {
    stripes: Vec<Stripe>,
    len: usize,
}
impl Plane {
    fn opaque(w: usize, h: usize, large: bool, planar: bool) -> Self {
        let mut row = Vec::new();
        pack::<1>(&vec![255; w], 0, &mut row, planar);
        let width = if large { 4 } else { 2 };
        let count = (row.len() as u32).to_be_bytes();
        let data = Stripe {
            counts: count[4 - width..].repeat(h),
            runs: row.repeat(h),
        };
        Self {
            stripes: vec![data],
            len: (width + row.len()) * h,
        }
    }
    fn new<const STEP: usize>(
        raw: &[u8],
        w: usize,
        h: usize,
        c: usize,
        large: bool,
        planar: bool,
    ) -> Option<Self> {
        let row = w * STEP;
        let band = row * (65536 / w).max(1);
        let width = if large { 4 } else { 2 };
        #[cfg(feature = "parallel")]
        let chunks = raw.par_chunks(band);
        #[cfg(not(feature = "parallel"))]
        let chunks = raw.chunks(band);
        let stripes = chunks
            .map(|pixels| {
                // Reserve a literal run per 128 bytes on the native threads.
                // Sparse planes touch just the pages they use. Wasm shares
                // one growing heap with all the worker's other layers.
                let room = if cfg!(feature = "parallel") {
                    (w + w.div_ceil(128) + 1) * (pixels.len() / row)
                } else {
                    pixels.len() / (STEP * 3) + 32
                };
                let mut s = Stripe {
                    counts: Vec::with_capacity(width * pixels.len() / row),
                    runs: Vec::with_capacity(room),
                };
                for line in pixels.chunks_exact(row) {
                    let before = s.runs.len();
                    pack::<STEP>(line, c, &mut s.runs, planar);
                    let length = s.runs.len() - before;
                    if !large && length > u16::MAX as usize {
                        return None;
                    }
                    s.counts
                        .extend_from_slice(&(length as u32).to_be_bytes()[4 - width..]);
                }
                Some(s)
            })
            .collect::<Option<Vec<_>>>()?;
        let len = width * h + stripes.iter().map(|s| s.runs.len()).sum::<usize>();
        Some(Self { stripes, len })
    }
    fn table(&self, out: &mut Vec<u8>) {
        for s in &self.stripes {
            out.extend(&s.counts);
        }
    }
    fn runs(&self, out: &mut Vec<u8>) {
        for s in &self.stripes {
            out.extend(&s.runs);
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Target {
    Composite,
    Layer,
    Background,
    Mask,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Settings {
    pub large: bool,
    pub target: Target,
    pub gray: bool,
    pub trim: bool,
}

type Rgba = [u8; 4];

#[inline]
fn visible(block: &[Rgba; 16]) -> bool {
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        use core::arch::wasm32::*;
        let load = |i: usize| {
            let [a, b, c, d] = block.as_chunks::<4>().0[i].map(u32::from_le_bytes);
            u32x4(a, b, c, d)
        };
        let row = v128_or(v128_or(load(0), load(1)), v128_or(load(2), load(3)));
        v128_any_true(v128_and(row, u32x4_splat(0xff00_0000)))
    }
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        let mut bits = 0_u64;
        for pair in block.as_flattened().as_chunks::<8>().0 {
            bits |= u64::from_le_bytes(*pair);
        }
        bits & 0xff00_0000_ff00_0000 != 0
    }
}
#[inline]
fn first(line: &[Rgba]) -> Option<usize> {
    let (groups, tail) = line.as_chunks::<16>();
    if let Some(i) = groups.iter().position(visible) {
        return groups[i].iter().position(|p| p[3] != 0).map(|k| i * 16 + k);
    }
    tail.iter()
        .position(|p| p[3] != 0)
        .map(|k| groups.len() * 16 + k)
}
#[inline]
fn last(line: &[Rgba]) -> Option<usize> {
    let (head, groups) = line.as_rchunks::<16>();
    if let Some(i) = groups.iter().rposition(visible) {
        return groups[i]
            .iter()
            .rposition(|p| p[3] != 0)
            .map(|k| head.len() + i * 16 + k);
    }
    head.iter().rposition(|p| p[3] != 0)
}

/// Bounds of the visible ink in an interleaved RGBA layer. An empty
/// layer collapses to its bottom-right corner in Photoshop's layer table.
pub fn bounds(rgba: &[u8], w: usize, h: usize) -> Option<[usize; 4]> {
    if w == 0 || h == 0 || w.checked_mul(h)?.checked_mul(4)? != rgba.len() {
        return None;
    }
    let empty = |px: &[u8]| first(px.as_chunks::<4>().0).is_none();
    let mut rows = rgba.chunks_exact(4 * w);
    let Some(top) = rows.position(|r| !empty(r)) else {
        return Some([w, h, 0, 0]);
    };
    let bottom = if top + 1 == h {
        h
    } else {
        (top + 1..h)
            .rev()
            .find(|&j| !empty(&rgba[4 * w * j..4 * w * (j + 1)]))
            .map_or(top + 1, |j| j + 1)
    };
    let (mut left, mut right) = (w, 0);
    for row in rgba[4 * w * top..4 * w * bottom].chunks_exact(4 * w) {
        let px = row.as_chunks::<4>().0;
        if let Some(i) = first(&px[..left]) {
            left = i;
        }
        if let Some(i) = last(&px[right..]) {
            right += i + 1;
        }
        if left == 0 && right == w {
            break;
        }
    }
    Some([left, top, right - left, bottom - top])
}

fn convert(slice: &mut [u8], options: Settings) -> (bool, bool) {
    let composite = options.target == Target::Composite;
    let pixels = slice.as_chunks_mut::<4>().0;
    // Most scans are opaque. Checking the channels first lets a complete
    // stripe skip the scalar matte and luminance conversions.
    let mut opacity = u32::MAX;
    let mut spread = 0;
    for &pixel in pixels.iter() {
        let word = u32::from_le_bytes(pixel);
        opacity &= word;
        spread |= word ^ (word >> 8);
    }
    let gray = spread & 0xffff == 0;
    let transparent = opacity >> 24 != 255;
    if (options.gray && !gray) || (composite && transparent) {
        for px in pixels {
            let [r, g, b, a] = *px;
            if options.gray && (r != g || r != b) {
                px[0] = (0.299 * f64::from(r) + 0.587 * f64::from(g) + 0.114 * f64::from(b)).round()
                    as u8;
            }
            if composite && a != 0 && a != 255 {
                // The merged image is matted on white. Grayscale rounds
                // after applying the matte, RGB truncates each component.
                let k = f64::from(a) / 255.;
                let white = 255. * (1. - k);
                if options.gray {
                    px[0] = (f64::from(px[0]) * k + white).round() as u8;
                } else {
                    for v in &mut px[..3] {
                        *v = (f64::from(*v) * k + white) as u8;
                    }
                }
            }
        }
    }
    (gray, transparent)
}
/// The 36-byte little-endian transfer header contains the channel
/// count, four lengths and a cropped [left,top,width,height] rectangle.
/// The PSD bytes that follow use big-endian PackBits row lengths.
pub fn encode(w: usize, h: usize, raw: &mut [u8], options: Settings) -> Option<Vec<u8>> {
    encode_buffer(w, h, raw, options, |_| Vec::new())
}

/// The native bridge owns the request. Once every row has been encoded
/// the original RGBA bytes can hold the finished channel packet.
#[cfg(feature = "parallel")]
pub fn encode_owned(w: usize, h: usize, raw: Vec<u8>, options: Settings) -> Option<Vec<u8>> {
    encode_buffer(w, h, raw, options, std::convert::identity)
}

fn encode_buffer<B: AsMut<[u8]>>(
    w: usize,
    h: usize,
    mut input: B,
    options: Settings,
    take: fn(B) -> Vec<u8>,
) -> Option<Vec<u8>> {
    let raw = input.as_mut();
    if w == 0
        || h == 0
        || w > 300_000
        || h > 300_000
        || w.checked_mul(h)? > LIMIT
        || raw.len() != w * h * 4
    {
        return None;
    }
    let Settings {
        large,
        target,
        gray: mono,
        trim,
    } = options;
    let stride = w;
    let [left, top, w, h] = if trim && matches!(target, Target::Layer | Target::Background) {
        bounds(raw, w, h)?
    } else {
        [0, 0, w, h]
    };
    if w == 0 || h == 0 {
        return Some(container(&[], [left, top, w, h], false, Vec::new()));
    }
    if left != 0 || top != 0 || w != stride {
        for y in 0..h {
            let start = 4 * ((top + y) * stride + left);
            raw.copy_within(start..start + 4 * w, 4 * w * y);
        }
    }
    let raw = &mut raw[..w * h * 4];
    let composite = target == Target::Composite;
    let mask = target == Target::Mask;
    let (gray, transparent) = if mask {
        (true, false)
    } else {
        #[cfg(feature = "parallel")]
        let stats = raw
            .par_chunks_mut(256 * 1024)
            .map(|p| convert(p, options))
            .reduce(|| (true, false), |(g, a), (g1, a1)| (g && g1, a || a1));
        #[cfg(not(feature = "parallel"))]
        let stats = convert(raw, options);
        stats
    };
    let alpha = transparent || target == Target::Layer;
    let one_channel = mono || mask;
    #[cfg(feature = "parallel")]
    let channels = (0..4).into_par_iter();
    #[cfg(not(feature = "parallel"))]
    let channels = 0..4;
    let planes = channels
        .map(|c| {
            if (c == 3 && !alpha) || ((one_channel || gray) && (c == 1 || c == 2)) {
                Some(None)
            } else if c == 3 && !transparent {
                Some(Some(Plane::opaque(w, h, large, mono)))
            } else {
                Plane::new::<4>(raw, w, h, c, large, mono && !mask).map(Some)
            }
        })
        .collect::<Option<Vec<_>>>()?;
    let count = if one_channel { 1 } else { 3 } + usize::from(alpha);
    let order = if !composite && alpha {
        [3, 0, 1, 2]
    } else if one_channel {
        [0, 3, 1, 2]
    } else {
        [0, 1, 2, 3]
    };
    let ordered = order[..count]
        .iter()
        .map(|&i| planes[i].as_ref().or(planes[0].as_ref()).unwrap())
        .collect::<Vec<_>>();
    Some(container(
        &ordered,
        [left, top, w, h],
        composite,
        take(input),
    ))
}

fn container(ordered: &[&Plane], bounds: [usize; 4], composite: bool, mut out: Vec<u8>) -> Vec<u8> {
    let size = 36 + ordered.iter().map(|p| p.len).sum::<usize>();
    // A mostly transparent layer or a tiny crop must not pin the whole
    // input page for the lifetime of a direct save.
    if size > out.capacity() || size * 2 < out.capacity() {
        drop(out);
        out = Vec::with_capacity(size);
    } else {
        out.clear();
    }
    out.extend_from_slice(&(ordered.len() as u32).to_le_bytes());
    for plane in ordered {
        out.extend_from_slice(&(plane.len as u32).to_le_bytes());
    }
    out.resize(20, 0);
    for v in bounds {
        out.extend_from_slice(&(v as u32).to_le_bytes());
    }
    if composite {
        for plane in ordered {
            plane.table(&mut out);
        }
        for plane in ordered {
            plane.runs(&mut out);
        }
    } else {
        for plane in ordered {
            plane.table(&mut out);
            plane.runs(&mut out);
        }
    }
    out
}

// An opaque grey canvas is simultaneously an RGB document's three
// identical colour planes. Encode it just once. The flattened image
// stores every length table first; layers put a table before each plane.
pub fn opaque_gray(
    w: usize,
    h: usize,
    gray: &[u8],
    settings: Settings,
    share: bool,
) -> Option<Vec<u8>> {
    if w == 0
        || h == 0
        || w > 300000
        || h > 300000
        || w.checked_mul(h)? > LIMIT
        || gray.len() != w * h
    {
        return None;
    }
    let Settings {
        large,
        target,
        gray: mono,
        ..
    } = settings;
    let composite = target == Target::Composite;
    let mask = target == Target::Mask;
    let planar = mono && !mask;
    let base = Plane::new::<1>(gray, w, h, 0, large, planar)?;
    let alpha = if target == Target::Layer {
        // A fully opaque layer outside the background still owns a
        // transparency channel. All its rows are identical.
        Some(Plane::opaque(w, h, large, planar))
    } else {
        None
    };
    let n = if mono || mask || share { 1 } else { 3 };
    let ordered = alpha
        .iter()
        .chain(std::iter::repeat_n(&base, n))
        .collect::<Vec<_>>();
    Some(container(&ordered, [0, 0, w, h], composite, Vec::new()))
}

#[cfg(test)]
mod tests {
    use super::*;
    // Compare the entire row, including control bytes and packet boundaries,
    // against the scalar definition. A decoding-only test would miss an
    // early run or a different PSD byte layout.
    fn reference(row: &[u8], planar: bool) -> Vec<u8> {
        let mut dest = Vec::new();
        let mut at = 0;
        while at < row.len() {
            let start = at;
            let value = row[at];
            let full = (at + 128).min(row.len());
            at += 1;
            if row.get(at) == Some(&value) && (planar || row.get(at + 1) == Some(&value)) {
                while at < full && row[at] == value {
                    at += 1;
                }
                dest.extend_from_slice(&[(257 + start - at) as u8, value]);
            } else {
                while at < full
                    && !(at + 2 < row.len() && row[at] == row[at + 1] && row[at] == row[at + 2])
                {
                    at += 1;
                }
                dest.push((at - start - 1) as u8);
                dest.extend_from_slice(&row[start..at]);
            }
        }
        dest
    }
    #[test]
    fn literal_ends_and_crossing_runs_keep_their_control_bytes() {
        let mut random = 7543243u32;
        for width in (1..=268).chain(2045..=2184).chain([4110, 4361, 300000]) {
            let mut row = vec![0u8; width];
            for kind in 0..6 {
                for (i, p) in row.iter_mut().enumerate() {
                    random = random.wrapping_mul(1664525).wrapping_add(1013904223);
                    *p = match kind {
                        0 => 9,
                        1 => (i / 3 % 3) as u8,
                        2 => (random >> 30) as u8,
                        3 if (124..130).contains(&(i % 173)) => 14,
                        4 => ((i + 1) / 127) as u8,
                        _ => (random >> 23) as u8,
                    };
                }
                for planar in [false, true] {
                    let expected = reference(&row, planar);
                    let mut out = Vec::with_capacity(width);
                    pack::<1>(&row, 0, &mut out, planar);
                    assert_eq!(out, expected);
                    for channel in 0..4 {
                        let mut pixels = vec![55u8; width * 4];
                        for (dst, &v) in pixels.as_chunks_mut::<4>().0.iter_mut().zip(&row) {
                            dst[channel] = v;
                        }
                        out.clear();
                        pack::<4>(&pixels, channel, &mut out, planar);
                        assert_eq!(out, expected);
                    }
                }
            }
        }
    }

    #[test]
    fn mono_pages_and_rgba_have_identical_channel_data() {
        for w in [
            1, 2, 3, 7, 16, 63, 127, 128, 129, 130, 131, 256, 309, 929, 2400,
        ] {
            let h = 38;
            let source = (0..w * h)
                .map(|i| (i % w / [1, 2, 3, 5, 8, 24, 128, 201, 9999][i / w % 9]) as u8)
                .collect::<Vec<_>>();
            let mut raw = source.iter().map(|&v| [v, v, v, 255]).collect::<Vec<_>>();
            for target in [
                Target::Background,
                Target::Layer,
                Target::Composite,
                Target::Mask,
            ] {
                for large in [false, true] {
                    for gray in [false, true] {
                        let settings = Settings {
                            target,
                            large,
                            gray,
                            trim: true,
                        };
                        let compact = opaque_gray(w, h, &source, settings, false).unwrap();
                        let expected = encode(w, h, raw.as_flattened_mut(), settings).unwrap();
                        assert!(compact == expected, "{w} {target:?} {large} {gray}");
                    }
                }
            }
        }
    }
    #[test]
    #[cfg(feature = "parallel")]
    fn owned_input_reuses_dense_pixels_without_pinning_an_entire_cropped_page() {
        let w = 453;
        let h = 377;
        let mut seed = 0x422db46fu32;
        let dense = (0..w * h)
            .flat_map(|_| {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                let [r, g, b, _] = seed.to_le_bytes();
                [r, g, b, 255]
            })
            .collect::<Vec<_>>();
        for target in [
            Target::Layer,
            Target::Background,
            Target::Composite,
            Target::Mask,
        ] {
            for large in [false, true] {
                for gray in [false, true] {
                    let settings = Settings {
                        target,
                        large,
                        gray,
                        trim: true,
                    };
                    for crop in [false, true] {
                        let mut pixels = dense.clone();
                        if crop {
                            pixels[4 * w..].fill(0);
                        }
                        let expected = encode(w, h, &mut pixels.clone(), settings).unwrap();
                        let start = pixels.as_ptr();
                        let out = encode_owned(w, h, pixels, settings).unwrap();
                        assert_eq!(out, expected);
                        if !crop && !gray && target != Target::Mask {
                            assert_eq!(out.as_ptr(), start);
                        }
                        if crop && matches!(target, Target::Layer | Target::Background) {
                            assert!(out.capacity() <= out.len() * 2);
                        }
                    }
                }
            }
        }
    }
    #[test]
    fn transparent_padding_and_partial_vectors() {
        for n in 1..=79 {
            let mut px = vec![[255, 213, 3, 0]; n];
            assert_eq!(bounds(px.as_flattened(), n, 1), Some([n, 1, 0, 0]));
            for from in 0..n {
                for to in from..n {
                    px[from][3] = 1;
                    px[to][3] = 255;
                    assert_eq!(
                        bounds(px.as_flattened(), n, 1),
                        Some([from, 0, to + 1 - from, 1])
                    );
                    px[from][3] = 0;
                    px[to][3] = 0;
                }
            }
        }
        assert_eq!(bounds(&[0; 32], usize::MAX, 8), None);
    }
    #[test]
    fn planar_pair_starts_a_run_but_rgb_keeps_a_literal() {
        let input = [5, 0, 0, 255, 5, 0, 0, 255, 0, 0, 0, 255];
        for planar in [false, true] {
            let mut out = vec![];
            pack::<4>(&input, 0, &mut out, planar);
            assert_eq!(out, if planar { [255, 5, 0, 0] } else { [2, 5, 5, 0] });
        }
    }

    #[test]
    fn boundaries_and_malformed_rows() {
        for n in [
            1, 2, 3, 4, 126, 127, 128, 129, 130, 131, 256, 257, 260, 512, 811, 9000,
        ] {
            for span in [1, 2, 3, 4, 11, 126, 127, 128, 129, 257] {
                let row = (0..n)
                    .flat_map(|i| [0, (i / span) as u8, 255, 36])
                    .collect::<Vec<_>>();
                let mut packed = vec![128];
                pack::<4>(&row, 1, &mut packed, false);
                let mut bytes = vec![0; n];
                assert_eq!(unpack(&packed, &mut bytes), Some(()));
                assert!(
                    bytes
                        .iter()
                        .enumerate()
                        .all(|(i, &b)| b == (i / span) as u8)
                );
                assert_eq!(unpack(&packed[..packed.len() - 1], &mut bytes), None);
            }
        }
        for bad in [&[0u8][..], &[128], &[255, 3], &[127, 2]] {
            assert_eq!(unpack(bad, &mut [0]), None);
        }
        for (w, h) in [(0, 1), (3, 3), (1, usize::MAX), (usize::MAX, 0)] {
            assert!(
                encode(
                    w,
                    h,
                    &mut [0; 16],
                    Settings {
                        large: false,
                        target: Target::Composite,
                        gray: false,
                        trim: false
                    }
                )
                .is_none()
            );
        }
    }
}
