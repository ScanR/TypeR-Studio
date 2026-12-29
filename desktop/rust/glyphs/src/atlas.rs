//! Store just the ink of large captions. Give each band its own surface:
//! drawing many crops of one RGBA canvas may upload that whole canvas
//! for every crop on WebKitGTK, even with software rendering.
use crate::GLYPHS;

#[derive(Default)]
pub(super) struct Atlas {
    // Layer-local x, y, width and height in source order. The bands are
    // disjoint and their pixels are packed consecutively without padding.
    strips: Vec<[u32; 4]>,
    view: [u32; 3],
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
        // Keep accents and small gaps together. Only read the alpha
        // channel, once the final coverage has been applied.
        let mut left = w;
        let mut right = 0;
        let mut top = 0;
        let mut bottom = 0;
        let mut push = |x: usize, y: usize, r: usize, b: usize| {
            self.strips
                .push([x as u32, y as u32, (r - x) as u32, (b - y) as u32]);
            self.strips.len() <= 64
        };
        for (y, row) in src.chunks_exact(w * 4).enumerate() {
            let pixels = row.as_chunks::<4>().0;
            let Some(first) = pixels.iter().position(|p| p[3] != 0) else {
                continue;
            };
            if right > left && y >= bottom + 5 {
                if !push(left, top, right, bottom) {
                    return false;
                }
                left = w;
                right = 0;
            }
            if left == w {
                top = y;
            }
            left = left.min(first);
            if let Some(i) = pixels[right..].iter().rposition(|p| p[3] != 0) {
                right += i + 1;
            }
            bottom = y + 1;
        }
        if right > left && !push(left, top, right, bottom) {
            return false;
        }
        let area = self.strips.iter().map(|b| b[2] * b[3]).sum::<u32>() as usize;
        if area == 0 || area * 5 > w * h * 4 {
            return false;
        }
        dst.clear();
        dst.reserve(area * 4);
        for b in &self.strips {
            let [x, y, width, height] = b.map(|n| n as usize);
            for j in y..y + height {
                let start = (j * w + x) * 4;
                dst.extend_from_slice(&src[start..start + width * 4]);
            }
        }
        self.view = [
            self.strips.as_ptr() as u32,
            self.strips.len() as u32,
            dst.as_ptr() as u32,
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
                let row = y / 64;
                if y % 64 >= 48 || row % 5 == 1 {
                    continue;
                }
                let span = match row % 4 {
                    0 => w * 3 / 4,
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
            assert_eq!(atlas.view[1] as usize, atlas.strips.len());
            assert!(atlas.strips.len() <= 64);
            let mut source = packed.as_slice();
            let mut previous = 0;
            assert!(packed.len() * 5 <= original.len() * 4);
            let mut result = vec![0u8; original.len()];
            for strip in &atlas.strips {
                let [left, top, n, lines] = strip.map(|v| v as usize);
                assert!(top >= previous && lines > 0);
                previous = top + lines;
                assert!(left + n <= w && top + lines <= h);
                for j in 0..lines {
                    let a = ((top + j) * w + left) * 4;
                    let (next, rest) = source.split_at(n * 4);
                    result[a..a + n * 4].copy_from_slice(next);
                    source = rest;
                }
            }
            assert!(source.is_empty());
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
        let mut many = vec![0; 320 * 400 * 4];
        for i in 0..65 {
            many[i * 6 * 320 * 4 + 3] = 1;
        }
        assert!(!atlas.pack(320, 400, &many, &mut packed));
        assert_eq!(packed, [7]);
    }
}
