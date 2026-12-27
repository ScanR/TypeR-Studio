//! CPU kernels shared by the segmentation and local inpainting workers.
//! A worker owns an instance. The input and result views are valid only
//! until the next allocation. Public dimensions are checked before use.
use std::cell::RefCell;
mod input;
mod merge;
mod project;
mod screen;
mod upscale;

#[derive(Clone, Copy, Debug, Default)]
struct Tile {
    w: usize,
    h: usize,
    iw: usize,
    ih: usize,
    sx: f64,
    sy: f64,
    px: f64,
    py: f64,
}
impl Tile {
    fn checked([w, h, iw, ih, sx, sy, px, py]: [f64; 8]) -> Option<Self> {
        if ![w, h, iw, ih]
            .iter()
            .all(|v| v.fract() == 0. && *v >= 1. && *v <= 60000.)
            || w * h > 64. * 1024. * 1024.
            || iw * ih > 4. * 1024. * 1024.
            || ![sx, sy]
                .iter()
                .all(|v| v.is_finite() && *v > 0. && *v <= 2048.)
            || !px.is_finite()
            || !py.is_finite()
        {
            return None;
        }
        Some(Self {
            w: w as usize,
            h: h as usize,
            iw: iw as usize,
            ih: ih as usize,
            sx,
            sy,
            px,
            py,
        })
    }
}
#[derive(Clone, Copy, Debug, Default)]
struct Region {
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
    class: usize,
    score: f64,
    clipped: bool,
    offset: usize,
}
#[derive(Default)]
struct Frame {
    separate: bool,
    bytes: Vec<u8>,
    samples: Vec<project::Sample>,
    regions: Vec<Region>,
}
#[derive(Default)]
struct Model {
    pixels: Vec<[u8; 4]>,
    weights: Vec<f32>,
    tile: [f64; 8],
    frame: Frame,
    indices: Vec<u32>,
    meta: Vec<f64>,
}
thread_local! {static MODEL:RefCell<Model>=RefCell::default();}
fn with<R>(f: impl FnOnce(&mut Model) -> R) -> R {
    MODEL.with_borrow_mut(f)
}

#[unsafe(no_mangle)]
pub extern "C" fn model_pixels(n: usize) -> *mut u8 {
    if n == 0 || n > 4 * 1024 * 1024 {
        return std::ptr::null_mut();
    }
    with(|s| {
        s.pixels.resize(n, [0; 4]);
        s.pixels.as_mut_ptr().cast()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn model_values(n: usize) -> *mut f32 {
    if n > 16 * 1024 * 1024 {
        return std::ptr::null_mut();
    }
    with(|s| {
        s.weights.resize(n, 0.);
        s.weights.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn model_bytes(n: usize) -> *mut u8 {
    if n > 64 * 1024 * 1024 {
        return std::ptr::null_mut();
    }
    with(|s| {
        s.frame.bytes.resize(n, 0);
        s.frame.bytes.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn model_meta(n: usize) -> *mut f64 {
    if n > 8192 * 10 {
        return std::ptr::null_mut();
    }
    with(|s| {
        s.meta.resize(n, 0.);
        s.meta.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn model_rgb(masked: u32) -> i32 {
    with(|s| {
        let n = s.pixels.len();
        if s.weights.len() != n * (3 + usize::from(masked != 0))
            || (masked != 0 && s.frame.bytes.len() != n)
        {
            return -1;
        }
        i32::from(input::planar(&s.pixels, &s.frame.bytes, &mut s.weights))
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn model_restore(grey: u32) -> u32 {
    with(|s| {
        if s.weights.len() != s.pixels.len() * 3 || s.frame.bytes.len() != s.pixels.len() {
            return 0;
        }
        input::restore(&mut s.pixels, &s.frame.bytes, &s.weights, grey != 0);
        1
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn model_tile() -> *mut f64 {
    with(|s| s.tile.as_mut_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn model_segment(
    n: usize,
    classes: usize,
    channels: usize,
    pw: usize,
    ph: usize,
    threshold: f64,
) -> i32 {
    with(|s| {
        let Some(tile) = Tile::checked(s.tile) else {
            return -1;
        };
        let Some(head) = project::Detections::from(&s.weights, n, classes, channels, pw, ph) else {
            return -1;
        };
        s.frame.regions.clear();
        s.frame.separate = classes > 1;
        if s.frame.separate {
            s.frame.bytes.clear();
        }
        s.frame
            .local(head, threshold, tile)
            .map_or(-1, |n| n as i32)
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn model_online() -> i32 {
    with(|s| {
        let Some(tile) = Tile::checked(s.tile) else {
            return -1;
        };
        let rows = s.meta.as_chunks::<10>();
        if !rows.1.is_empty() || rows.0.len() > 300 {
            return -1;
        }
        s.frame.separate = true;
        s.frame.regions.clear();
        s.frame.bytes.clear();
        let mut at = 0;
        for &[left, top, right, bottom, kind, score, x, y, w, h] in rows.0 {
            if ![left, top, right, bottom, kind, score, x, y, w, h]
                .iter()
                .all(|v| v.is_finite())
                || ![x, y, w, h]
                    .iter()
                    .all(|v| v.fract() == 0. && *v >= 0. && *v <= 2048.)
            {
                return -1;
            }
            let hit = project::Candidate {
                left,
                top,
                right,
                bottom,
                class: kind as usize,
                score,
                ..Default::default()
            };
            let grid = project::Grid {
                x: x as usize,
                y: y as usize,
                w: w as usize,
                h: h as usize,
            };
            let end = at + grid.w * grid.h;
            let Some(cells) = s.weights.get(at..end) else {
                return -1;
            };
            if s.frame.emit(hit, grid, tile, cells).is_none() {
                return -1;
            }
            at = end;
        }
        if at != s.weights.len() {
            return -1;
        }
        rows.0.len() as i32
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn model_regions() -> usize {
    with(|s| {
        s.meta.clear();
        for r in &s.frame.regions {
            s.meta.extend_from_slice(&[
                r.left as f64,
                r.top as f64,
                r.right as f64,
                r.bottom as f64,
                r.class as f64,
                r.score,
                f64::from(r.clipped),
                r.offset as f64,
            ]);
        }
        s.frame.regions.len()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn model_data() -> *const u8 {
    with(|s| s.frame.bytes.as_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn model_result() -> *const f64 {
    with(|s| s.meta.as_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn model_deduplicate() -> i32 {
    with(|s| {
        let Some(kept) = merge::kept(&s.meta, &s.frame.bytes) else {
            return -1;
        };
        s.indices = kept;
        s.indices.len() as i32
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn model_indices() -> *const u32 {
    with(|s| s.indices.as_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn model_contrast(w: usize, h: usize, pad: u32) -> u32 {
    with(|s| {
        if w < 1 || h < 1 || w > 2048 || h > 2048 || w * h != s.pixels.len() {
            return 0;
        }
        screen::contrast(&mut s.pixels, w, h, pad as u8);
        1
    })
}
