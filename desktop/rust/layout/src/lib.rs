//! Synchronous line composition. Only the ephemeral host measurement
//! functions below can be called back while a paragraph is being laid out.
mod actions;
mod asian;
pub use asian::column_pairs;
mod balance;
mod bidi;
mod frame;
mod history;
mod hyphens;
mod lines;
mod metadata;
mod paragraph;
mod recover;
mod row;
mod runs;
mod script;
mod tree;
mod xmp;
use std::cell::RefCell;
#[cfg(target_arch = "wasm32")]
mod host {
    #[link(wasm_import_module = "measure")]
    unsafe extern "C" {
        pub safe fn width(from: usize, to: usize, mode: u32) -> f64;
        pub safe fn row_end(
            row: usize,
            ptr: usize,
            length: usize,
            last: usize,
            count: usize,
            flags: u32,
        ) -> u32;
        pub safe fn join_line(index: usize, ptr: usize, length: usize, previous: u32) -> u32;
        pub safe fn tan(radians: f64) -> f64;
        pub safe fn margin(index: usize) -> f64;
        pub safe fn surface_size(index: u32) -> f64;
        pub safe fn action_count(id: usize) -> u32;
        pub safe fn action_kind(id: usize, step: u32) -> i32;
        pub safe fn candidates(start: usize, end: usize) -> usize;
        pub safe fn cut(index: usize) -> usize;
    }
}
#[cfg(not(target_arch = "wasm32"))]
mod host {
    pub fn width(_a: usize, _b: usize, _mode: u32) -> f64 {
        unreachable!()
    }
    pub extern "C" fn action_count(_i: usize) -> u32 {
        unreachable!()
    }
    pub extern "C" fn action_kind(_i: usize, _step: u32) -> i32 {
        unreachable!()
    }
    pub fn surface_size(_i: u32) -> f64 {
        unreachable!()
    }
    pub fn row_end(
        _row: usize,
        _ptr: usize,
        _length: usize,
        _last: usize,
        _count: usize,
        _flags: u32,
    ) -> u32 {
        unreachable!()
    }
    pub fn join_line(_index: usize, _ptr: usize, _length: usize, _previous: u32) -> u32 {
        unreachable!()
    }
    pub fn tan(radians: f64) -> f64 {
        radians.tan()
    }
    pub fn margin(_i: usize) -> f64 {
        unreachable!()
    }
    pub fn candidates(_start: usize, _end: usize) -> usize {
        unreachable!()
    }
    pub fn cut(_i: usize) -> usize {
        unreachable!()
    }
}
struct Host;
impl paragraph::Metrics for Host {
    fn width(&self, from: usize, to: usize, mode: u32) -> f64 {
        host::width(from, to, mode)
    }
    fn inset(&self, row: usize) -> f64 {
        host::margin(row)
    }
    fn candidates(&self, from: usize, to: usize) -> usize {
        host::candidates(from, to)
    }
    fn cut(&self, index: usize) -> usize {
        host::cut(index)
    }
}
#[derive(Default)]
struct Editor {
    input: Vec<u8>,
    lines: Vec<[u32; 3]>,
    order: Vec<u32>,
    numbers: Vec<f64>,
    levels: Vec<u8>,
}
thread_local! {static CONTENT:RefCell<Editor>=RefCell::default();}
#[unsafe(no_mangle)]
pub extern "C" fn text_classes(n: usize) -> *mut u8 {
    if n > 1_048_576 {
        return std::ptr::null_mut();
    }
    CONTENT.with_borrow_mut(|e| {
        e.input.resize(n, 0);
        e.input.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wrap(
    width: f64,
    indent: f64,
    flags: u32,
    zone: f64,
    pre: usize,
    post: usize,
) -> *const u32 {
    CONTENT.with_borrow_mut(|e| {
        e.lines = paragraph::lines(
            &e.input,
            paragraph::Rules {
                width,
                indent,
                flow: flags & 2 != 0,
                hyphen: flags & 1 != 0,
                zone,
                pre,
                post,
            },
            &Host,
        );
        e.lines.as_ptr().cast()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn line_count() -> usize {
    CONTENT.with_borrow(|e| e.lines.len())
}
#[unsafe(no_mangle)]
pub extern "C" fn line_targets(n: usize) -> *mut f64 {
    if n > 65536 {
        return std::ptr::null_mut();
    }
    CONTENT.with_borrow_mut(|e| {
        e.numbers.resize(n, 0.);
        e.numbers.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn balance_lines(n: usize) -> *const u32 {
    CONTENT.with_borrow_mut(|e| {
        if let Some(result) = balance::balance(n, &e.numbers, |a, b| host::width(a, b, 0)) {
            e.order = result;
            e.order.as_ptr()
        } else {
            std::ptr::null()
        }
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn text_levels(rtl: u32) -> *const u8 {
    CONTENT.with_borrow_mut(|e| {
        e.levels = bidi::levels(&e.input, rtl != 0);
        e.levels.as_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn text_order() -> *const u32 {
    CONTENT.with_borrow_mut(|e| {
        e.order = bidi::order(&e.input);
        e.order.as_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn caret_boxes(rtl: u32, x: f64, extent: f64) -> *const f64 {
    CONTENT.with_borrow_mut(|e| {
        e.numbers = bidi::boxes(&e.input, rtl != 0, x, extent, |a, b, flags| {
            host::width(a, b, flags)
        });
        e.numbers.as_ptr()
    })
}
