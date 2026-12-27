//! Photoshop's sharp anti-aliasing darkens thin stems. Sample the same
//! 1024 px reference glyphs as the editor, but rasterize just the rows
//! through their tops and upright strokes.
use super::{GLYPHS, Mask, programs::Face, shaping, system};
use tiny_skia_path::{Path, Transform};

const SIZE: f64 = 1024.;
const WIDTH: usize = 2048;
struct Probe {
    path: Path,
    offset: f64,
    scale: f64,
}

impl Probe {
    fn new(face: &Face<'_>, ch: char, options: u32, cache: &mut shaping::Plans) -> Option<Self> {
        // An isolated I can itself have a contextual alternate. Select
        // the program's actual glyph, including disabled substitutions.
        let mut bytes = [0; 4];
        cache.size = SIZE;
        let mut buffer = cache.shape(face, ch.encode_utf8(&mut bytes), options, 0)?;
        let [info] = buffer.glyph_infos() else {
            return None;
        };
        let [pos] = buffer.glyph_positions() else {
            return None;
        };
        if info.glyph_id == 0 || pos.x_offset != 0 || pos.y_offset != 0 {
            return None;
        }
        let id = ttf_parser::GlyphId(info.glyph_id as u16);
        buffer.clear();
        cache.recycle(buffer);
        if face.system != 0 {
            system::ready(face.system, std::iter::once(id.0))?;
        }
        let mut path = face.path(id)?;
        if options & shaping::OBLIQUE != 0 && !face.is_italic() {
            path = path.transform(Transform::from_row(1., 0., 0.25, 1., 0., 0.))?;
        }
        let scale = SIZE / f64::from(face.units_per_em());
        let offset = face.ink_box(id)?.offset * scale;
        Some(Self {
            path,
            offset,
            scale,
        })
    }
    fn top(&self, mask: &mut Mask) -> Option<f64> {
        let b = self.path.compute_tight_bounds()?;
        let x = 8. - (self.scale * f64::from(b.left()) + self.offset).floor();
        let top = (self.scale * f64::from(b.bottom())).ceil();
        let w = (self.scale * f64::from(b.right()) + self.offset + x).ceil() as usize;
        if top <= 0. {
            return Some(0.);
        }
        if w > 8192 || top > 8192. {
            return None;
        }
        mask.reset(w + 8, 4);
        mask.paint(&self.path, x + self.offset, top, [self.scale; 2])?;
        (0..4).find_map(|y| {
            let alpha = mask.scanline(y).max()?;
            (alpha > 0).then(|| top - y as f64 - 1. + f64::from(alpha) / 255.)
        })
    }
    fn widths(&self, mask: &mut Mask, values: &mut Vec<u32>) -> Option<()> {
        let rise = self.top(mask)?;
        for share in [0.4, 0.5, 0.6] {
            let baseline = SIZE - (SIZE - rise * share).round();
            mask.reset(WIDTH, 1);
            mask.paint(
                &self.path,
                SIZE / 2. + self.offset,
                baseline,
                [self.scale; 2],
            )?;
            let width = mask
                .scanline(0)
                .skip_while(|&a| a == 0)
                .take_while(|&a| a != 0)
                .map(u32::from)
                .sum();
            if width != 0 {
                values.push(width);
            }
        }
        Some(())
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn type_probe(code: u32, options: u32) -> f64 {
    GLYPHS
        .with_borrow_mut(|s| {
            let face = s.programs.primary().face()?;
            let mut mask = Mask::default();
            if code != 0 {
                let probe = Probe::new(&face, char::from_u32(code)?, options, &mut s.shape)?;
                return Some(probe.top(&mut mask)? / SIZE);
            }
            let mut samples = Vec::with_capacity(12);
            for ch in ['l', 'I', 'H', 'n'] {
                if face.glyph_index(ch).is_some() {
                    Probe::new(&face, ch, options, &mut s.shape)?
                        .widths(&mut mask, &mut samples)?;
                }
            }
            samples.sort_unstable();
            Some(f64::from(*samples.get(samples.len() / 2)?) / (255. * SIZE))
        })
        .unwrap_or(f64::NAN)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tiny_skia_path::PathBuilder;
    #[test]
    fn sample_first_upright_and_partial_cap_only() {
        let mut builder = PathBuilder::new();
        for x in [9.5, 180.] {
            builder.move_to(x, -20.);
            builder.line_to(x + 95.5, -20.);
            builder.line_to(x + 95.5, 710.25);
            builder.line_to(x, 710.25);
            builder.close();
        }
        let p = Probe {
            path: builder.finish().unwrap(),
            offset: 0.,
            scale: 1.,
        };
        let mut mask = Mask::default();
        let mut samples = vec![];
        p.widths(&mut mask, &mut samples).unwrap();
        assert_eq!(samples, [95 * 255 + 128; 3]);
        assert!((p.top(&mut mask).unwrap() - 710.25).abs() < 0.002);
    }
    #[test]
    fn bad_or_missing_fonts_request_platform_fallback() {
        assert!(type_probe(0, 0).is_nan());
        assert!(type_probe(u32::MAX, shaping::OBLIQUE).is_nan());
    }
}
