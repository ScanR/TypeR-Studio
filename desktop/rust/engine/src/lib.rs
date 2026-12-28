//! CPU kernels for TypeR Studio. Pixels are unpremultiplied RGBA8 and the
//! original alpha is preserved unless the operation changes the selection.
#![forbid(unsafe_code)]
pub mod align;
mod blur;
mod deform;
pub mod detail;
mod geometry;
pub mod histogram;
pub mod inpaint;
mod median;
pub use typer_channels as packbits;
pub mod patch;
pub mod psd;
pub mod selection;
mod subject;
pub mod tones;

pub use deform::Transform;
use rayon::prelude::*;

#[derive(Clone, Copy)]
pub struct Image<'a> {
    width: usize,
    height: usize,
    pixels: &'a [u8],
    mask: Option<&'a [u8]>,
}

pub enum Filter<'a> {
    Median {
        radius: usize,
        threshold: u8,
    },
    Unsharp {
        radius: f64,
        threshold: f64,
        strength: f64,
    },
    Noise {
        strength: f64,
        mono: bool,
        seed: u64,
    },
    Channel {
        component: Option<usize>,
        inverse: bool,
    },
    Subject {
        tolerance: f64,
    },
    Deform(Transform<'a>),
}

// Canvas writes use ToUint8Clamp, including round-to-nearest-even at a tie.
#[inline]
fn byte(n: f64) -> u8 {
    n.round_ties_even() as u8
}

// Fully transparent pixels contribute nothing to either neighbourhood.
// Their hidden RGB is preserved even if the visible artwork is grayscale.
fn grayscale(pixels: &[u8]) -> bool {
    pixels
        .as_chunks::<4>()
        .0
        .iter()
        .all(|&[r, g, b, a]| a == 0 || (r == g && g == b))
}

impl<'a> Image<'a> {
    pub fn new(
        width: usize,
        height: usize,
        pixels: &'a [u8],
        mask: Option<&'a [u8]>,
    ) -> Result<Self, &'static str> {
        let len = width
            .checked_mul(height)
            .and_then(|n| n.checked_mul(4))
            .ok_or("Dimensions overflow")?;
        if len == 0
            || len > 512 * 1024 * 1024
            || pixels.len() != len
            || mask.is_some_and(|m| m.len() != len)
        {
            return Err("Invalid RGBA dimensions");
        }
        Ok(Self {
            width,
            height,
            pixels,
            mask,
        })
    }
    pub fn apply(self, filter: Filter<'_>) -> Result<Vec<u8>, &'static str> {
        use Filter::*;
        let mut out = self.pixels.to_vec();
        match filter {
            Median { radius, threshold } if (1..=32).contains(&radius) => {
                median::filter(self, &mut out, radius, threshold)
            }
            Subject { tolerance } if (0.0..=255.).contains(&tolerance) => {
                subject::remove_background(self, &mut out, tolerance);
                return Ok(out);
            }
            Deform(map) => {
                deform::render(self, &mut out, map)?;
                return Ok(out);
            }
            local => {
                let channel = matches!(local, Channel { .. });
                local.edit(self.width, self.height, &mut out)?;
                if channel {
                    return Ok(out);
                }
            }
        }
        if let Some(mask) = self.mask {
            out.par_chunks_mut(16384)
                .zip(self.pixels.par_chunks(16384))
                .zip(mask.par_chunks(16384))
                .for_each(|((dst, src), mask)| {
                    for ((px, old), m) in dst
                        .as_chunks_mut::<4>()
                        .0
                        .iter_mut()
                        .zip(src.as_chunks::<4>().0)
                        .zip(mask.as_chunks::<4>().0)
                    {
                        if m[3] == 255 {
                            continue;
                        }
                        let a = m[3] as f64 / 255.;
                        for k in 0..3 {
                            px[k] = byte(old[k] as f64 + (px[k] as f64 - old[k] as f64) * a);
                        }
                    }
                });
        }
        Ok(out)
    }
}

impl Filter<'_> {
    /// Reuse an incoming page when the operation can complete without
    /// consulting a second copy of the original pixels.
    pub fn apply_owned(
        self,
        width: usize,
        height: usize,
        mut pixels: Vec<u8>,
    ) -> Result<Vec<u8>, &'static str> {
        let image = Image::new(width, height, &pixels, None)?;
        match self {
            Self::Channel { .. } | Self::Noise { .. } | Self::Unsharp { .. } => {
                self.edit(width, height, &mut pixels)?;
                Ok(pixels)
            }
            _ => image.apply(self),
        }
    }

    fn edit(self, width: usize, height: usize, out: &mut [u8]) -> Result<(), &'static str> {
        use Filter::*;
        match self {
            Unsharp {
                radius,
                threshold,
                strength,
            } if (0.0..=100.0).contains(&radius)
                && strength.is_finite()
                && threshold.is_finite() =>
            {
                blur::unsharp(width, height, out, radius, threshold, strength);
            }
            Noise {
                strength,
                mono,
                seed,
            } if (0.0..=100.).contains(&strength) => {
                out.par_chunks_mut(16384).enumerate().for_each(|(i, part)| {
                    let mut state = seed
                        .wrapping_add((i as u64 + 1).wrapping_mul(0x9E3779B97F4A7C15))
                        .max(1);
                    let mut noise = || {
                        state ^= state << 13;
                        state ^= state >> 7;
                        state ^= state << 17;
                        ((state >> 11) as f64 * (2. / 9007199254740992.) - 1.) * strength * 2.55
                    };
                    for px in part.as_chunks_mut::<4>().0.iter_mut().filter(|p| p[3] != 0) {
                        let add = noise();
                        px[0] = byte(px[0] as f64 + add);
                        px[1] = byte(px[1] as f64 + if mono { add } else { noise() });
                        px[2] = byte(px[2] as f64 + if mono { add } else { noise() });
                    }
                });
            }
            Channel { component, inverse } if component.is_none_or(|c| c <= 3) => {
                out.par_chunks_mut(16384).for_each(|chunk| {
                    for p in chunk.as_chunks_mut::<4>().0 {
                        let light = match component {
                            Some(c) => p[c] as f64,
                            _ => 0.299 * p[0] as f64 + 0.587 * p[1] as f64 + 0.114 * p[2] as f64,
                        };
                        let value = if component == Some(3) {
                            light
                        } else {
                            light * p[3] as f64 / 255.
                        };
                        p[3] = byte(if inverse { 255. - value } else { value });
                    }
                });
            }
            _ => return Err("Invalid filter options"),
        }
        Ok(())
    }
}
