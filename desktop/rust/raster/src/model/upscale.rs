//! UpscaleR tiles. Inputs and outputs are backed by the worker's own
//! Wasm instance. The host model never sees the editor's graphics buffers.
use crate::pixels::{Pixel, byte};
use std::cell::RefCell;
use std::sync::LazyLock;
const CAP: usize = 16 * 1024 * 1024;

#[derive(Clone, Copy, Debug, Default)]
struct Grid {
    width: usize,
    height: usize,
    w: usize,
    h: usize,
    dx: usize,
    dy: usize,
    border: usize,
}
impl Grid {
    fn new(
        width: usize,
        height: usize,
        limit: usize,
        fixed_w: usize,
        fixed_h: usize,
        border: usize,
    ) -> Option<Self> {
        if !(1..=32767).contains(&width)
            || !(1..=32767).contains(&height)
            || !(1..=2048).contains(&limit)
            || border > 32
        {
            return None;
        }
        let side = |n: usize, fixed: usize| {
            let inner = n.div_ceil(n.div_ceil(limit)).next_multiple_of(16);
            let block = if fixed == 0 {
                inner + 2 * border
            } else {
                fixed
            };
            (block > 2 * border && (8..=2048).contains(&block)).then(|| (block, block - 2 * border))
        };
        let (w, dx) = side(width, fixed_w)?;
        let (h, dy) = side(height, fixed_h)?;
        Some(Self {
            width,
            height,
            w,
            h,
            dx,
            dy,
            border,
        })
    }
    fn count(&self) -> usize {
        self.width.div_ceil(self.dx) * self.height.div_ceil(self.dy)
    }
    fn rows(&self) -> usize {
        self.height.min(self.h)
    }
    fn offset(&self, x: usize, y: usize) -> Option<usize> {
        if x >= self.width
            || y >= self.height
            || !x.is_multiple_of(self.dx)
            || !y.is_multiple_of(self.dy)
        {
            return None;
        }
        Some(
            y.saturating_sub(self.border)
                .min(self.height.saturating_sub(self.h)),
        )
    }
    fn samples(&self, scale: usize, channels: usize) -> Option<usize> {
        if !matches!(channels, 1 | 3 | 4) || !(1..=8).contains(&scale) {
            return None;
        }
        let n = self.w * self.h * channels * scale * scale;
        (n > 0 && n <= CAP * 2).then_some(n)
    }
}
#[derive(Default)]
struct Workspace {
    grid: Grid,
    summary: [u32; 6],
    columns: Vec<usize>,
    strip: Vec<Pixel>,
    single: Vec<f32>,
    half: Vec<u16>,
    output: Vec<Pixel>,
}
thread_local! {static ACTIVE:RefCell<Workspace>=RefCell::default();}
fn with<R>(f: impl FnOnce(&mut Workspace) -> R) -> R {
    ACTIVE.with_borrow_mut(f)
}

// Reflect at the same discrete positions as the input used for training.
// The negative side omits position zero and the far side repeats its edge.
#[inline]
fn mirror(i: usize, border: usize, size: usize) -> usize {
    let t = i.abs_diff(border) % (2 * size);
    t.min(2 * size - t - 1)
}

trait Input: Copy {
    fn color(x: u8) -> Self;
    fn mono(x: f64) -> Self;
}
impl Input for f32 {
    #[inline]
    fn color(x: u8) -> Self {
        (f64::from(x) / 255.) as f32
    }
    #[inline]
    fn mono(x: f64) -> Self {
        x as f32
    }
}
// Float16Array rounds straight from binary64. A detour via binary32
// would round a number very close to a midpoint twice.
fn half_unit(x: f64) -> u16 {
    if x == 0. {
        return 0;
    }
    let exp = (x.to_bits() >> 52) as i32 - 1023;
    if exp < -14 {
        return (x * 16_777_216.).round_ties_even() as u16;
    }
    let units = f64::from_bits(((1033 - exp) as u64) << 52);
    (((exp + 14) as u16) << 10) + (x * units).round_ties_even() as u16
}
// RGB inputs only have 256 possible values. Dividing by 255 gives
// no ties at a power-of-two boundary, so all entries are exact integers
// rounded once when compiling the module.
static HALF: [u16; 256] = {
    let mut table = [0u16; 256];
    let mut i = 1usize;
    while i < 255 {
        let e = i.ilog2();
        table[i] = (((e + 6) << 10) + ((((i as u32) << (18 - e)) + 127) / 255)) as u16;
        i += 1;
    }
    table[255] = 0x3c00;
    table
};
impl Input for u16 {
    #[inline]
    fn color(x: u8) -> Self {
        HALF[x as usize]
    }
    #[inline]
    fn mono(x: f64) -> Self {
        half_unit(x)
    }
}

#[inline]
fn half_value(bits: u16) -> f32 {
    let exp = (bits >> 10) & 31;
    let mantissa = bits & 1023;
    let sign = u32::from(bits & 0x8000) << 16;
    match exp {
        0 => f32::from_bits(sign | ((f32::from(mantissa) / 16_777_216.).to_bits())),
        31 => f32::from_bits(sign | 0x7f80_0000 | (u32::from(mantissa) << 13)),
        _ => f32::from_bits(sign | ((u32::from(exp) + 112) << 23) | (u32::from(mantissa) << 13)),
    }
}
// 65536 entries include both signs, subnormals, infinities and NaNs.
static HALF_BYTES: LazyLock<Vec<u8>> = LazyLock::new(|| {
    (0..=u16::MAX)
        .map(|x| byte(255. * f64::from(half_value(x))))
        .collect()
});
static HALF_VALUES: LazyLock<Vec<f32>> = LazyLock::new(|| (0..=u16::MAX).map(half_value).collect());
trait Output: Copy {
    fn component(self) -> u8;
    fn number(self) -> f64;
}
impl Output for u16 {
    #[inline]
    fn component(self) -> u8 {
        HALF_BYTES[self as usize]
    }
    #[inline]
    fn number(self) -> f64 {
        f64::from(HALF_VALUES[self as usize])
    }
}
impl Output for f32 {
    #[inline]
    fn component(self) -> u8 {
        byte(f64::from(self) * 255.)
    }
    #[inline]
    fn number(self) -> f64 {
        f64::from(self)
    }
}

struct Area<'a> {
    grid: Grid,
    x: usize,
    y: usize,
    top: usize,
    strip: &'a [Pixel],
    channels: usize,
    mixed: bool,
}
impl Area<'_> {
    fn input<T: Input>(&self, columns: &mut Vec<usize>, dest: &mut [T]) -> Option<()> {
        let Self {
            grid: g,
            x,
            y,
            top,
            strip,
            channels: c,
            mixed,
        } = *self;
        let plane = g.w * g.h;
        columns.resize(g.w, 0);
        for (i, col) in columns.iter_mut().enumerate() {
            *col = mirror(x + i, g.border, g.width);
        }
        let lane = if mixed { 1 } else { plane };
        for j in 0..g.h {
            let source_y = mirror(y + j, g.border, g.height).checked_sub(top)?;
            let begin = source_y * g.width;
            let source = strip.get(begin..begin + g.width)?;
            for (i, &col) in columns.iter().enumerate() {
                let [r, green, b, a] = source[col];
                let p = j * g.w + i;
                if c == 1 {
                    dest[p] = T::mono(
                        (0.299 * f64::from(r) + 0.587 * f64::from(green) + 0.114 * f64::from(b))
                            / 255.,
                    );
                } else {
                    let start = if mixed { p * c } else { p };
                    dest[start] = T::color(r);
                    dest[start + lane] = T::color(green);
                    dest[start + 2 * lane] = T::color(b);
                    if c == 4 {
                        dest[start + 3 * lane] = T::color(a);
                    }
                }
            }
        }
        Some(())
    }
    // The bundled models output three planar FP16 channels at twice
    // the input resolution. Two neighbours share the same source alpha.
    fn draw_pair(&self, result: &[u16], out: &mut Vec<Pixel>, mono: bool) -> Option<()> {
        let g = self.grid;
        let w = g.dx.min(g.width - self.x) * 2;
        let h = g.dy.min(g.height - self.y) * 2;
        if result.len() != g.samples(2, 3)? || w * h > CAP {
            return None;
        }
        out.resize(w * h, [0; 4]);
        let plane = g.w * g.h * 4;
        let bytes: &[u8; 65536] = HALF_BYTES.as_slice().try_into().ok()?;
        let values: &[f32; 65536] = HALF_VALUES.as_slice().try_into().ok()?;
        let (r, gb) = result.split_at(plane);
        let (green, b) = gb.split_at(plane);
        for (j, row) in out.chunks_exact_mut(w).enumerate() {
            let at = ((j + 2 * g.border) * g.w + g.border) * 2;
            let source = (self.y - self.top + j / 2) * g.width + self.x;
            let red = &r[at..at + w];
            let gr = &green[at..at + w];
            let blue = &b[at..at + w];
            let alpha = &self.strip[source..source + w / 2];
            if mono {
                for i in 0..w {
                    let avg = (f64::from(values[red[i] as usize])
                        + f64::from(values[gr[i] as usize])
                        + f64::from(values[blue[i] as usize]))
                        / 3.;
                    let v = byte(255. * avg);
                    row[i] = [v, v, v, alpha[i >> 1][3]];
                }
            } else {
                for i in 0..w {
                    row[i] = [
                        bytes[red[i] as usize],
                        bytes[gr[i] as usize],
                        bytes[blue[i] as usize],
                        alpha[i >> 1][3],
                    ];
                }
            }
        }
        Some(())
    }
    fn draw<T: Output>(
        &self,
        result: &[T],
        out: &mut Vec<Pixel>,
        scale: usize,
        mono: bool,
    ) -> Option<()> {
        let Self {
            grid: g,
            x,
            y,
            top,
            strip,
            channels: c,
            mixed,
        } = *self;
        let w = g.dx.min(g.width - x) * scale;
        let h = g.dy.min(g.height - y) * scale;
        let lane = if mixed { 1 } else { g.w * g.h * scale * scale };
        let step = if mixed { c } else { 1 };
        if result.len() != g.samples(scale, c)? || w * h > CAP {
            return None;
        }
        out.resize(w * h, [0; 4]);
        for (j, row) in out.chunks_exact_mut(w).enumerate() {
            let image_row = (j + scale * g.border) * g.w * scale + g.border * scale;
            let sy = ((y - top) + j / scale) * g.width + x;
            let mut sx = 0;
            let mut left = scale;
            for (i, px) in row.iter_mut().enumerate() {
                let at = (image_row + i) * step;
                let red = result[at];
                let rgb = if c == 1 {
                    [red.component(); 3]
                } else {
                    let green = result[at + lane];
                    let blue = result[at + 2 * lane];
                    if mono {
                        [byte(255. * ((red.number() + green.number() + blue.number()) / 3.)); 3]
                    } else {
                        [red.component(), green.component(), blue.component()]
                    }
                };
                let a = if c == 4 {
                    result[at + 3 * lane].component()
                } else {
                    strip[sy + sx][3]
                };
                *px = [rgb[0], rgb[1], rgb[2], a];
                left -= 1;
                if left == 0 {
                    sx += 1;
                    left = scale;
                }
            }
        }
        Some(())
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn upscale_grid(
    width: usize,
    height: usize,
    limit: usize,
    fixed_w: usize,
    fixed_h: usize,
    border: usize,
) -> *const u32 {
    let Some(g) = Grid::new(width, height, limit, fixed_w, fixed_h, border) else {
        return std::ptr::null();
    };
    with(|s| {
        s.grid = g;
        s.summary = [g.dx, g.dy, g.w, g.h, g.border, g.count()].map(|v| v as u32);
        s.summary.as_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn upscale_strip(size: usize) -> *mut u8 {
    with(|s| {
        if size == 0 || size > CAP || size != s.grid.width * s.grid.rows() {
            return std::ptr::null_mut();
        }
        s.strip.resize(size, [0; 4]);
        s.strip.as_mut_ptr().cast()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn upscale_classify() -> usize {
    crate::pixels::with(|p| {
        if p.src.len() != 128 * 128 {
            return 0;
        }
        if p.src
            .iter()
            .filter(|&&[r, g, b, a]| a > 0 && r.max(g).max(b) - r.min(g).min(b) > 12)
            .take(33)
            .count()
            > 32
        {
            return 1;
        }
        2
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn upscale_input(
    x: usize,
    y: usize,
    channels: usize,
    mixed: u32,
    single: u32,
) -> *const u8 {
    with(|s| {
        let grid = s.grid;
        let (Some(top), Some(n)) = (grid.offset(x, y), grid.samples(1, channels)) else {
            return std::ptr::null();
        };
        if s.strip.len() != grid.width * grid.rows() {
            return std::ptr::null();
        }
        let job = Area {
            grid,
            x,
            y,
            top,
            strip: &s.strip,
            channels,
            mixed: mixed != 0,
        };
        if single != 0 {
            s.single.resize(n, 0.);
            if job.input(&mut s.columns, &mut s.single).is_some() {
                return s.single.as_ptr().cast();
            }
        } else {
            s.half.resize(n, 0);
            if job.input(&mut s.columns, &mut s.half).is_some() {
                return s.half.as_ptr().cast();
            }
        }
        std::ptr::null()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn upscale_result(channels: usize, scale: usize, single: u32) -> *mut u8 {
    with(|s| {
        let Some(n) = s.grid.samples(scale, channels) else {
            return std::ptr::null_mut();
        };
        if single != 0 {
            s.single.resize(n, 0.);
            s.single.as_mut_ptr().cast()
        } else {
            s.half.resize(n, 0);
            s.half.as_mut_ptr().cast()
        }
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn upscale_draw(
    x: usize,
    y: usize,
    scale: usize,
    channels: usize,
    mixed: u32,
    single: u32,
    mono: u32,
) -> *const u8 {
    with(|s| {
        let grid = s.grid;
        let Some(top) = grid.offset(x, y) else {
            return std::ptr::null();
        };
        if s.strip.len() != grid.width * grid.rows() {
            return std::ptr::null();
        }
        let area = Area {
            grid,
            x,
            y,
            top,
            strip: &s.strip,
            channels,
            mixed: mixed != 0,
        };
        let result = if single != 0 {
            area.draw(&s.single, &mut s.output, scale, mono != 0)
        } else if scale == 2 && channels == 3 && mixed == 0 {
            area.draw_pair(&s.half, &mut s.output, mono != 0)
        } else {
            area.draw(&s.half, &mut s.output, scale, mono != 0)
        };
        if result.is_some() {
            s.output.as_ptr().cast()
        } else {
            std::ptr::null()
        }
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fp16_table_matches_rgb_and_half_interval_ties() {
        for value in 0..=u8::MAX {
            let sample = f64::from(value) / 255.;
            assert_eq!(u16::color(value), half_unit(sample));
            assert_eq!(u16::color(value).component(), value);
        }
        for word in 0..0x3c00 {
            let current = f64::from(half_value(word));
            let next = f64::from(half_value(word + 1));
            assert_eq!(half_unit(current), word);
            assert_eq!(half_unit((current + next) * 0.5), word + (word & 1));
        }
        for raw in [0x8000u16, 0x8001, 0xfc00, 0x7c01, 0xfe44] {
            assert_eq!(raw.component(), 0);
        }
        assert_eq!(0x7c00u16.component(), 255);
    }
    #[test]
    fn asymmetric_reflection_and_end_tiles() {
        let samples: Vec<_> = (0..12).map(|p| mirror(p, 4, 3)).collect();
        assert_eq!(samples, [1, 2, 2, 1, 0, 1, 2, 2, 1, 0, 0, 1]);
        for w in [1, 2, 8, 47, 255, 719, 800, 1025, 32767] {
            let g = Grid::new(w, 25, 400, 0, 0, 24).unwrap();
            assert!(g.dx <= 400 && g.dx.is_multiple_of(16));
            assert_eq!(g.count(), w.div_ceil(g.dx));
            assert_eq!(g.offset(w, 0), None);
            for x in (0..w).step_by(g.dx) {
                assert_eq!(g.offset(x, 0), Some(0));
            }
        }
        // Tiles of waifu2x models: 48n + 16 px, with a wider border.
        let g = Grid::new(700, 530, 384, 448, 352, 32).unwrap();
        assert_eq!([g.dx, g.dy, g.count()], [384, 288, 4]);
        assert!(Grid::new(700, 530, 384, 448, 352, 33).is_none());
        assert!(Grid::new(1, 1, 0, 0, 0, 1).is_none());
        assert!(Grid::new(1024, 500, 144, 48, 20, 24).is_none());
        assert!(Grid::new(usize::MAX, 1, 208, 0, 0, 0).is_none());
    }
    #[test]
    fn oversized_tensor_or_changed_shape_is_not_read() {
        assert_eq!(upscale_strip(0), std::ptr::null_mut());
        assert!(upscale_input(0, 0, 3, 0, 0).is_null());
        assert!(!upscale_grid(1792, 1800, 144, 2048, 2048, 24).is_null());
        assert!(upscale_result(4, 8, 0).is_null());
        assert!(upscale_result(0, 0, 1).is_null());
        assert!(upscale_draw(0, 0, 2, 3, 0, 0, 0).is_null());
        assert!(!upscale_grid(9, 8, 40, 0, 0, 2).is_null());
        assert!(!upscale_strip(9 * 8).is_null());
        assert!(upscale_input(1, 0, 3, 0, 0).is_null());
        assert!(upscale_input(0, 0, 2, 0, 0).is_null());
        assert!(!upscale_result(1, 3, 0).is_null());
        assert!(upscale_draw(0, 0, 2, 3, 0, 0, 0).is_null());
    }
}
