//! Expose the shared area resampler to the editor one strip at a time.
use crate::pixels;
use std::cell::RefCell;
use typer_channels::thumbnail::Plan;

thread_local! {static ACTIVE:RefCell<Option<Plan>>=const{RefCell::new(None)};}
#[unsafe(no_mangle)]
pub extern "C" fn thumb_start(
    long: u32,
    side: u32,
    w: usize,
    h: usize,
    dx: i32,
    dy: i32,
    tw: usize,
    th: usize,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
) -> *const usize {
    ACTIVE.with_borrow_mut(|current| {
        *current = Plan::region(
            long,
            side,
            [w, h],
            [dx, dy],
            [tw, th],
            [left, top, right, bottom],
        );
        current
            .as_ref()
            .map_or(std::ptr::null(), |p| p.rect().as_ptr())
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn thumb_rows() -> u32 {
    ACTIVE.with_borrow_mut(|current| {
        let Some(plan) = current else {
            return 0;
        };
        if pixels::with(|p| plan.feed(&p.src)) {
            1
        } else {
            *current = None;
            0
        }
    })
}
// Consume an opaque scan before expanding the next packet into RGBA.
// On alpha images, round-tripping through the canvas can change samples,
// so leave those on the standard readback path.
#[unsafe(no_mangle)]
pub extern "C" fn thumb_scan(count: usize, stride: usize, channels: usize) -> bool {
    ACTIVE.with_borrow_mut(|current| {
        let Some(plan) = current else {
            return false;
        };
        if !matches!(channels, 1 | 3) {
            return false;
        }
        pixels::with(|p| {
            let Some(data) = p.src.get(..count) else {
                return false;
            };
            plan.scan(&data.as_flattened()[..count * channels], stride, channels)
        })
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn thumb_pixels() -> *const u8 {
    ACTIVE.with_borrow_mut(|current| {
        let Some(plan) = current.take() else {
            return std::ptr::null();
        };
        pixels::with(|p| {
            if !plan.finish(&mut p.dst) {
                return std::ptr::null();
            }
            p.dst.as_ptr().cast()
        })
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn drawing_a_packed_scan_feeds_identical_thumbnail_areas_without_readback() {
        for (w, h, side) in [
            (240, 350, 28usize),
            (351, 152, 132),
            (33, 29, 44),
            (15, 1490, 20),
            (1343, 752, 56),
        ] {
            let long = w.max(h);
            let out = |n: usize| (n * side + long / 2).checked_div(long).unwrap().max(1);
            let start = || {
                thumb_start(
                    long as u32,
                    side as u32,
                    w,
                    h,
                    0,
                    0,
                    out(w),
                    out(h),
                    0,
                    0,
                    w,
                    h,
                )
            };
            assert!(!start().is_null());
            for n in [1, 3] {
                let img: Vec<_> = (0..w * h)
                    .map(|p| {
                        let red = (p * 197) as u8;
                        if n == 1 {
                            [red, red, red, 255]
                        } else {
                            [red, (p * 37 / 5) as u8, (p * 19 + 3) as u8, 255]
                        }
                    })
                    .collect();
                for band in [1, 37, 500] {
                    assert!(!start().is_null());
                    for stripe in img.chunks(w * band) {
                        pixels::with(|p| {
                            p.src.resize(stripe.len(), [0; 4]);
                            let dst = p.src.as_flattened_mut();
                            for (i, pixel) in stripe.iter().enumerate() {
                                dst[i * n..(i + 1) * n].copy_from_slice(&pixel[..n]);
                            }
                        });
                        assert!(thumb_scan(stripe.len(), w, n));
                    }
                    assert!(!thumb_pixels().is_null());
                    let actual = pixels::with(|p| p.dst.clone());
                    let mut full = Plan::region(
                        long as u32,
                        side as u32,
                        [w, h],
                        [0, 0],
                        [out(w), out(h)],
                        [0, 0, w, h],
                    )
                    .unwrap();
                    let [_, _, width, height, ..] = *full.rect();
                    let source = img
                        .chunks_exact(w)
                        .take(height)
                        .flat_map(|row| &row[..width])
                        .copied()
                        .collect::<Vec<_>>();
                    assert!(full.feed(&source));
                    let mut expected = Vec::new();
                    assert!(full.finish(&mut expected));
                    assert_eq!(actual, expected);
                }
            }
            assert!(!start().is_null());
            assert!(!thumb_scan(w, w, 2));
            assert!(!thumb_scan(w, 0, 1));
            assert!(!thumb_scan(usize::MAX, w, 3));
            assert!(thumb_pixels().is_null());
        }
    }
    #[test]
    fn refuse_incomplete_frames_and_invalid_rectangles() {
        assert!(thumb_start(20, 0, 48, 41, 0, 0, 3, 4, 0, 0, 12, 24).is_null());
        assert!(thumb_start(20, 3, 48, 41, i32::MAX, i32::MIN, 3, 4, 0, 0, 12, 24).is_null());
        assert!(thumb_start(20, 3, 48, 41, 0, 0, 3, 4, 0, 0, 49, 24).is_null());
        assert!(thumb_pixels().is_null());
        assert!(!thumb_start(60000, 1, 60000, 2, 0, 0, 1, 1, 1, 1, 2, 2).is_null());
        pixels::with(|p| p.src = vec![[255; 4]; 60000]);
        assert_eq!(thumb_rows(), 1);
        assert!(thumb_pixels().is_null());
        assert_eq!(thumb_rows(), 0);
        assert!(!thumb_start(60000, 1, 60000, 2, 0, 0, 1, 1, 1, 1, 2, 2).is_null());
        pixels::with(|p| p.src.clear());
        assert_eq!(thumb_rows(), 0);
        assert!(thumb_pixels().is_null());
    }
}
