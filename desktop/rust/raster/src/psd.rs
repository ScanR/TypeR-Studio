//! Interleave raw and PackBits PSD planes in the worker that owns the input
//! bytes. Bounded scratch space avoids a second full-file read and sending
//! an uncompressed page through the host.
mod filter;
mod runs;
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod vector;
use std::cell::RefCell;
const TILE: usize = 64 * 1024;
thread_local! {static BLOCK:RefCell<Vec<u8>>=RefCell::new(vec![0;TILE*8]);}

#[unsafe(no_mangle)]
pub extern "C" fn psd_block() -> *mut u8 {
    BLOCK.with_borrow_mut(|b| b.as_mut_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn psd_rgba(count: usize, gray: u32, alpha: u32) -> *const u8 {
    if count > TILE {
        return std::ptr::null();
    }
    BLOCK.with_borrow_mut(|b| {
        let (input, output) = b.split_at_mut(4 * TILE);
        let r = &input[..count];
        let g = if gray == 0 {
            &input[TILE..TILE + count]
        } else {
            r
        };
        let b = if gray == 0 {
            &input[2 * TILE..2 * TILE + count]
        } else {
            r
        };
        let a = &input[3 * TILE..3 * TILE + count];
        let dest = &mut output[..count * 4];
        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        let processed = vector::write(dest, r, g, b, (alpha != 0).then_some(a));
        #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
        let processed = 0;
        for i in processed..count {
            let value = if alpha != 0 { a[i] } else { 255 };
            dest[4 * i..4 * i + 4].copy_from_slice(&[r[i], g[i], b[i], value]);
        }
        dest.as_ptr()
    })
}
// The same PackBits encoder runs in the file worker for small layers.
// The host uses Rayon for full-page artwork. Return the cropped rectangle
// with the bytes so a second scan of every transparent edge is unnecessary.
#[unsafe(no_mangle)]
pub extern "C" fn psd_channels(w: usize, h: usize, flags: u32) -> usize {
    use typer_channels::{Settings, Target};
    let options = Settings {
        large: flags & 1 != 0,
        gray: flags & 2 != 0,
        trim: flags & 4 != 0,
        target: match flags >> 3 {
            0 => Target::Layer,
            1 => Target::Background,
            2 => Target::Mask,
            3 => Target::Composite,
            _ => return 0,
        },
    };
    crate::pixels::with(|p| {
        let Some(encoded) = typer_channels::encode(w, h, p.src.as_flattened_mut(), options) else {
            return 0;
        };
        let n = encoded.len();
        p.mask = encoded;
        n
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn psd_channel_data() -> *const u8 {
    crate::pixels::with(|p| p.mask.as_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn rgba_bounds(w: usize, h: usize) -> *const usize {
    crate::pixels::with(|p| {
        let Some(bounds) = typer_channels::bounds(p.src.as_flattened(), w, h) else {
            return std::ptr::null();
        };
        p.bounds = bounds;
        p.bounds.as_ptr()
    })
}
// Reuse the codec's output buffer. Coordinates remain offsets into the
// copy of the metadata, never into JS-owned channel data.
thread_local! {
    static POSITIONS:RefCell<Vec<u32>>=const{RefCell::new(Vec::new())};
}
#[unsafe(no_mangle)]
pub extern "C" fn psd_offsets(count: usize) -> *mut u32 {
    if count > 131072 {
        return std::ptr::null_mut();
    }
    POSITIONS.with_borrow_mut(|items| {
        items.resize(count + 4, 0);
        items.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn psd_arrange() -> u32 {
    crate::pixels::with(|p| {
        POSITIONS.with_borrow_mut(|items| {
            if items.len() < 4 {
                return 0;
            }
            let count = items.len() - 4;
            let (list, tail) = items.split_at_mut(count);
            let Some(plan) = typer_channels::template::arrange(&mut p.mask, list) else {
                return 0;
            };
            tail.copy_from_slice(&[
                plan.stop as u32,
                plan.resume as u32,
                plan.padding as u32,
                plan.size as u32,
            ]);
            1
        })
    })
}
