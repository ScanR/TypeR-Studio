//! Temporary surfaces shared by synchronous layer operations. The caller
//! gets an offset into owned memory and may not supply arbitrary pointers.
use std::cell::RefCell;
pub type Pixel = [u8; 4];

pub struct Planes {
    pub src: Vec<Pixel>,
    pub dst: Vec<Pixel>,
    pub maps: [[u8; 256]; 3],
    pub limits: [[f64; 6]; 8],
    pub ramp: Vec<[f32; 4]>,
    pub grid: Vec<[f64; 2]>,
    pub mask: Vec<u8>,
    pub dist: Vec<u16>,
    pub bounds: [usize; 4],
}
thread_local! {
    static PLANES:RefCell<Planes>=const{RefCell::new(Planes{
        src:Vec::new(),dst:Vec::new(),maps:[[0;256];3],limits:[[0.;6];8],
        ramp:Vec::new(),grid:Vec::new(),mask:Vec::new(),dist:Vec::new(),bounds:[0;4]
    })};
}
pub fn with<T>(f: impl FnOnce(&mut Planes) -> T) -> T {
    PLANES.with_borrow_mut(f)
}
// ECMAScript ToUint8Clamp rounds ties to the even integer. A saturating
// integer cast covers negative, out-of-range and non-finite results.
pub fn byte(value: f64) -> u8 {
    value.round_ties_even() as u8
}

#[unsafe(no_mangle)]
pub extern "C" fn plane(slot: u32, n: usize) -> *mut u8 {
    if n > 32 * 1024 * 1024 {
        return std::ptr::null_mut();
    }
    with(|s| match slot {
        0 => {
            s.src.resize(n, [0; 4]);
            s.src.as_mut_ptr().cast()
        }
        1 => {
            s.dst.resize(n, [0; 4]);
            s.dst.as_mut_ptr().cast()
        }
        2 => s.maps.as_mut_ptr().cast(),
        3 => s.limits.as_mut_ptr().cast(),
        4 => {
            s.ramp.resize(1025, [0.; 4]);
            s.ramp.as_mut_ptr().cast()
        }
        5 => {
            s.mask.resize(n, 0);
            s.mask.as_mut_ptr()
        }
        6 => {
            s.dist.resize(n, 0);
            s.dist.as_mut_ptr().cast()
        }
        7 => s.bounds.as_mut_ptr().cast(),
        _ => std::ptr::null_mut(),
    })
}
