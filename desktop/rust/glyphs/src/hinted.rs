//! Linux Chromium uses light grid fitting before measuring glyph ink.
//! Advances still use the fractional shaper, including for large glyphs.
//! Bound the per-program cache so zooming or browsing typefaces cannot
//! retain a rasterizer for every size a user has visited.
use super::{programs::Face, spans::type_pixels, system::Box};
use skrifa::{
    FontRef, GlyphId, MetadataProvider,
    instance::{LocationRef, Size},
    outline::{
        DrawSettings, Engine, GlyphStyles, HintingInstance, HintingOptions, OutlinePen, SmoothMode,
    },
};
use std::collections::BTreeMap;

#[derive(Default)]
pub(super) struct Hinting {
    styles: Option<GlyphStyles>,
    hint: Option<HintingInstance>,
    boxes: BTreeMap<(u32, u16, bool), Option<Box>>,
}

struct Extents {
    left: f32,
    right: f32,
    top: f32,
    bottom: f32,
    oblique: bool,
}
impl Default for Extents {
    fn default() -> Self {
        Self {
            left: f32::INFINITY,
            right: f32::NEG_INFINITY,
            top: f32::NEG_INFINITY,
            bottom: f32::INFINITY,
            oblique: false,
        }
    }
}
impl Extents {
    fn add(&mut self, x: f32, y: f32) {
        let x = if self.oblique { x + 0.25 * y } else { x };
        self.left = self.left.min(x);
        self.right = self.right.max(x);
        self.top = self.top.max(y);
        self.bottom = self.bottom.min(y);
    }
    fn finish(self) -> Option<Box> {
        (self.right > self.left && self.top > self.bottom).then_some(Box {
            min_x: f64::from(self.left.floor()),
            max_x: f64::from(self.right.ceil()),
            min_y: f64::from(self.bottom.floor()),
            max_y: f64::from(self.top.ceil()),
            offset: 0.,
        })
    }
}
impl OutlinePen for Extents {
    fn move_to(&mut self, x: f32, y: f32) {
        self.add(x, y)
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.add(x, y)
    }
    fn quad_to(&mut self, u: f32, v: f32, x: f32, y: f32) {
        self.add(u, v);
        self.add(x, y)
    }
    fn curve_to(&mut self, a: f32, b: f32, c: f32, d: f32, x: f32, y: f32) {
        self.add(a, b);
        self.add(c, d);
        self.add(x, y)
    }
    fn close(&mut self) {}
}
impl Hinting {
    fn compute(
        &mut self,
        face: &Face<'_>,
        id: u16,
        px: f32,
        unhinted: bool,
        oblique: bool,
    ) -> Option<Box> {
        let file = FontRef::new(face.program).ok()?;
        let outlines = file.outline_glyphs();
        let glyph = outlines.get(GlyphId::new(id.into()))?;
        let location = LocationRef::default();
        let size = Size::new(px);
        let mode = if unhinted {
            DrawSettings::unhinted(size, location)
        } else {
            let styles = self
                .styles
                .get_or_insert_with(|| GlyphStyles::new(&outlines));
            let options = || HintingOptions {
                engine: Engine::Auto(Some(styles.clone())),
                target: SmoothMode::Light.into(),
            };
            if let Some(hint) = &mut self.hint {
                if hint.size() != size {
                    hint.reconfigure(&outlines, size, location, options())
                        .ok()?;
                }
            } else {
                self.hint = Some(HintingInstance::new(&outlines, size, location, options()).ok()?);
            }
            DrawSettings::hinted(self.hint.as_ref()?, false)
        };
        let mut b = Extents {
            oblique,
            ..Default::default()
        };
        glyph.draw(mode, &mut b).ok()?;
        b.finish()
    }
    fn bounds(&mut self, face: &Face<'_>, id: u16, size: f64, oblique: bool) -> Option<Box> {
        let sx = type_pixels(size, 0);
        let large = super::spans::large_strike(sx, oblique);
        // The large-text path scales a 64-px unhinted strike.
        let px = if large { 64. } else { sx as f32 };
        let key = (if large { 0 } else { px.to_bits() }, id, oblique);
        let b = if let Some(row) = self.boxes.get(&key) {
            (*row)?
        } else {
            let result = self.compute(face, id, px, large || oblique, oblique);
            if self.boxes.len() >= 4096 {
                self.boxes.clear();
            }
            self.boxes.insert(key, result);
            result?
        };
        let em = u32::from(face.units_per_em());
        let k = f64::from(em) / super::spans::strike_pixels(size, em, oblique)
            * if large { sx / 64. } else { 1. };
        Some(Box {
            min_x: b.min_x * k,
            max_x: b.max_x * k,
            min_y: b.min_y * k,
            max_y: b.max_y * k,
            offset: 0.,
        })
    }
}
impl Face<'_> {
    pub fn hinted_box(
        &self,
        id: ttf_parser::GlyphId,
        size: f64,
        factor: f64,
        oblique: bool,
    ) -> Option<Box> {
        if self.system != 0 || self.tables().glyf.is_none() || !(1.0..=16384.).contains(&size) {
            return None;
        }
        // Synthetic small caps take their own integer strike.
        let size = if factor == f64::from(self.units_per_em()) {
            size
        } else {
            let em = u32::from(self.units_per_em());
            (super::spans::strike_pixels(size, em, oblique) * f64::from(em) / factor).round()
        };
        self.program
            .hint
            .borrow_mut()
            .bounds(self, id.0, size, oblique)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rounded_bounds_include_control_points_and_negative_bearings() {
        let mut out = Extents::default();
        out.move_to(0., 0.);
        out.quad_to(-1.25, 8.5, 4., 7.);
        out.curve_to(3., 7., 5.1, -0.01, 2., 0.);
        let b = out.finish().unwrap();
        assert_eq!([b.min_x, b.max_x, b.min_y, b.max_y], [-2., 6., -1., 9.]);
        assert!(Extents::default().finish().is_none());
    }
}
