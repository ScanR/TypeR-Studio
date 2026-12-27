//! Composite a completed dab into the CPU-backed layer without making
//! a second canvas, or causing a snapshot of the whole page. The paint
//! itself is coverage in straight RGBA. Perform each operation in
//! premultiplied components and convert only when ink touches a pixel.
use super::{Pixel, pixels};
use crate::styles::blend::{premultiply, straight};

#[inline(always)]
fn rounded(n: u32) -> u32 {
    (n + 127) / 255
}

fn apply(under: &mut [Pixel], above: &[Pixel], alpha: u32, mode: u32) {
    for (paper, ink) in under.iter_mut().zip(above) {
        if ink[3] == 0 {
            continue;
        }
        let a = u32::from(paper[3]);
        if mode != 0 && a == 0 {
            continue;
        }
        let b = rounded(u32::from(ink[3]) * alpha);
        if b == 0 {
            continue;
        }
        if mode == 0 && (b == 255 || a == 0) {
            *paper = [ink[0], ink[1], ink[2], b as u8];
            continue;
        }
        let mut back = premultiply(*paper);
        let shade = if mode == 0 {
            255
        } else if mode == 1 {
            a
        } else {
            0
        };
        for i in 0..3 {
            let value = u32::from(ink[i]) * b;
            let source = if mode == 0 {
                value
            } else {
                rounded(value * shade)
            };
            back[i] = rounded(source + u32::from(back[i]) * (255 - b)).min(255) as u8;
        }
        back[3] = match mode {
            0 => (a + b - rounded(a * b)) as u8,
            1 => a as u8,
            _ => rounded(a * (255 - b)) as u8,
        };
        *paper = straight(back);
    }
}

// An undo rectangle and the ink inside it need not share an origin.
// During replay several strokes can also share the same background.
const MAX: usize = 1024 * 1024;
thread_local! {static PAPER:std::cell::RefCell<Vec<Pixel>>=const{std::cell::RefCell::new(Vec::new())};}

#[unsafe(no_mangle)]
pub extern "C" fn round_paper(n: usize) -> *mut u8 {
    if !(1..=MAX).contains(&n) {
        return std::ptr::null_mut();
    }
    PAPER.with_borrow_mut(|paper| {
        paper.resize(n, [0; 4]);
        paper.as_mut_ptr().cast()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn round_apply(
    stride: usize,
    x: usize,
    y: usize,
    w: usize,
    h: usize,
    opacity: f64,
    mode: u32,
) -> u32 {
    if !(1..=512).contains(&w)
        || !(1..=512).contains(&h)
        || !(1..=MAX).contains(&stride)
        || x > stride
        || y > MAX
        || x + w > stride
        || !(0.0..=1.0).contains(&opacity)
        || mode > 2
    {
        return 0;
    }
    let alpha = (opacity * 255.).round() as u32;
    pixels::with(|p| {
        PAPER.with_borrow_mut(|paper| {
            if p.dst.len() < w * h || paper.len() % stride != 0 || y + h > paper.len() / stride {
                return 0;
            }
            let rows = paper[y * stride..(y + h) * stride].chunks_exact_mut(stride);
            for (row, ink) in rows.zip(p.dst.chunks_exact(w)) {
                apply(&mut row[x..x + w], ink, alpha, mode);
            }
            1
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn alpha_union_lock_and_erase() {
        for mode in [0, 1, 2] {
            for opacity in [0, 1, 9, 131, 254, 255] {
                for a in 0..=255u8 {
                    for b in 0..=255u8 {
                        let old = [229, 19, 83, a];
                        let mut out = [old];
                        apply(&mut out, &[[211, 64, 233, b]], opacity, mode);
                        let cover = (f64::from(opacity) * f64::from(b) / 255.).round() / 255.;
                        let expected = f64::from(a) * (if mode == 1 { 1. } else { 1. - cover })
                            + if mode == 0 { 255. * cover } else { 0. };
                        assert_eq!(out[0][3], expected.round() as u8);
                        if cover == 0. {
                            assert_eq!(out[0], old);
                        }
                    }
                }
            }
        }
        assert!(round_paper(0).is_null());
        assert!(round_paper(MAX + 1).is_null());
        assert!(!round_paper(97 * 12).is_null());
        pixels::with(|p| p.dst = vec![[23, 131, 231, 255]; 51 * 7]);
        PAPER.with_borrow_mut(|p| p.fill([0; 4]));
        assert_eq!(round_apply(97, 46, 5, 51, 7, 1., 0), 1);
        PAPER.with_borrow(|p| {
            for (i, pixel) in p.iter().enumerate() {
                assert_eq!(
                    *pixel,
                    if i % 97 >= 46 && i / 97 >= 5 {
                        [23, 131, 231, 255]
                    } else {
                        [0; 4]
                    }
                );
            }
        });
        for (stride, x, y, w, h) in [
            (0, 1, 1, 1, 1),
            (96, 0, 1, 1, 1),
            (97, 1, 1, 0, 7),
            (97, 47, 5, 51, 7),
            (97, 46, 6, 51, 7),
            (97, 46, 4, 51, 8),
            (usize::MAX, 0, 0, 1, 1),
            (97, 1, usize::MAX, 51, 7),
            (97, usize::MAX, 0, 3, 7),
            (97, 1, 2, usize::MAX, 7),
        ] {
            assert_eq!(round_apply(stride, x, y, w, h, 1., 0), 0);
        }
        assert_eq!(round_apply(97, 1, 1, 2, 2, f64::NAN, 0), 0);
        assert_eq!(round_apply(97, 1, 1, 2, 2, 1.1, 0), 0);
        assert_eq!(round_apply(97, 1, 1, 2, 2, 1., 3), 0);
    }
}
