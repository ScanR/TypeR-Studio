//! Paragraph advances in terms of **input** UTF-16 offsets. A shaped
//! cluster boundary without UNSAFE_TO_BREAK can be reused when measuring
//! candidate lines. At all other offsets the caller shapes just the span.
use super::{GLYPHS, shaping};
use rustybuzz::Face;
const NONE: u32 = u32::MAX;

#[derive(Default)]
pub(super) struct Spans {
    steps: Vec<f64>,
    offsets: Vec<u32>,
}
impl Spans {
    pub fn reset(&mut self) {
        self.steps.clear();
        self.offsets.clear();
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
        let shaped = cache.shape(font, text, flags, false);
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
            self.steps
                .push(f64::from(position.x_advance) / em + tracking);
            byte = cluster;
            last = Some(cluster);
        }
        index += text.get(byte..)?.encode_utf16().count();
        self.offsets[index] = self.steps.len() as u32;
        self.offsets.truncate(index + 1);
        cache.recycle(shaped);
        Some(())
    }
    fn advance(&self, from: usize, to: usize) -> Option<f64> {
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
        Some(
            self.steps
                .get(a as usize..b as usize)?
                .iter()
                .fold(0., |sum, step| sum + step),
        )
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn prepare_spans(tracking: f64, flags: u32) -> u32 {
    GLYPHS
        .with_borrow_mut(|s| {
            let font = Face::from_slice(s.programs.primary(), 0)?;
            let text = std::str::from_utf8(&s.data).ok()?;
            s.spans
                .prepare(&mut s.shape, &font, text, tracking, flags)?;
            Some(font.units_per_em() as u32)
        })
        .unwrap_or(0)
}
#[unsafe(no_mangle)]
pub extern "C" fn span_width(from: usize, to: usize) -> f64 {
    GLYPHS
        .with_borrow(|s| s.spans.advance(from, to))
        .unwrap_or(f64::NAN)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn trial_widths_retain_rounding_order_and_skip_unsafe_breaks() {
        let spans = Spans {
            offsets: vec![0, 1, NONE, 3, 4],
            steps: vec![1e15, 0.07, 0.1, 0.2],
        };
        assert_eq!(spans.advance(1, 4), Some(0.07 + 0.1 + 0.2));
        for (from, to) in [(1, 2), (2, 3), (4, 1), (3, 21), (100, 0)] {
            assert_eq!(spans.advance(from, to), None);
        }
    }
}
