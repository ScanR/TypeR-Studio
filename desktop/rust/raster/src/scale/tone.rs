//! Auto-detect moiré after scaling a page. An edge in the artwork is
//! excluded by the 5-by-5 flatness test, even near adjacent text.
//! Only the twelve lines needed by a row of tiles are retained.
use crate::pixels::{self, Pixel};

const TILE: usize = 8;
const LINES: usize = TILE + 4;
#[derive(Clone, Copy, Default)]
struct Sample {
    small: f32,
    plain: f32,
}

fn grey(p: Pixel) -> f32 {
    (0.30 * f64::from(p[0]) + 0.59 * f64::from(p[1]) + 0.11 * f64::from(p[2])) as f32
}

fn differs(lines: &[Sample], w: usize, left: usize) -> bool {
    for j in 1..LINES - 1 {
        let at = j * w + left + 1;
        if lines[at..at + TILE + 2]
            .iter()
            .any(|s| (f64::from(s.small) - f64::from(s.plain)).abs() > 10.)
        {
            return true;
        }
    }
    false
}

fn affected(lines: &[Sample], w: usize, x: usize, y: usize) -> bool {
    let (mut lo, mut hi) = (255f32, 0f32);
    for j in y..y + 5 {
        for p in &lines[j * w + x..j * w + x + 5] {
            lo = lo.min(p.small);
            hi = hi.max(p.small);
            if f64::from(hi) - f64::from(lo) > 12. {
                return false;
            }
        }
    }
    let (mut a, mut b) = (0., 0.);
    let (mut lo, mut hi) = (255f32, 0f32);
    for j in y + 1..y + 4 {
        for p in &lines[j * w + x + 1..j * w + x + 4] {
            a += f64::from(p.small);
            b += f64::from(p.plain);
            lo = lo.min(p.plain);
            hi = hi.max(p.plain);
        }
    }
    (a - b).abs() > 12. * 9. || f64::from(hi) - f64::from(lo) > 32.
}
fn tile(lines: &[Sample], w: usize, left: usize) -> bool {
    if !differs(lines, w, left) {
        return false;
    }
    let mut count = 0;
    for y in 0..TILE {
        for x in left..left + TILE {
            count += usize::from(affected(lines, w, x, y));
            if count >= TILE * TILE / 2 {
                return true;
            }
        }
        if count + (TILE - 1 - y) * TILE < TILE * TILE / 2 {
            return false;
        }
    }
    false
}

fn detect(small: &[Pixel], plain: &[Pixel], w: usize, h: usize) -> bool {
    if w < LINES || h < LINES {
        return false;
    }
    let across = (w - 4) / TILE;
    let down = (h - 4) / TILE;
    let need = (across * down).div_ceil(1000).max(3);
    let mut found = 0;
    let mut lines = vec![Sample::default(); w * LINES];
    for ty in 0..down {
        let page = ty * TILE * w;
        let start = if ty == 0 {
            0
        } else {
            lines.copy_within(w * TILE.., 0);
            w * 4
        };
        for (i, p) in lines.iter_mut().enumerate().skip(start) {
            let j = page + i;
            *p = Sample {
                small: grey(small[j]),
                plain: grey(plain[j]),
            };
        }
        for tx in 0..across {
            found += usize::from(tile(&lines, w, tx * TILE));
            if found >= need {
                return true;
            }
        }
    }
    false
}

#[unsafe(no_mangle)]
pub extern "C" fn screen_detect(w: usize, h: usize) -> i32 {
    pixels::with(|p| {
        if crate::area(w, h) != Some(p.src.len()) || p.src.len() != p.dst.len() || w > 60000 {
            return -1;
        }
        i32::from(detect(&p.src, &p.dst, w, h))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn threshold_is_strict_and_one_or_two_small_marks_are_not_a_screen() {
        let (w, h) = (28, 12);
        let a = vec![[100; 4]; w * h];
        let mut b = vec![[112; 4]; w * h];
        assert!(!detect(&a, &b, w, h));
        b[..].fill([113; 4]);
        assert!(detect(&a, &b, w, h));
        for row in b.chunks_exact_mut(w) {
            row[17..].fill([100; 4]);
        }
        assert!(!detect(&a, &b, w, h));
    }
}
