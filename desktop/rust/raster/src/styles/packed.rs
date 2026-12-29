//! Read, associate and restore four RGBA8 pixels without assuming a
//! particular byte alignment. Shared by resampling and layer blending.
use super::{Pixel, blend::straight};
use core::arch::wasm32::*;
#[inline]
pub(crate) fn packed(pixels: &[Pixel; 4]) -> v128 {
    let [a, b, c, d] = pixels.map(u32::from_le_bytes);
    u32x4(a, b, c, d)
}
#[inline]
pub(crate) fn unpack(bytes: v128) -> [Pixel; 4] {
    [
        u32x4_extract_lane::<0>(bytes),
        u32x4_extract_lane::<1>(bytes),
        u32x4_extract_lane::<2>(bytes),
        u32x4_extract_lane::<3>(bytes),
    ]
    .map(u32::to_le_bytes)
}
// Dividing a premultiplied component by its alpha uses the same
// floating-point conversions for every pixel of a given colour. Build
// the 64 KiB table once per raster workspace. Do not approximate
// half-tone thresholds with integer division.
type Table = [u8; 65536];
static UNPREMULTIPLY: std::sync::LazyLock<Box<Table>> = std::sync::LazyLock::new(|| {
    let mut table = vec![0; 65536];
    for alpha in 1..=255_u8 {
        let at = usize::from(alpha) << 8;
        for value in 0..=alpha {
            table[at + usize::from(value)] = straight([value, 0, 0, alpha])[0];
        }
    }
    table.try_into().unwrap()
});
#[inline]
pub(crate) fn restore(p: Pixel, table: &Table) -> Pixel {
    if p[3] == 255 {
        p
    } else {
        restore_rgba(p, table)
    }
}
// Two bytes select an entry in the complete 256 by 256 table. This
// path also covers an opaque pixel in a group with mixed coverage.
#[inline]
pub(crate) fn restore_rgba([r, g, b, a]: Pixel, table: &Table) -> Pixel {
    let offset = usize::from(a) << 8;
    let read = |x: u8| table[offset | usize::from(x)];
    [read(r), read(g), read(b), a]
}
#[inline]
fn normalize(products: v128) -> v128 {
    let plus = i16x8_add(products, i16x8_splat(128));
    u16x8_shr(i16x8_add(plus, u16x8_shr(plus, 8)), 8)
}
#[inline]
pub(crate) fn associated(bytes: v128) -> v128 {
    let alpha =
        i8x16_shuffle::<3, 3, 3, 3, 7, 7, 7, 7, 11, 11, 11, 11, 15, 15, 15, 15>(bytes, bytes);
    let colours = v128_or(bytes, u32x4_splat(0xff00_0000));
    u8x16_narrow_i16x8(
        normalize(u16x8_extmul_low_u8x16(colours, alpha)),
        normalize(u16x8_extmul_high_u8x16(colours, alpha)),
    )
}
pub(crate) fn bytes() -> &'static Table {
    &UNPREMULTIPLY
}
