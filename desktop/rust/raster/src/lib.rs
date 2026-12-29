//! Synchronous raster operations, one WebAssembly instance per live stroke.
//! Input dynamics and the stabilizer are shared across live ink and previews.
mod blend;
mod blur;
mod brush;
mod bubble;
mod catalog;
mod clip;
mod composite;
mod feather;
mod gradient;
mod hit;
mod inkrows;
mod lettering;
mod levels;
mod material;
mod mesh;
mod model;
mod outline;
mod pen;
mod perspective;
mod pixels;
mod psd;
mod range;
mod retouch;
mod rings;
mod round;
mod sample;
mod scale;
mod sfx;
mod stencil;
mod styles;
mod stylus;
mod textmask;
mod thumbnail;
mod tone;
mod transfer;
mod wand;
mod warp;

use brush::{Box2, Brush};
use sample::{Level, Paper};
use std::cell::RefCell;

#[derive(Default)]
struct State {
    brush: Brush,
    levels: Vec<Level>,
    paper: Option<Paper>,
    paint: Vec<[f32; 4]>,
    preview: Vec<u8>,
    encoded: Vec<u8>,
    surface: blend::Surface,
}
thread_local! {static ACTIVE:RefCell<State>=RefCell::default();}
fn with<T>(f: impl FnOnce(&mut State) -> T) -> T {
    ACTIVE.with_borrow_mut(f)
}
fn area(w: usize, h: usize) -> Option<usize> {
    w.checked_mul(h)
        .filter(|n| (1..=64 * 1024 * 1024).contains(n))
}

// Pointers are offsets into this instance's exported memory. Each buffer is
// valid until the next call that resizes it. No Rust function dereferences
// an address supplied by JavaScript.
#[unsafe(no_mangle)]
pub extern "C" fn brush_preview(w: usize, h: usize) -> *const u8 {
    with(|s| {
        if w == 0 || h == 0 || w > 512 || h > 512 || w * h != s.paint.len() {
            return std::ptr::null();
        }
        s.preview.clear();
        s.preview.reserve((w * 4 + 1) * h);
        for row in s.paint.chunks_exact(w) {
            s.preview.push(0);
            for &[r, g, b, a] in row {
                s.preview.extend_from_slice(&[
                    r as u8,
                    g as u8,
                    b as u8,
                    (a as f64 * 255. + 0.5) as u8,
                ]);
            }
        }
        s.encoded = miniz_oxide::deflate::compress_to_vec_zlib(&s.preview, 3);
        s.encoded.as_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn brush_preview_size() -> usize {
    with(|s| s.encoded.len())
}
#[unsafe(no_mangle)]
pub extern "C" fn brush_begin(channels: usize, hard: u32, darken: u32, inner: f64) {
    with(|s| {
        // A library worker reuses one instance for successive previews.
        // Never let tips, texture or ink pass to the next sub tool.
        s.brush.reset();
        s.brush.tone = None;
        s.levels.clear();
        s.paper = None;
        s.brush.channels = if matches!(channels, 1 | 3) {
            channels
        } else {
            0
        };
        s.brush.hard = hard != 0;
        s.brush.darken = darken != 0;
        s.brush.inner = inner;
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn brush_tip(w: usize, h: usize, c: usize) -> *mut u8 {
    with(|s| {
        let Some(mut level) = Level::new(w, h, c) else {
            return std::ptr::null_mut();
        };
        let p = level.data.as_mut_ptr();
        s.levels.push(level);
        p
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn brush_paint(
    x: i32,
    y: i32,
    w: usize,
    h: usize,
    r: f64,
    g: f64,
    b: f64,
    r2: f64,
    g2: f64,
    b2: f64,
    opacity: f64,
    rim: usize,
    dark: f64,
    power: f64,
) -> *mut [f32; 4] {
    with(|s| {
        let Some(n) = area(w, h) else {
            return std::ptr::null_mut();
        };
        let Some(right) = x.checked_add(w as i32) else {
            return std::ptr::null_mut();
        };
        let Some(bottom) = y.checked_add(h as i32) else {
            return std::ptr::null_mut();
        };
        if rim > 4096
            || x.checked_sub(rim as i32).is_none()
            || y.checked_sub(rim as i32).is_none()
            || right.checked_add(rim as i32).is_none()
            || bottom.checked_add(rim as i32).is_none()
        {
            return std::ptr::null_mut();
        }
        s.paint.clear();
        s.paint.resize(n, [0.; 4]);
        s.brush.read(
            Box2 {
                x,
                y,
                right,
                bottom,
            },
            [r, g, b],
            [r2, g2, b2],
            opacity,
            rim,
            dark,
            power,
            &mut s.paint,
            s.paper.as_ref().filter(|v| !v.per_dab),
        );
        s.paint.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn brush_tile(w: usize, h: usize) -> *mut u8 {
    with(|s| {
        let Some(n) = area(w, h) else {
            return std::ptr::null_mut();
        };
        s.surface.under.resize(n, [0; 4]);
        s.surface.under.as_mut_ptr().cast()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn brush_solid(
    x: i32,
    y: i32,
    w: usize,
    h: usize,
    r: f64,
    g: f64,
    b: f64,
    opacity: f64,
) -> *const u8 {
    with(|s| {
        if area(w, h) != Some(s.surface.under.len())
            || s.brush.channels != 0
            || s.brush.tone.is_some()
            || s.paper.is_some()
            || !opacity.is_finite()
        {
            return std::ptr::null();
        }
        let (Some(right), Some(bottom)) = (x.checked_add(w as i32), y.checked_add(h as i32)) else {
            return std::ptr::null();
        };
        s.brush.solid_over(
            Box2 {
                x,
                y,
                right,
                bottom,
            },
            [r, g, b],
            opacity,
            &mut s.surface.under,
        );
        s.surface.under.as_ptr().cast()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn brush_mask(w: usize, h: usize) -> *mut u8 {
    with(|s| {
        let Some(n) = area(w, h) else {
            return std::ptr::null_mut();
        };
        s.surface.selection.resize(n, 0);
        s.surface.selection.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn brush_blend(
    mode: u32,
    lock: u32,
    masked: u32,
    gray: f64,
    opacity: f64,
    selected: u32,
) -> *const u8 {
    with(|s| {
        s.surface.apply(
            &s.paint,
            mode,
            lock != 0,
            masked != 0,
            gray,
            opacity,
            selected != 0,
            s.brush.tone.as_ref().map(|t| t.background),
        )
    })
}
