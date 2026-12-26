//! Live Levels and Brightness/Contrast. The initial histogram and
//! successive previews use one cropped copy of the selected pixels.
use crate::pixels::{Pixel, with};
use std::cell::RefCell;

type Histogram = [[u32; 256]; 4];
thread_local! {
    static LEVELS:RefCell<Histogram>=const{RefCell::new([[0;256];4])};
}

fn tally<const MASK: bool>(counts: &mut Histogram, src: &[Pixel], mask: &[u8]) -> u32 {
    let [r, g, b, rgb] = counts;
    let mut flags = 0u32;
    for (i, &[red, green, blue, a]) in src.iter().enumerate() {
        if MASK && mask[i] == 0 {
            continue;
        }
        flags |= u32::from((red ^ green) | (green ^ blue)) | ((u32::from(a) ^ 255) << 8);
        if a == 0 {
            continue;
        }
        r[red as usize] += 1;
        g[green as usize] += 1;
        b[blue as usize] += 1;
        let y = 77 * usize::from(red) + 151 * usize::from(green) + 28 * usize::from(blue);
        rgb[y >> 8] += 1;
    }
    u32::from(flags & 255 == 0) | (u32::from(flags < 256) << 1)
}

#[unsafe(no_mangle)]
pub extern "C" fn levels_prepare(mask: u32, histogram: u32) -> u32 {
    with(|s| {
        if s.src.len() != s.dst.len() || (mask != 0 && s.mask.len() != s.src.len()) {
            return 0;
        }
        if mask != 0 {
            s.dst.copy_from_slice(&s.src);
        }
        let mut flags = 4;
        if histogram != 0 {
            flags |= LEVELS.with_borrow_mut(|out| {
                *out = [[0; 256]; 4];
                if mask == 0 {
                    tally::<false>(out, &s.src, &[])
                } else {
                    tally::<true>(out, &s.src, &s.mask)
                }
            });
        }
        flags
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn levels_histogram() -> *const u32 {
    LEVELS.with_borrow(|h| h.as_ptr().cast())
}

pub fn transform<const MASK: bool, const GRAY: bool, const OPAQUE: bool>(
    src: &[Pixel],
    dst: &mut [Pixel],
    alpha: &[u8],
    maps: &[[u8; 256]; 3],
) {
    let [red, green, blue] = maps;
    if GRAY {
        let mut table = [0u32; 256];
        for (out, &v) in table.iter_mut().zip(red) {
            *out = (u32::from(v) * 0x10101) | if OPAQUE { 0xff000000 } else { 0 };
        }
        for (i, (&p, to)) in src.iter().zip(dst).enumerate() {
            if MASK && alpha[i] == 0 {
                continue;
            }
            let base = table[p[0] as usize];
            *to = (if OPAQUE {
                base
            } else {
                base | (u32::from(p[3]) << 24)
            })
            .to_le_bytes();
        }
    } else {
        let mut g = [0u32; 256];
        let mut b = [0u32; 256];
        for i in 0..256 {
            g[i] = u32::from(green[i]) << 8;
            b[i] = (u32::from(blue[i]) << 16) | if OPAQUE { 0xff000000 } else { 0 };
        }
        for (i, (&p, to)) in src.iter().zip(dst).enumerate() {
            if MASK && alpha[i] == 0 {
                continue;
            }
            let px = u32::from_le_bytes(p);
            let base = if OPAQUE { 0 } else { px & 0xff000000 };
            *to = (base
                | u32::from(red[(px & 255) as usize])
                | g[((px >> 8) & 255) as usize]
                | b[((px >> 16) & 255) as usize])
                .to_le_bytes();
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn levels_paint(mask: u32, gray: u32, opaque: u32) {
    with(|s| {
        if s.src.len() != s.dst.len() || (mask != 0 && s.mask.len() != s.src.len()) {
            return;
        }
        let paint = match (mask != 0, gray != 0, opaque != 0) {
            (true, true, _) => transform::<true, true, false>,
            (true, false, _) => transform::<true, false, false>,
            (false, true, true) => transform::<false, true, true>,
            (false, true, false) => transform::<false, true, false>,
            (false, false, true) => transform::<false, false, true>,
            (false, false, false) => transform::<false, false, false>,
        };
        paint(&s.src, &mut s.dst, &s.mask, &s.maps);
    })
}

#[inline]
fn gray(r: u8, g: u8, b: u8) -> u8 {
    // Exact integer weights except at a half step, where JS computes
    // in the document's floating point sRGB colour space.
    let y = 299 * u32::from(r) + 587 * u32::from(g) + 114 * u32::from(b);
    if y % 1000 == 500 {
        (0.299 * f64::from(r) + 0.587 * f64::from(g) + 0.114 * f64::from(b)).round() as u8
    } else {
        ((y + 500) / 1000) as u8
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn grayscale(include_clear: u32) -> u32 {
    with(|s| {
        let mut changed = false;
        for p in &mut s.src {
            let [r, g, b, a] = *p;
            if (r == g && r == b) || (a == 0 && include_clear == 0) {
                continue;
            }
            let y = gray(r, g, b);
            *p = [y, y, y, a];
            changed = true;
        }
        u32::from(changed)
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn luma_agrees_with_published_rounding_for_every_rgb() {
        for c in 0..=0xffffffu32 {
            let [r, g, b, _] = c.to_le_bytes();
            assert_eq!(
                gray(r, g, b),
                (0.299 * r as f64 + 0.587 * g as f64 + 0.114 * b as f64).round() as u8
            );
        }
    }
    #[test]
    fn histogram_excludes_masked_and_transparent_pixels() {
        let mut hist = [[0u32; 256]; 4];
        let data = [
            [90, 80, 70, 0],
            [22, 22, 22, 255],
            [43, 23, 255, 255],
            [22, 22, 22, 32],
        ];
        assert_eq!(tally::<true>(&mut hist, &data, &[0, 1, 0, 1]), 1);
        for c in &hist {
            assert_eq!(c[22], 2);
            assert_eq!(c.iter().sum::<u32>(), 2);
        }
        assert_eq!(tally::<false>(&mut hist, &data, &[]), 0);
    }
}
