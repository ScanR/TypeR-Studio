//! Blank margins and short lines need not occupy a full RGBA surface in
//! the lettering cache. Copy visible horizontal strips from the finished
//! pixels, without changing their colour or resolution.
use crate::GLYPHS;
use std::cmp::Reverse;

const BAND: usize = 16;

#[derive(Default)]
pub(super) struct Atlas {
    // Document-local x, y, width, height followed by packed x and y.
    strips: Vec<[u32; 6]>,
    rows: Vec<usize>,
    view: [u32; 5],
}

impl Atlas {
    fn pack(&mut self, w: usize, h: usize, src: &[u8], dst: &mut Vec<u8>) -> bool {
        if !(1..=16384).contains(&w)
            || !(1..=4096).contains(&h)
            || w * h > 2 * 1024 * 1024
            || w * h * 4 != src.len()
        {
            return false;
        }
        self.strips.clear();
        for top in (0..h).step_by(BAND) {
            let bottom = (top + BAND).min(h);
            let mut left = w;
            let mut right = 0;
            for row in src[top * w * 4..bottom * w * 4].chunks_exact(w * 4) {
                let pixels = row.as_chunks::<4>().0;
                // Only search outside the columns already covered.
                if let Some(i) = pixels[..left].iter().position(|p| p[3] != 0) {
                    left = i;
                }
                if let Some(i) = pixels[right..].iter().rposition(|p| p[3] != 0) {
                    right += i + 1;
                }
                if left == 0 && right == w {
                    break;
                }
            }
            if right > left {
                self.strips.push([
                    left as u32,
                    top as u32,
                    (right - left) as u32,
                    (bottom - top) as u32,
                    0,
                    0,
                ]);
            }
        }
        // First fit, widest first. There are at most 256 strips.
        self.strips.sort_unstable_by_key(|r| Reverse(r[2]));
        let Some(first) = self.strips.first() else {
            return false;
        };
        let width = first[2] as usize;
        self.rows.clear();
        for b in &mut self.strips {
            let n = b[2] as usize;
            let row = self
                .rows
                .iter()
                .position(|x| *x + n <= width)
                .unwrap_or_else(|| {
                    self.rows.push(0);
                    self.rows.len() - 1
                });
            b[4] = self.rows[row] as u32;
            b[5] = (row * BAND) as u32;
            self.rows[row] += n;
        }
        let height = self.rows.len() * BAND;
        // A modest saving is not worth multiple calls to drawImage.
        if width * height * 5 > w * h * 4 {
            return false;
        }
        dst.clear();
        dst.resize(width * height * 4, 0);
        for strip in &self.strips {
            let [left, top, n, lines, x, y] = strip.map(|n| n as usize);
            for j in 0..lines {
                let a = ((top + j) * w + left) * 4;
                let b = ((y + j) * width + x) * 4;
                dst[b..b + n * 4].copy_from_slice(&src[a..a + n * 4]);
            }
        }
        self.view = [
            width as u32,
            height as u32,
            dst.as_ptr() as u32,
            self.strips.as_ptr() as u32,
            self.strips.len() as u32,
        ];
        true
    }
}

// Reuse the text input buffer after finish_text. The bridge copies both
// the image and the strip coordinates before the next glyph call.
#[unsafe(no_mangle)]
pub extern "C" fn text_atlas(w: usize, h: usize) -> *const u32 {
    GLYPHS.with_borrow_mut(|s| {
        if s.atlas.pack(w, h, &s.pixels, &mut s.data) {
            s.atlas.view.as_ptr()
        } else {
            std::ptr::null()
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_colour_and_position_across_empty_rows_and_partial_strips() {
        let mut atlas = Atlas::default();
        let mut packed = Vec::new();
        for (w, h) in [(47, 127), (512, 311), (795, 516), (4095, 433), (357, 4096)] {
            let mut original = vec![0u8; w * h * 4];
            for y in 0..h {
                let row = y / BAND;
                if row % 5 == 1 {
                    continue;
                }
                let span = match row % 4 {
                    0 => w,
                    1 => w / 4,
                    2 => 1,
                    _ => w / 3,
                };
                let offset = if row.is_multiple_of(2) { 0 } else { w - span };
                for x in offset..offset + span {
                    let i = (y * w + x) * 4;
                    original[i..i + 4].copy_from_slice(&[
                        x as u8,
                        y as u8,
                        (x ^ y) as u8,
                        1 + ((x + y) % 255) as u8,
                    ]);
                }
            }
            assert!(atlas.pack(w, h, &original, &mut packed));
            let [width, height, ..] = atlas.view;
            assert_eq!(packed.len(), (width * height * 4) as usize);
            assert!(packed.len() * 5 <= original.len() * 4);
            let mut result = vec![0u8; original.len()];
            for strip in &atlas.strips {
                let [left, top, n, lines, x, y] = strip.map(|v| v as usize);
                assert!(x + n <= width as usize && y + lines <= height as usize);
                assert!(left + n <= w && top + lines <= h);
                for j in 0..lines {
                    let a = ((top + j) * w + left) * 4;
                    let b = ((y + j) * width as usize + x) * 4;
                    result[a..a + n * 4].copy_from_slice(&packed[b..b + n * 4]);
                }
            }
            assert!(original == result, "{w} × {h}");
        }
    }
    #[test]
    fn reject_invalid_or_unprofitable_images_without_writing() {
        let mut atlas = Atlas::default();
        let mut packed = vec![7];
        for (w, h) in [
            (0, 1),
            (1024, 65),
            (usize::MAX, usize::MAX),
            (16385, 1),
            (1, 4097),
        ] {
            assert!(!atlas.pack(w, h, &[], &mut packed));
        }
        for alpha in [0, 1, 255] {
            assert!(!atlas.pack(128, 50, &vec![alpha; 128 * 50 * 4], &mut packed));
        }
        assert_eq!(packed, [7]);
    }
}
