//! Refine detected letters against the original pixels. Follow a white
//! outline only until the first non-paper sample and respect selection holes.
use super::{Pixel, WORK, area, pixels};
use std::ptr;

fn distance(a: Pixel, b: Pixel) -> u8 {
    a[0].abs_diff(b[0])
        .max(a[1].abs_diff(b[1]))
        .max(a[2].abs_diff(b[2]))
}
fn letters(data: &[Pixel], w: usize, h: usize, kind: u32, model: Option<&[u8]>) -> Vec<u8> {
    let ink = model.map_or(0, |mask| mask.iter().map(|&v| v as usize).sum::<usize>()) as f64;
    let n = (w * h) as f64;
    let usable = model.filter(|_| ink >= n * 0.005 && ink < n * 0.95);
    if let Some(mask) = usable
        && kind != 0
    {
        return mask.to_vec();
    }
    let mut bins = [0u32; 4096];
    let mut peak = 0;
    let mut background = [0; 4];
    let mut sample = |p: Pixel| {
        let key =
            usize::from(p[0] >> 4) * 256 + usize::from(p[1] >> 4) * 16 + usize::from(p[2] >> 4);
        bins[key] += 1;
        if bins[key] > peak {
            peak = bins[key];
            background = p;
        }
    };
    for x in 0..w {
        sample(data[x]);
        sample(data[(h - 1) * w + x]);
    }
    for y in 0..h {
        sample(data[y * w]);
        sample(data[y * w + w - 1]);
    }
    let plain = f64::from(peak) > ((w + h) * 2) as f64 * 0.56;
    if let Some(mask) = usable
        && !plain
    {
        return mask.to_vec();
    }
    let r = ((w.min(h) as f64 / 24.).round() as usize).clamp(2, 7);
    let mut mask = vec![0; data.len()];
    let mut count = 0;
    for y in 0..h {
        for x in 0..w {
            let i = y * w + x;
            let p = data[i];
            let seen = if plain {
                distance(p, background) > 32
            } else {
                distance(p, data[y * w + x.saturating_sub(r)]) > 72
                    || distance(p, data[y * w + (x + r).min(w - 1)]) > 72
                    || distance(p, data[y.saturating_sub(r) * w + x]) > 72
                    || distance(p, data[(y + r).min(h - 1) * w + x]) > 72
            };
            if seen {
                mask[i] = 1;
                count += 1;
            }
        }
    }
    if f64::from(count) < n * if plain { 0.012 } else { 0.065 } {
        mask.fill(1);
        return mask;
    }
    if plain {
        if let Some(model) = usable
            && ink > n * 0.1
            && f64::from(count) > 1.5 * ink
        {
            return model.to_vec();
        }
        return mask;
    }
    let mut enclosed = vec![0u8; mask.len()];
    let mut bridge = |start: usize, step: usize, len: usize| {
        let mut previous = None;
        for i in 0..len {
            if mask[start + i * step] == 0 {
                continue;
            }
            if let Some(last) = previous
                && i - last <= 5 * r
            {
                for j in last + 1..i {
                    enclosed[start + j * step] += 1;
                }
            }
            previous = Some(i);
        }
    };
    for y in 0..h {
        bridge(y * w, 1, w);
    }
    for x in 0..w {
        bridge(x, w, h);
    }
    for (v, c) in mask.iter_mut().zip(enclosed) {
        if c == 2 {
            *v = 1;
        }
    }
    mask
}

fn outlined(data: &[Pixel], inner: &[u8], w: usize, h: usize, scope: Option<&[u8]>) -> Vec<u8> {
    let mut extended = inner.to_vec();
    let rgb = |at: usize| &data[at][..3];
    let white = |p: usize| rgb(p).iter().all(|&c| c >= 230);
    let total = |p: usize| rgb(p).iter().map(|&v| u16::from(v)).sum::<u16>();
    let selected = |p: usize| scope.is_none_or(|m| m[p] != 0);
    for (i, &on) in inner.iter().enumerate() {
        if on == 0 || !white(i) {
            continue;
        }
        let (x, y) = (i % w, i / w);
        for (dir, room) in [
            (-1isize, x),
            (1, w - x - 1),
            (-(w as isize), y),
            (w as isize, h - y - 1),
        ] {
            let pos = |n: usize| i.wrapping_add_signed(dir * n as isize);
            if room < 2 || inner[pos(1)] != 0 {
                continue;
            }
            for n in 1..=room.min(8) {
                let q = pos(n);
                if !selected(q) {
                    break;
                }
                if white(q) {
                    continue;
                }
                let fade = n <= 7
                    && n < room
                    && selected(pos(n + 1))
                    && rgb(q).iter().all(|&c| c >= 180)
                    && total(q) > total(pos(n + 1)) + 90;
                for k in 1..n + usize::from(fade) {
                    extended[pos(k)] = 1;
                }
                break;
            }
        }
    }
    extended
}
#[unsafe(no_mangle)]
pub extern "C" fn text_scope(n: usize) -> *mut u8 {
    WORK.with_borrow_mut(|s| {
        if n > 32 * 1024 * 1024 {
            return ptr::null_mut();
        }
        s.scope.resize(n, 0);
        s.scope.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn text_block(w: usize, h: usize, kind: u32, has_mask: u32) -> *const u8 {
    pixels::with(|p| {
        WORK.with_borrow_mut(|s| {
            if area(w, h) != Some(p.src.len()) || p.src.len() != p.mask.len() {
                return ptr::null();
            }
            s.out = if kind == u32::MAX {
                if has_mask != 0 && s.scope.len() != p.src.len() {
                    return ptr::null();
                }
                outlined(&p.src, &p.mask, w, h, (has_mask != 0).then_some(&s.scope))
            } else {
                letters(&p.src, w, h, kind, (has_mask != 0).then_some(&p.mask))
            };
            s.out.as_ptr()
        })
    })
}
