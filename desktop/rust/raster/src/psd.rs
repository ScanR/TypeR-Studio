//! Interleave uncompressed PSD planes in the worker that owns the input
//! bytes. Bounded scratch space avoids a second full-file read and sending
//! an uncompressed page through the host.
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
        if alpha != 0 {
            for (i, p) in dest.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                p.copy_from_slice(&[r[i], g[i], b[i], a[i]]);
            }
        } else {
            for (i, p) in dest.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                p.copy_from_slice(&[r[i], g[i], b[i], 255]);
            }
        }
        dest.as_ptr()
    })
}
