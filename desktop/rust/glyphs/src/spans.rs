//! Paragraph advances in terms of **input** UTF-16 offsets. A shaped
//! cluster boundary without UNSAFE_TO_BREAK can be reused when measuring
//! candidate lines. At all other offsets the caller shapes just the span.
use super::{GLYPHS, shaping};
use crate::programs::Face;
const NONE: u32 = u32::MAX;

#[derive(Default)]
pub(super) struct Spans {
    scale: (f64, f64),
    steps: Vec<f64>,
    offsets: Vec<u32>,
    tracked: Vec<u32>,
}
impl Spans {
    pub fn reset(&mut self) {
        self.steps.clear();
        self.offsets.clear();
        self.tracked.clear();
    }
    fn prepare(
        &mut self,
        cache: &mut shaping::Plans,
        font: &Face<'_>,
        text: &str,
        tracking: f64,
        flags: u32,
    ) -> Option<()> {
        self.reset();
        if !(8..=16384).contains(&text.len()) || !(-1.0..=4.0).contains(&tracking) {
            return None;
        }
        let map = text.len() + 1;
        self.offsets.resize(map, NONE);
        let mut last = None;
        let mut byte = 0;
        let mut index = 0;
        let em = f64::from(font.units_per_em());
        let shaped = cache.shape(font, text, flags, 0)?;
        if tracking != 0. {
            self.tracked.push(0);
        }
        for (i, (info, position)) in shaped
            .glyph_infos()
            .iter()
            .zip(shaped.glyph_positions())
            .enumerate()
        {
            let cluster = info.cluster as usize;
            if info.glyph_id == 0 || cluster < byte || cluster >= text.len() {
                self.reset();
                return None;
            }
            index += text.get(byte..cluster)?.encode_utf16().count();
            if last != Some(cluster) {
                self.offsets[index] = i as u32;
            }
            if info.unsafe_to_break() {
                self.offsets[index] = NONE;
            }
            let apply = tracking != 0. && shaping::adds_tracking(text, info.cluster);
            self.steps
                .push(f64::from(position.x_advance) / em + if apply { tracking } else { 0. });
            if tracking != 0. {
                self.tracked.push(self.tracked[i] + u32::from(apply));
            }
            byte = cluster;
            last = Some(cluster);
        }
        index += text.get(byte..)?.encode_utf16().count();
        self.offsets[index] = self.steps.len() as u32;
        self.offsets.truncate(index + 1);
        cache.recycle(shaped);
        Some(())
    }
    fn advance(&self, from: usize, to: usize, px: f64, extra: f64) -> Option<f64> {
        if to < from {
            return None;
        }
        let a = *self.offsets.get(from)?;
        let b = *self.offsets.get(to)?;
        if a == NONE || b == NONE {
            return None;
        }
        // Preserve the same accumulation order even with fractional
        // tracking, including the last ulp at a line-width threshold.
        let whole = self
            .steps
            .get(a as usize..b as usize)?
            .iter()
            .fold(0., |sum, step| sum + step);
        let adjustment = if extra == 0. {
            0.
        } else {
            f64::from(*self.tracked.get(b as usize)? - *self.tracked.get(a as usize)?) * extra
        };
        Some(whole * px + adjustment)
    }
}
// Blink uses a single-precision size truncated to hundredths of a
// pixel. On Linux, FreeType rounds to 26.6 before applying its 16.16
// scale. Sizes above 256 px are drawn from a 64 px base.
#[unsafe(no_mangle)]
pub extern "C" fn type_pixels(size: f64, linux_em: u32) -> f64 {
    strike_pixels(size, linux_em, false)
}

// The vertical basis of a skewed glyph has length sqrt(1 + 0.25²).
pub(super) fn large_strike(px: f64, skew: bool) -> bool {
    px > 256. || (skew && px * px * 1.0625 > 256. * 256.)
}

#[unsafe(no_mangle)]
pub extern "C" fn strike_pixels(size: f64, linux_em: u32, skew: bool) -> f64 {
    let sx = (size as f32) * 100.;
    let px = f64::from((f64::from(sx.floor()) / 100.) as f32);
    if linux_em == 0 {
        return px;
    }
    let em = f64::from(linux_em);
    let large = large_strike(px, skew);
    let hint = if large { 64. } else { px };
    let quantized = ((hint * 64.).floor() * 65536. / em).round() * em / 4194304.;
    if large {
        quantized * (px / 64.)
    } else {
        quantized
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_spans(tracking: f64, flags: u32, size: f64, linux: bool) -> u32 {
    if !(0.0..=1048576.).contains(&size) {
        return 0;
    }
    GLYPHS
        .with_borrow_mut(|s| {
            let font = s.programs.primary().face()?;
            let text = std::str::from_utf8(&s.data).ok()?;
            let em = u32::from(font.units_per_em());
            let px = type_pixels(size, if linux { em } else { 0 });
            if !px.is_finite() || px < 0. || px > 2. * size + 1. {
                return None;
            }
            s.spans
                .prepare(&mut s.shape, &font, text, tracking, flags)?;
            s.spans.scale = (px, (size - px) * tracking);
            Some(em)
        })
        .unwrap_or(0)
}
// Each span belongs to one run at one scale. Crossing the JS/Wasm
// boundary only with offsets also avoids re-boxing two floating-point
// values for every candidate while WebKit optimises a hot callback.
#[unsafe(no_mangle)]
pub extern "C" fn span_width(from: usize, to: usize) -> f64 {
    GLYPHS
        .with_borrow(|s| {
            let (px, extra) = s.spans.scale;
            s.spans.advance(from, to, px, extra)
        })
        .unwrap_or(f64::NAN)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rounding_is_bounded_even_across_fixed_point_transitions() {
        assert!(!large_strike(248.35, true));
        assert!(large_strike(248.36, true));
        assert!(!large_strike(256., false));
        assert!(large_strike(256.01, false));
        assert_eq!(type_pixels(32.317, 0), f64::from(32.31f32));
        assert_eq!(type_pixels(16., 2048), 16.);
        assert_eq!(type_pixels(16., 1000), 67_109_000.0 / 4_194_304.0);
        for em in [16, 1000, 1024, 2048, 8192, 16384] {
            for size in [
                0., 1., 15.997, 16., 19.235, 31.599, 255.999, 256., 256.625, 512., 5000., 500000.,
            ] {
                let got = type_pixels(size, em);
                assert!(
                    (got - size).abs() < 0.03 + size * 0.00006,
                    "{size} {em} {got}"
                );
            }
        }
    }
    #[test]
    fn trial_widths_retain_rounding_order_and_skip_unsafe_breaks() {
        let spans = Spans {
            offsets: vec![0, 1, NONE, 3, 4],
            scale: (1., 0.),
            steps: vec![1e15, 0.07, 0.1, 0.2],
            tracked: vec![0, 1, 1, 2, 3],
        };
        assert_eq!(spans.advance(1, 4, 1., 0.), Some(0.07 + 0.1 + 0.2));
        assert_eq!(
            spans.advance(1, 4, 10., 0.125),
            Some((0.07 + 0.1 + 0.2) * 10. + 0.25)
        );
        for (from, to) in [(1, 2), (2, 3), (4, 1), (3, 21), (100, 0)] {
            assert_eq!(spans.advance(from, to, 1., 0.), None);
        }
    }
}
