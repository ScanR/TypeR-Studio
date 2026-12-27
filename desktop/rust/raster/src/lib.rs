//! Synchronous raster operations, one WebAssembly instance per live stroke.
//! The stylus, pressure curves and stabilizer stay in the shared editor.
mod blend;
mod blur;
mod brush;
mod bubble;
mod composite;
mod gradient;
mod hit;
mod lettering;
mod levels;
mod material;
mod mesh;
mod outline;
mod perspective;
mod pixels;
mod psd;
mod range;
mod retouch;
mod rings;
mod sample;
mod scale;
mod sfx;
mod stencil;
mod styles;
mod textmask;
mod wand;
mod warp;

use brush::{Box2, Brush, Point};
use sample::{Level, Paper};
use std::cell::RefCell;

#[derive(Default)]
struct State {
    brush: Brush,
    levels: Vec<Level>,
    paper: Option<Paper>,
    paint: Vec<[f32; 4]>,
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
pub extern "C" fn brush_begin(channels: usize, hard: u32, darken: u32, inner: f64) {
    with(|s| {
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
pub extern "C" fn brush_clear() {
    with(|s| s.brush.reset());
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
pub extern "C" fn brush_paper(
    width: usize,
    height: usize,
    scale: f64,
    cos: f64,
    sin: f64,
    density: f64,
    mode: u32,
    per_dab: u32,
) -> *mut f32 {
    with(|s| {
        let Some(n) = area(width, height) else {
            return std::ptr::null_mut();
        };
        let mut light = vec![0.; n];
        let p = light.as_mut_ptr();
        s.paper = Some(Paper {
            width,
            height,
            scale,
            cos,
            sin,
            density,
            mode,
            per_dab: per_dab != 0,
            light,
        });
        p
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn brush_dab(
    tip: usize,
    x: i32,
    y: i32,
    right: i32,
    bottom: i32,
    cx: f64,
    cy: f64,
    w: f64,
    h: f64,
    cos: f64,
    sin: f64,
    flow: f64,
    flip: u32,
    density: f64,
) {
    with(|s| {
        let level = s.levels.get(tip.wrapping_sub(1));
        s.brush.dab(
            level,
            Box2 {
                x,
                y,
                right,
                bottom,
            },
            cx,
            cy,
            w,
            h,
            cos,
            sin,
            flow,
            flip,
            density,
            s.paper.as_ref().filter(|v| v.per_dab),
        );
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn brush_band(
    tip: usize,
    x: i32,
    y: i32,
    right: i32,
    bottom: i32,
    fx: f64,
    fy: f64,
    fnx: f64,
    fny: f64,
    fh: f64,
    fu: f64,
    tx: f64,
    ty: f64,
    tnx: f64,
    tny: f64,
    th: f64,
    tu: f64,
    flow: f64,
    density: f64,
    quarter: u32,
) {
    let from = Point {
        x: fx,
        y: fy,
        nx: fnx,
        ny: fny,
        half: fh,
        u: fu,
    };
    let to = Point {
        x: tx,
        y: ty,
        nx: tnx,
        ny: tny,
        half: th,
        u: tu,
    };
    with(|s| {
        s.brush.band(
            s.levels.get(tip.wrapping_sub(1)),
            Box2 {
                x,
                y,
                right,
                bottom,
            },
            from,
            to,
            flow,
            density,
            quarter,
            s.paper.as_ref().filter(|v| v.per_dab),
        )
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
        )
    })
}
