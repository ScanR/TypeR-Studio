//! Pixel coverage, chamfer growth with a fractional starting distance,
//! and a separable tent filter with subpixel outer taps.
const SQRT2: f64 = std::f64::consts::SQRT_2;
const SQRT5: f64 = 2.236_067_977_499_79;

fn relax<const REVERSE: bool>(dst: &mut [f32], w: usize, h: usize) {
    let at = |i: usize| if REVERSE { w * h - 1 - i } else { i };
    for y in 0..h {
        for x in 0..w {
            let i = y * w + x;
            let mut d = dst[at(i)] as f64;
            if d <= 0. {
                continue;
            }
            let mut take = |j: usize, weight: f64| {
                let v = dst[at(j)] as f64 + weight;
                if v < d {
                    d = v;
                }
            };
            if x > 0 {
                take(i - 1, 1.);
            }
            if y > 0 {
                let u = i - w;
                take(u, 1.);
                if x > 0 {
                    take(u - 1, SQRT2);
                }
                if x + 1 < w {
                    take(u + 1, SQRT2);
                }
                if x > 1 {
                    take(u - 2, SQRT5);
                }
                if x + 2 < w {
                    take(u + 2, SQRT5);
                }
                if y > 1 {
                    if x > 0 {
                        take(u - w - 1, SQRT5);
                    }
                    if x + 1 < w {
                        take(u - w + 1, SQRT5);
                    }
                }
            }
            dst[at(i)] = d as f32;
        }
    }
}

fn shift(src: &[f32], dst: &mut [f32], w: usize, dx: isize, dy: isize, invert: bool) {
    let left = dx.clamp(0, w as isize) as usize;
    let right = (w as isize + dx).clamp(0, w as isize) as usize;
    let edge = if invert { 1. } else { 0. };
    for (y, row) in dst.chunks_exact_mut(w).enumerate() {
        let sy = (y as isize - dy) as usize;
        if sy >= src.len() / w || right <= left {
            row.fill(edge);
            continue;
        }
        row[..left].fill(edge);
        row[right..].fill(edge);
        let x = (left as isize - dx) as usize;
        let from = &src[sy * w + x..sy * w + x + right - left];
        if invert {
            for (d, v) in row[left..right].iter_mut().zip(from) {
                *d = 1. - v;
            }
        } else {
            row[left..right].copy_from_slice(from);
        }
    }
}

fn pass(src: &[f32], dst: &mut [f32], width: f64) {
    let radius = ((width - 1.) * 0.5).floor() as usize;
    let fraction = (width - 1. - 2. * radius as f64) * 0.5;
    let scale = 1. / width;
    let last = src.len() - 1;
    let mut total = 0.;
    for _ in 0..radius {
        total += src[0] as f64;
    }
    for k in 0..=radius {
        total += src[k.min(last)] as f64;
    }
    for (i, dst) in dst.iter_mut().enumerate() {
        let add = src[(i + radius + 1).min(last)] as f64;
        let edge = src[i.saturating_sub(radius + 1)] as f64;
        *dst = ((total + fraction * (edge + add)) * scale) as f32;
        total += add - src[i.saturating_sub(radius)] as f64;
    }
}

fn tent(map: &mut [f32], w: usize, h: usize, size: f64, cache: &mut Vec<f32>) {
    // Transpose a few columns at a time to keep consecutive accesses
    // inside one cache line, even on a very wide page.
    const STRIPE: usize = 16;
    let n = h.max(w);
    cache.resize(n + h * STRIPE, 0.);
    let (b, columns) = cache.split_at_mut(n);
    for row in map.chunks_exact_mut(w) {
        pass(row, &mut b[..w], size);
        pass(&b[..w], row, size);
    }
    for start in (0..w).step_by(STRIPE) {
        let count = (w - start).min(STRIPE);
        for (y, row) in map.chunks_exact(w).enumerate() {
            for c in 0..count {
                columns[c * h + y] = row[start + c];
            }
        }
        for col in columns[..h * count].chunks_exact_mut(h) {
            pass(col, &mut b[..h], size);
            pass(&b[..h], col, size);
        }
        for (y, row) in map.chunks_exact_mut(w).enumerate() {
            for c in 0..count {
                row[start + c] = columns[c * h + y];
            }
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn fx_filter(dx: i32, dy: i32, invert: u32, grow: u32, width: f64) {
    super::with(|s| {
        let (w, h) = (s.w, s.h);
        if w == 0 || h == 0 {
            return;
        }
        let data = &mut s.map;
        shift(
            &s.shape,
            data,
            w,
            dx.clamp(-65536, 65536) as isize,
            dy.clamp(-65536, 65536) as isize,
            invert != 0,
        );
        if grow > 0 {
            // The input is consumed by the first pass, so a separate
            // W*H distance surface would just duplicate this allocation.
            for v in data.iter_mut() {
                *v = if *v > 0. { 0.5 - *v } else { 1e6 };
            }
            relax::<false>(data, w, h);
            relax::<true>(data, w, h);
            for v in data.iter_mut() {
                *v = ((grow as f64 + 0.5) - *v as f64).clamp(0., 1.) as f32;
            }
        }
        if width > 1. {
            tent(data, w, h, width.min(512.), &mut s.scratch);
        }
    });
}
