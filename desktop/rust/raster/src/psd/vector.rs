//! Interleave four channel streams with a byte transpose, sixteen pixels
//! per iteration. Valid for grayscale aliases and an implicit opaque alpha.
use core::arch::wasm32::{i8x16_shuffle, v128};
use std::mem::transmute;

#[inline]
fn load(input: &[u8; 16]) -> v128 {
    // All byte patterns are valid and no alignment assumption is made.
    unsafe { transmute::<[u8; 16], v128>(*input) }
}
#[inline]
fn zip(x: v128, y: v128) -> (v128, v128) {
    (
        i8x16_shuffle::<0, 16, 1, 17, 2, 18, 3, 19, 4, 20, 5, 21, 6, 22, 7, 23>(x, y),
        i8x16_shuffle::<8, 24, 9, 25, 10, 26, 11, 27, 12, 28, 13, 29, 14, 30, 15, 31>(x, y),
    )
}

#[inline]
pub(super) fn write(dst: &mut [u8], r: &[u8], g: &[u8], b: &[u8], alpha: Option<&[u8]>) -> usize {
    let count = dst.len() / 64;
    let (a, _) = alpha.unwrap_or(r).as_chunks::<16>();
    let opaque = load(&[255; 16]);
    for ((((out, r), g), b), a) in dst
        .as_chunks_mut::<64>()
        .0
        .iter_mut()
        .zip(r.as_chunks::<16>().0)
        .zip(g.as_chunks::<16>().0)
        .zip(b.as_chunks::<16>().0)
        .zip(a)
    {
        let (rb0, rb1) = zip(load(r), load(b));
        let (ga0, ga1) = zip(load(g), if alpha.is_some() { load(a) } else { opaque });
        let (first, second) = zip(rb0, ga0);
        let (third, fourth) = zip(rb1, ga1);
        // Each register is exactly four adjacent RGBA pixels.
        *out = unsafe { transmute::<[v128; 4], [u8; 64]>([first, second, third, fourth]) };
    }
    count * 16
}
