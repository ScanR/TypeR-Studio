//! Selection and redraw of speech balloons. All component ids are assigned
//! in raster order and a tied vote goes to the first ray that hit the region.
mod analyze;
mod clean;
mod contrast;
mod distance;
mod leak;
pub(crate) mod pyramid;
mod redraw;
mod regions;
mod room;
use crate::pixels;
use std::cell::RefCell;

#[derive(Default)]
struct Workspace {
    distance: distance::Transform,
    labels: Vec<u32>,
    sizes: Vec<u32>,
    stack: Vec<usize>,
    rays: [[f64; 2]; 16],
    picked: [usize; 5],
    redraw: redraw::Redraw,
    compact: Vec<u8>,
    body: Vec<u8>,
    depth: Vec<f32>,
    last_box: Option<[usize; 4]>,
    paper: Vec<[f32; 3]>,
}
thread_local! {static WORK:RefCell<Workspace>=RefCell::default();}
fn with<T>(f: impl FnOnce(&mut Workspace) -> T) -> T {
    WORK.with_borrow_mut(f)
}

#[unsafe(no_mangle)]
pub extern "C" fn bubble_rays() -> *mut f64 {
    with(|s| s.rays.as_mut_ptr().cast())
}
#[unsafe(no_mangle)]
pub extern "C" fn bubble_region(
    w: usize,
    h: usize,
    x: usize,
    y: usize,
    tolerance: u32,
) -> *const usize {
    pixels::with(|p| {
        with(|s| {
            if crate::area(w, h) != Some(p.src.len())
                || p.src.len() != p.mask.len()
                || x >= w
                || y >= h
                || tolerance > 255
            {
                return std::ptr::null();
            }
            p.mask.fill(0);
            s.pick(&p.src, &mut p.mask, w, x, y, tolerance as u8);
            s.picked.as_ptr()
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn bubble_distances(w: usize, h: usize, invert: u32) -> *const f32 {
    pixels::with(|p| {
        with(|s| {
            if crate::area(w, h) != Some(p.mask.len()) || w.max(h) > 500000 {
                return std::ptr::null();
            }
            s.distance
                .run(w, h, |i| (p.mask[i] != 0) ^ (invert != 0))
                .as_ptr()
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn bubble_morph(w: usize, h: usize, amount: f64, shrink: u32) -> u32 {
    pixels::with(|p| {
        with(|s| {
            if crate::area(w, h) != Some(p.mask.len()) || w.max(h) > 500000 || !amount.is_finite() {
                return 0;
            }
            let shrink = shrink != 0;
            let d = s.distance.run(w, h, |i| (p.mask[i] != 0) ^ shrink);
            for (m, &dist) in p.mask.iter_mut().zip(d) {
                *m = if shrink {
                    u8::from(*m != 0 && f64::from(dist) > amount)
                } else {
                    u8::from(f64::from(dist) <= amount)
                };
            }
            1
        })
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn bubble_holes(w: usize, h: usize) -> u32 {
    pixels::with(|p| {
        with(|s| {
            if crate::area(w, h) != Some(p.mask.len()) {
                return 0;
            }
            s.fill_holes(&mut p.mask, w);
            1
        })
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn bubble_pieces(w: usize, h: usize) -> *const u32 {
    pixels::with(|p| {
        with(|s| {
            if crate::area(w, h) != Some(p.mask.len()) {
                return std::ptr::null();
            }
            s.components(&p.mask, w);
            s.labels.as_ptr()
        })
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn bubble_sizes() -> *const u32 {
    with(|s| s.sizes.as_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn bubble_count() -> usize {
    with(|s| s.sizes.len())
}
