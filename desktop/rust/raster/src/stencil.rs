//! Selection arithmetic over the affected rectangle. A mask is kept in
//! the shared pixel workspace through cropping and boundary extraction.
use crate::{area, pixels};
use std::cell::RefCell;

thread_local! {static INPUT:RefCell<Vec<u8>>=const{RefCell::new(Vec::new())};}
#[unsafe(no_mangle)]
pub extern "C" fn stencil_input(n: usize) -> *mut u8 {
    if n > 32 * 1024 * 1024 {
        return std::ptr::null_mut();
    }
    INPUT.with_borrow_mut(|v| {
        v.resize(n, 0);
        v.as_mut_ptr()
    })
}

// 0 = paint, 1 = subtract, 2 = intersect, 3 = copy, 4 = threshold.
fn row(dst: &mut [u8], src: &[u8], op: u32) {
    match op {
        0 => {
            for (a, &b) in dst.iter_mut().zip(src) {
                *a |= u8::from(b != 0);
            }
        }
        1 => {
            for (a, &b) in dst.iter_mut().zip(src) {
                *a &= u8::from(b == 0);
            }
        }
        2 => {
            for (a, &b) in dst.iter_mut().zip(src) {
                *a &= u8::from(b != 0);
            }
        }
        3 => {
            for (a, &b) in dst.iter_mut().zip(src) {
                *a = u8::from(b != 0);
            }
        }
        4 => {
            for (a, &b) in dst.iter_mut().zip(src) {
                *a &= b >> 7;
            }
        }
        _ => {}
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn stencil_stamp(
    w: usize,
    h: usize,
    left: usize,
    top: usize,
    width: usize,
    height: usize,
    solid: u32,
    op: u32,
) -> u32 {
    pixels::with(|p| {
        INPUT.with_borrow(|input| {
            if area(w, h) != Some(p.mask.len())
                || width == 0
                || height == 0
                || width > w
                || height > h
                || left > w - width
                || top > h - height
                || op > 4
                || solid == 0 && input.len() != width * height
            {
                return 0;
            }
            for y in 0..height {
                let start = (y + top) * w + left;
                let dst = &mut p.mask[start..start + width];
                if solid != 0 {
                    if op != 2 {
                        dst.fill(u8::from(op != 1));
                    }
                } else {
                    row(dst, &input[y * width..(y + 1) * width], op);
                }
            }
            1
        })
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn stencil_alpha() -> u32 {
    pixels::with(|p| {
        if p.src.len() != p.mask.len() {
            return 0;
        }
        for (x, p) in p.mask.iter_mut().zip(&p.src) {
            *x = p[3] >> 7;
        }
        1
    })
}
fn trim(mask: &mut Vec<u8>, w: usize, h: usize) -> [usize; 4] {
    let (mut left, mut right, mut top, mut bottom) = (w, 0, h, 0);
    for (j, row) in mask.chunks_exact(w).enumerate() {
        let mut x = 0;
        // A 64-bit zero test skips unpainted margins in a single load.
        while x + 8 <= w && row[x..x + 8] == [0; 8] {
            x += 8;
        }
        while x < w && row[x] == 0 {
            x += 1;
        }
        if x == w {
            continue;
        }
        left = left.min(x);
        top = top.min(j);
        bottom = j + 1;
        if right < w {
            let mut end = w;
            while end >= 8 && row[end - 8..end] == [0; 8] {
                end -= 8;
            }
            while row[end - 1] == 0 {
                end -= 1;
            }
            right = right.max(end);
        }
    }
    if bottom == 0 {
        return [0; 4];
    }
    let width = right - left;
    let height = bottom - top;
    if width != w || height != h {
        if width == w {
            mask.copy_within(top * w..bottom * w, 0);
        } else {
            for y in 0..height {
                let from = (top + y) * w + left;
                mask.copy_within(from..from + width, y * width);
            }
        }
        mask.truncate(width * height);
    }
    [left, top, width, height]
}
#[unsafe(no_mangle)]
pub extern "C" fn stencil_crop(w: usize, h: usize) -> *const usize {
    pixels::with(|p| {
        if area(w, h) != Some(p.mask.len()) {
            return std::ptr::null();
        }
        p.bounds = trim(&mut p.mask, w, h);
        p.bounds.as_ptr()
    })
}

// Soft path selections keep a fringe with coverage below 50%. The
// marching boundary follows the threshold mask inside that larger box.
// For PSD export, trim against either white or black and write grey RGBA.
#[unsafe(no_mangle)]
pub extern "C" fn stencil_soft(w: usize, h: usize, mode: u32) -> *const usize {
    pixels::with(|p| {
        if area(w, h) != Some(p.src.len()) || p.src.len() != p.mask.len() || mode > 2 {
            return std::ptr::null();
        }
        let inverse = if mode == 2 { 255 } else { 0 };
        for (pt, v) in p.src.iter().zip(p.mask.iter_mut()) {
            *v = pt[3] ^ inverse;
        }
        p.bounds = trim(&mut p.mask, w, h);
        let empty = [0; 4];
        if p.bounds == empty {
            return p.bounds.as_ptr();
        }
        if mode == 0 {
            let mut max = 0;
            let mut soft = false;
            for &v in &p.mask {
                max = max.max(v);
                soft |= v != 0 && v != 255;
            }
            if max < 128 {
                p.bounds = empty;
            } else {
                INPUT.with_borrow_mut(|out| {
                    out.clear();
                    if soft {
                        out.extend_from_slice(&p.mask);
                    }
                });
                for v in &mut p.mask {
                    *v >>= 7;
                }
            }
        } else {
            for (p, &v) in p.src.iter_mut().zip(&p.mask) {
                let g = v ^ inverse;
                *p = [g, g, g, 255];
            }
        }
        p.bounds.as_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn stencil_soft_alpha() -> *const u8 {
    INPUT.with_borrow(|input| {
        if input.is_empty() {
            std::ptr::null()
        } else {
            input.as_ptr()
        }
    })
}

// Histograms the lettering panel needs for choosing its text colour.
// Translucent pixels here are sampled after compositing the page.
thread_local! {static COUNTS:RefCell<[[u32;256];3]>=const{RefCell::new([[0;256];3])};}
#[unsafe(no_mangle)]
pub extern "C" fn stencil_histograms(masked: u32) -> *const u32 {
    pixels::with(|p| {
        COUNTS.with_borrow_mut(|hist| {
            if masked != 0 && p.mask.len() != p.src.len() {
                return std::ptr::null();
            }
            *hist = [[0; 256]; 3];
            let [red, green, blue] = hist;
            for (i, &[r, g, b, _]) in p.src.iter().enumerate() {
                if masked != 0 && p.mask[i] == 0 {
                    continue;
                }
                red[r as usize] += 1;
                green[g as usize] += 1;
                blue[b as usize] += 1;
            }
            hist.as_ptr().cast()
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn arbitrary_alpha_is_boolean() {
        for x in 0..=255u8 {
            let mut out = [0, 1];
            row(&mut out, &[x, x], 0);
            assert_eq!(out, [u8::from(x != 0), 1]);
            row(&mut out, &[x, x], 1);
            assert_eq!(out, [0, u8::from(x == 0)]);
            row(&mut out, &[x, x], 2);
            assert_eq!(out, [0, 0]);
        }
    }
    #[test]
    fn trim_in_place_matches_reference_rectangles() {
        for w in 1..=35 {
            for h in [1, 3, 11, 56] {
                for offset in 0..29usize {
                    let input: Vec<_> = (0..w * h)
                        .map(|p| u8::from((p * 43 + offset + 17) % 71 == 5))
                        .collect();
                    let mut out = input.clone();
                    let [l, t, bw, bh] = trim(&mut out, w, h);
                    let mut recovered = vec![0; w * h];
                    for j in 0..bh {
                        let dst = (j + t) * w + l;
                        recovered[dst..dst + bw].copy_from_slice(&out[j * bw..(j + 1) * bw]);
                    }
                    assert_eq!(recovered, input);
                    if bw != 0 {
                        assert!(out[..bw].contains(&1) && out[out.len() - bw..].contains(&1));
                        assert!(out.chunks_exact(bw).any(|r| r[0] == 1));
                        assert!(out.chunks_exact(bw).any(|r| r[bw - 1] == 1));
                    }
                }
            }
        }
    }
}
