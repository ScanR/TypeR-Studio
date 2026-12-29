//! Pack a decoded material and its thumbnail in one pass through the
//! bridge. The worker keeps the same PNG metadata and zlib encoder.
use std::cell::RefCell;
const MAX_SIZE: usize = 64 * 1024 * 1024;
const THUMB: usize = 96;

#[derive(Default)]
struct Workspace {
    data: Vec<u8>,
    raw: Vec<u8>,
    thumbnail: Vec<u8>,
    output: [u32; 8],
}
thread_local! {static ACTIVE:RefCell<Workspace>=RefCell::default();}

#[unsafe(no_mangle)]
pub extern "C" fn clip_image_input(length: usize) -> *mut u8 {
    if length == 0 || length > MAX_SIZE {
        return std::ptr::null_mut();
    }
    ACTIVE.with_borrow_mut(|s| {
        s.data.resize(length, 0);
        s.data.as_mut_ptr()
    })
}
struct Image<'a> {
    width: usize,
    height: usize,
    stride: usize,
    alpha: &'a [u8],
    color: &'a [u8],
    planes: usize,
}
impl Image<'_> {
    fn color(&self, i: usize) -> [u8; 3] {
        match self.planes {
            3 => [
                self.color[3 * i],
                self.color[3 * i + 1],
                self.color[3 * i + 2],
            ],
            1 => [self.color[i]; 3],
            _ => [0; 3],
        }
    }
    fn pack(&self, bits: bool, dst: &mut Vec<u8>) {
        let size = if bits {
            self.width.div_ceil(4)
        } else if self.planes == 3 {
            4 * self.width
        } else {
            2 * self.width
        };
        dst.clear();
        let length = (size + 1) * self.height;
        dst.reserve_exact(length);
        dst.resize(length, 0);
        for (y, row) in dst.chunks_exact_mut(size + 1).enumerate() {
            let first = y * self.stride;
            let alpha = &self.alpha[first..first + self.width];
            if bits {
                for (i, &a) in alpha.iter().enumerate() {
                    if a != 0 {
                        let code = if self.planes == 1 && self.color[first + i] != 0 {
                            2
                        } else {
                            1
                        };
                        row[1 + i / 4] |= code << (6 - 2 * (i % 4));
                    }
                }
            } else if self.planes == 3 {
                for ((&a, rgb), pixel) in alpha
                    .iter()
                    .zip(self.color[3 * first..].as_chunks::<3>().0)
                    .zip(row[1..].as_chunks_mut::<4>().0)
                {
                    *pixel = [rgb[0], rgb[1], rgb[2], a];
                }
            } else {
                for (i, pixel) in row[1..].as_chunks_mut::<2>().0.iter_mut().enumerate() {
                    *pixel = [
                        if self.planes == 1 {
                            self.color[first + i]
                        } else {
                            0
                        },
                        alpha[i],
                    ];
                }
            }
        }
    }
    fn thumb(&self, tile: bool, dst: &mut Vec<u8>) -> [usize; 2] {
        let side = self.width.min(self.height).min(THUMB * 4);
        let (w, h) = if tile {
            (side, side)
        } else {
            (self.width, self.height)
        };
        let scale = (THUMB as f64 / w.max(h) as f64).min(1.);
        let width = (scale * w as f64).round().max(1.) as usize;
        let height = (scale * h as f64).round().max(1.) as usize;
        dst.clear();
        dst.resize(width * height * 4, 0);
        for y in 0..height {
            let top = y * h / height;
            let bottom = (y + 1) * h / height;
            for x in 0..width {
                let left = x * w / width;
                let right = (x + 1) * w / width;
                let mut sum = [0u32; 3];
                let mut a = 0u32;
                let mut n = 0u32;
                for sy in (top..bottom).step_by(((bottom - top) / 6).max(1)) {
                    for sx in (left..right).step_by(((right - left) / 6).max(1)) {
                        let i = sy * self.stride + sx;
                        let opacity = u32::from(self.alpha[i]);
                        a += opacity;
                        n += 1;
                        for (k, v) in self.color(i).into_iter().enumerate() {
                            sum[k] += u32::from(v) * opacity;
                        }
                    }
                }
                if let Some(weight) = std::num::NonZeroU32::new(a) {
                    let at = (y * width + x) * 4;
                    dst[at..at + 4].copy_from_slice(&[
                        (sum[0] / weight) as u8,
                        (sum[1] / weight) as u8,
                        (sum[2] / weight) as u8,
                        (a / n) as u8,
                    ]);
                }
            }
        }
        [width, height]
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn clip_image_output(
    width: usize,
    height: usize,
    planes: usize,
    flags: u32,
) -> *const u32 {
    if width == 0
        || height == 0
        || width > 60000
        || height > 60000
        || !matches!(planes, 0 | 1 | 3)
        || width * height > super::MAX_PIXELS
    {
        return std::ptr::null();
    }
    ACTIVE.with_borrow_mut(|s| {
        let n = width * height;
        if s.data.len() != n * (1 + planes) {
            return std::ptr::null();
        }
        let (alpha, color) = s.data.split_at(n);
        let image = Image {
            width,
            height,
            stride: width,
            alpha,
            color,
            planes,
        };
        encode(image, flags, &mut s.raw, &mut s.thumbnail, &mut s.output)
    })
}
fn encode(
    image: Image<'_>,
    flags: u32,
    raw: &mut Vec<u8>,
    thumbnail: &mut Vec<u8>,
    output: &mut [u32; 8],
) -> *const u32 {
    image.pack(flags & 1 != 0, raw);
    let [w, h] = image.thumb(flags & 2 != 0, thumbnail);
    *output = [
        raw.as_ptr() as usize as u32,
        raw.len() as u32,
        w as u32,
        h as u32,
        thumbnail.as_ptr() as usize as u32,
        thumbnail.len() as u32,
        image.width as u32,
        image.height as u32,
    ];
    output.as_ptr()
}

/// A vector material is cropped to its ink before it enters the library.
/// Keep the original stride and pass both planes straight to the encoders.
fn cropped<'a>(width: usize, alpha: &'a [u8], gray: &'a [u8]) -> Option<Image<'a>> {
    if width == 0 || !alpha.len().is_multiple_of(width) || alpha.len() != gray.len() {
        return None;
    }
    let mut left = width;
    let mut right = 0;
    let mut top = alpha.len() / width;
    let mut bottom = 0;
    for (y, row) in alpha.chunks_exact(width).enumerate() {
        let Some(first) = row.iter().position(|&a| a != 0) else {
            continue;
        };
        top = top.min(y);
        bottom = y + 1;
        left = left.min(first);
        right = right.max(row.iter().rposition(|&a| a != 0)? + 1);
    }
    if top >= bottom {
        return None;
    }
    let start = top * width + left;
    Some(Image {
        width: right - left,
        height: bottom - top,
        stride: width,
        alpha: &alpha[start..],
        color: &gray[start..],
        planes: 1,
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn clip_vectors_material() -> *const u32 {
    super::READER.with_borrow(|v| {
        let [w, h, bits, ..] = v.metadata;
        if (w as usize).checked_mul(h as usize) != Some(v.alpha.len()) {
            return std::ptr::null();
        }
        let Some(image) = cropped(w as usize, &v.alpha, &v.gray) else {
            return std::ptr::null();
        };
        ACTIVE.with_borrow_mut(|s| encode(image, bits, &mut s.raw, &mut s.thumbnail, &mut s.output))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_cropped_stride_preserves_hidden_color_edges_and_thumbnail() {
        assert!(cropped(4, &[0; 8], &[255; 8]).is_none());
        let mut a = [0; 40];
        a[11] = 255;
        a[29] = 128;
        let g = std::array::from_fn::<_, 40, _>(|i| (i * 3) as u8);
        let art = cropped(8, &a, &g).unwrap();
        assert_eq!([art.width, art.height, art.stride], [3, 3, 8]);
        let tight = Image {
            width: 3,
            height: 3,
            stride: 3,
            planes: 1,
            alpha: &[255, 0, 0, 0, 0, 0, 0, 0, 128],
            color: &[33, 36, 39, 57, 60, 63, 81, 84, 87],
        };
        let (mut reference, mut rows) = (Vec::new(), Vec::new());
        for bits in [false, true] {
            art.pack(bits, &mut rows);
            tight.pack(bits, &mut reference);
            assert_eq!(rows, reference);
        }
        assert_eq!(
            art.thumb(false, &mut rows),
            tight.thumb(false, &mut reference)
        );
        assert_eq!(rows, reference);
    }
}
