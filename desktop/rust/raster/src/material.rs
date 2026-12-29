//! Clip Studio Paint material tiles. Read one compressed block at a time.
//! The JavaScript database reader keeps the setting, vector and placement
//! records. No reference into this module survives the returned picture.
use miniz_oxide::inflate::decompress_slice_iter_to_slice;
use std::cell::RefCell;

const SIDE: usize = 256;
const MAX_INPUT: usize = 96 * 1024 * 1024;
const MAX_OUTPUT: usize = 128 * 1024 * 1024;
const MAX_TILE: usize = 8 * SIDE * SIDE;

struct Layout {
    w: usize,
    h: usize,
    across: usize,
    down: usize,
    bits: bool,
    colors: usize,
    offset: usize,
    row: usize,
    white: bool,
}
impl Layout {
    fn bytes(&self) -> Option<usize> {
        if self.w == 0
            || self.h == 0
            || self.across > 1_000_000
            || self.down > 1_000_000
            || self.across.checked_mul(self.down)? > 1_000_000
            || self.across < self.w.div_ceil(SIDE)
            || self.down < self.h.div_ceil(SIDE)
            || self.offset > MAX_TILE
            || self.row > MAX_TILE
            || (self.colors == 3 && self.bits)
        {
            return None;
        }
        self.w
            .checked_mul(self.h)?
            .checked_mul(1 + self.colors)
            .filter(|n| *n <= MAX_OUTPUT)
    }
    fn place(&self, out: &mut [u8], i: usize, bytes: &[u8]) -> Option<()> {
        let left = i % self.across * SIDE;
        let top = i / self.across * SIDE;
        if left >= self.w || top >= self.h {
            return Some(());
        }
        let width = (self.w - left).min(SIDE);
        let height = (self.h - top).min(SIDE);
        let (alpha, ink) = out.split_at_mut(self.w * self.h);
        for y in 0..height {
            let begin = (top + y) * self.w + left;
            let row = &mut alpha[begin..begin + width];
            if self.bits {
                let bits = y * 32;
                let read = |offset: usize, line: &mut [u8]| -> Option<()> {
                    let data = bytes.get(offset..offset + line.len().div_ceil(8))?;
                    for (x, pixel) in line.iter_mut().enumerate() {
                        *pixel = if data[x / 8] & (128 >> (x % 8)) != 0 {
                            255
                        } else {
                            0
                        };
                    }
                    Some(())
                };
                read(bits, row)?;
                if self.colors == 1 {
                    read(self.offset + bits, &mut ink[begin..begin + width])?;
                }
            } else {
                let src = y * SIDE;
                row.copy_from_slice(bytes.get(src..src + width)?);
                if self.colors == 1 {
                    let start = self.offset + src;
                    ink[begin..begin + width].copy_from_slice(bytes.get(start..start + width)?);
                } else if self.colors == 3 {
                    let start = self.offset + y * self.row;
                    let data = bytes.get(start..start + width * 4)?.as_chunks::<4>().0;
                    let dest = &mut ink[begin * 3..(begin + width) * 3];
                    for (to, [b, g, r, _]) in dest.as_chunks_mut::<3>().0.iter_mut().zip(data) {
                        *to = [*r, *g, *b];
                    }
                }
            }
        }
        Some(())
    }
    fn decode(&self, mut stream: &[u8], out: &mut Vec<u8>) -> Option<bool> {
        let size = self.bytes()?;
        let mut tile = vec![0; MAX_TILE];
        let mut painted = false;
        while stream.len() >= 8 {
            let length = u32::from_be_bytes(stream[..4].try_into().ok()?) as usize;
            if stream[4..8] != 19u32.to_be_bytes() {
                break;
            }
            if length < 104 {
                return None;
            }
            let (block, next) = stream.split_at_checked(length)?;
            stream = next;
            let index = u32::from_be_bytes(block[46..50].try_into().ok()?) as usize;
            if block[62..66] == [0; 4] || index >= self.across * self.down {
                continue;
            }
            let len = u32::from_le_bytes(block[70..74].try_into().ok()?) as usize;
            let payload = block[74..].get(..len)?;
            let n =
                decompress_slice_iter_to_slice(&mut tile, std::iter::once(payload), true, false)
                    .ok()?;
            if !painted {
                out.clear();
                out.resize(size, 0);
                if self.white {
                    out[..self.w * self.h].fill(255);
                }
                painted = true;
            }
            self.place(out, index, &tile[..n])?;
        }
        if !painted && self.white {
            out.clear();
            out.resize(size, 0);
            out[..self.w * self.h].fill(255);
        }
        Some(painted || self.white)
    }
}
#[derive(Default)]
struct Scratch {
    input: Vec<u8>,
    output: Vec<u8>,
}
thread_local! {static BLOCKS:RefCell<Scratch>=RefCell::default();}
#[unsafe(no_mangle)]
pub extern "C" fn material_input(len: usize) -> *mut u8 {
    if len > MAX_INPUT {
        return std::ptr::null_mut();
    }
    BLOCKS.with_borrow_mut(|s| {
        s.input.resize(len, 0);
        s.input.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn material_decode(
    w: usize,
    h: usize,
    across: usize,
    down: usize,
    planes: usize,
    offset: usize,
    row: usize,
    flags: u32,
) -> usize {
    let colors = match planes {
        1 => 1,
        4 => 3,
        _ => 0,
    };
    let format = Layout {
        w,
        h,
        across,
        down,
        colors,
        offset,
        row,
        bits: flags & 1 != 0,
        white: flags & 2 != 0,
    };
    BLOCKS.with_borrow_mut(|s| match format.decode(&s.input, &mut s.output) {
        Some(true) => s.output.as_ptr() as usize,
        Some(false) => 1,
        None => 0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn chunk(index: u32, tile: &[u8]) -> Vec<u8> {
        let data = miniz_oxide::deflate::compress_to_vec_zlib(tile, 3);
        let mut block = vec![0; 104 + data.len()];
        let length = block.len() as u32;
        block[..4].copy_from_slice(&length.to_be_bytes());
        block[4..8].copy_from_slice(&19u32.to_be_bytes());
        block[46..50].copy_from_slice(&index.to_be_bytes());
        block[65] = 1;
        block[70..74].copy_from_slice(&(data.len() as u32).to_le_bytes());
        block[74..74 + data.len()].copy_from_slice(&data);
        block
    }
    #[test]
    fn clipped_color_and_missing_tiles() {
        let l = Layout {
            w: 259,
            h: 257,
            across: 2,
            down: 2,
            bits: false,
            colors: 3,
            offset: 65536,
            row: 1024,
            white: true,
        };
        let mut tile = vec![55; 65536 + 1024];
        tile[65536..65548].copy_from_slice(&[21, 22, 23, 24, 51, 52, 53, 54, 31, 32, 33, 34]);
        let bytes = chunk(3, &tile);
        let mut output = Vec::new();
        assert_eq!(l.decode(&bytes, &mut output), Some(true));
        let n = l.w * l.h;
        assert_eq!(&output[n - 4..n], &[255, 55, 55, 55]);
        assert_eq!(&output[4 * n - 9..], &[23, 22, 21, 53, 52, 51, 33, 32, 31]);
        for i in 8..bytes.len() {
            assert_eq!(l.decode(&bytes[..i], &mut output), None);
        }
    }
    #[test]
    fn packed_rows_and_checksum() {
        let l = Layout {
            w: 9,
            h: 2,
            across: 1,
            down: 1,
            bits: true,
            colors: 1,
            offset: 8192,
            row: 32,
            white: false,
        };
        let mut tile = vec![0; 16384];
        tile[0] = 0b1110_1001;
        tile[1] = 0b1000_0000;
        tile[8192 + 32] = 0b1010_0101;
        let mut bytes = chunk(0, &tile);
        let mut output = Vec::new();
        assert_eq!(l.decode(&bytes, &mut output), Some(true));
        assert_eq!(&output[..9], &[255, 255, 255, 0, 255, 0, 0, 255, 255]);
        assert_eq!(&output[27..], &[255, 0, 255, 0, 0, 255, 0, 255, 0]);
        let end = bytes.len() - 31;
        bytes[end] ^= 1;
        assert_eq!(l.decode(&bytes, &mut output), None);
        assert_eq!(l.decode(&[], &mut output), Some(false));
        assert!(
            Layout {
                w: usize::MAX,
                h: usize::MAX,
                ..l
            }
            .bytes()
            .is_none()
        );
    }
}
