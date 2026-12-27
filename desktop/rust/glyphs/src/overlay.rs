//! Recolour a solid overlay without reshaping any of the text. A stored
//! pixel contains the exact premultiplied contribution of both edges.
//! Rounding happens only once, even after hundreds of slider changes.
use super::GLYPHS;
use std::mem::{size_of, size_of_val};
const MAX: usize = 256 * 1024;
#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct Pixel {
    at: u32,
    face: u8,
    alpha: u8,
    rgb: [u16; 3],
}
impl Pixel {
    #[inline]
    pub fn from(
        at: usize,
        alpha: u8,
        face: u8,
        inside: ([u8; 4], u8),
        outside: ([u8; 4], u8),
    ) -> Self {
        let mut rgb = [0; 3];
        for (i, c) in rgb.iter_mut().enumerate() {
            *c = u16::from(inside.0[i]) * u16::from(inside.1)
                + u16::from(outside.0[i]) * u16::from(outside.1);
        }
        Self {
            at: at as u32,
            face,
            alpha,
            rgb,
        }
    }
    #[inline]
    pub fn paint(self, colour: [u8; 4]) -> [u8; 4] {
        let mut result = colour;
        result[3] = self.alpha;
        if self.alpha != self.face {
            let d = u32::from(self.alpha);
            for (dst, base) in result[..3].iter_mut().zip(self.rgb) {
                *dst =
                    ((u32::from(base) + u32::from(self.face) * u32::from(*dst) + d / 2) / d) as u8;
            }
        }
        result
    }
}
#[derive(Default)]
pub(super) struct Colours {
    data: Vec<Pixel>,
    enabled: bool,
}
impl Colours {
    pub fn begin(&mut self, enabled: bool) {
        self.data.clear();
        self.enabled = enabled;
    }
    #[inline]
    pub fn keep(&mut self, entry: Pixel) {
        if !self.enabled || entry.alpha == 0 {
            return;
        }
        if self.data.len() == MAX {
            self.begin(false);
        } else {
            self.data.push(entry);
        }
    }
    fn paint(&self, out: &mut [u8], colour: [u8; 4]) -> Option<()> {
        out.fill(0);
        let pixels = out.as_chunks_mut::<4>().0;
        for &p in &self.data {
            if p.alpha == 0 || p.face > p.alpha {
                return None;
            }
            *pixels.get_mut(p.at as usize)? = p.paint(colour);
        }
        Some(())
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn overlay_size() -> usize {
    GLYPHS.with_borrow(|s| size_of_val(s.colours.data.as_slice()))
}
#[unsafe(no_mangle)]
pub extern "C" fn overlay_pixels() -> *const Pixel {
    GLYPHS.with_borrow(|s| s.colours.data.as_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn overlay_input(bytes: usize) -> *mut Pixel {
    let n = bytes / size_of::<Pixel>();
    if n == 0 || n > MAX || n * size_of::<Pixel>() != bytes {
        return std::ptr::null_mut();
    }
    GLYPHS.with_borrow_mut(|s| {
        s.colours.data.resize(n, Pixel::default());
        s.colours.data.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn overlay_paint(area: usize, rgb: u32) -> *const u8 {
    if !(1..=2 * 1024 * 1024).contains(&area) {
        return std::ptr::null();
    }
    GLYPHS.with_borrow_mut(|s| {
        s.pixels.resize(area * 4, 0);
        let output = &mut s.pixels;
        if s.colours.paint(output, rgb.to_le_bytes()).is_none() {
            return std::ptr::null();
        }
        output.as_ptr()
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_colour_arithmetic_and_sparse_bounds() {
        assert_eq!(size_of::<Pixel>(), 12);
        let mut c = Colours::default();
        c.begin(true);
        c.keep(Pixel::from(
            2,
            225,
            100,
            ([255, 0, 0, 0], 25),
            ([0, 255, 0, 0], 100),
        ));
        let mut image = [77; 16];
        c.paint(&mut image, [0, 0, 255, 0]).unwrap();
        assert_eq!(&image[8..12], &[28, 113, 113, 225]);
        assert_eq!(&image[..8], &[0; 8]);
        assert!(c.paint(&mut image[..8], [0; 4]).is_none());
        c.data[0].alpha = 0;
        assert!(c.paint(&mut image, [0; 4]).is_none());
        assert!(overlay_input(13).is_null());
        assert!(overlay_input((MAX + 1) * 12).is_null());
    }
}
