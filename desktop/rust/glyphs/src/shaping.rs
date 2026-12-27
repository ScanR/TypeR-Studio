use rustybuzz::{Direction, Face, Feature, Script, ShapePlan, UnicodeBuffer, ttf_parser::GlyphId};

#[derive(Default)]
pub(super) struct Plans {
    items: Vec<(u32, bool, Direction, Script, ShapePlan)>,
    scratch: Option<UnicodeBuffer>,
}
impl Plans {
    // Plans contain resolved OpenType lookups and are only valid for the
    // current face, including its alternate program for accented letters.
    pub fn invalidate(&mut self) {
        self.items.clear();
    }
    pub(super) fn recycle(&mut self, buffer: rustybuzz::GlyphBuffer) {
        self.scratch = Some(buffer.clear());
    }
    pub(super) fn shape(
        &mut self,
        font: &Face<'_>,
        text: &str,
        options: u32,
        alternate: bool,
    ) -> rustybuzz::GlyphBuffer {
        let mut input = self.scratch.take().unwrap_or_default();
        input.push_str(text);
        if options & 0xe0 != 0 {
            let language = match (options >> 5) & 7 {
                1 => "ja",
                2 => "zh-Hans",
                3 => "zh-Hant",
                _ => "ko",
            };
            if let Ok(tag) = language.parse() {
                input.set_language(tag);
            }
        }
        input.guess_segment_properties();
        let direction = input.direction();
        let script = input.script();
        let mut ranges = if options & 256 != 0 {
            super::han::options(
                text,
                options & 16 != 0,
                options & 1 == 0 && !(alternate && options & 8192 != 0),
            )
        } else {
            Vec::new()
        };
        let pos = self.items.iter().position(|&(o, a, d, s, _)| {
            ranges.is_empty() && o == options && a == alternate && d == direction && s == script
        });
        let index = if let Some(i) = pos {
            i
        } else {
            let mut features = Vec::new();
            for (i, key) in [b"kern", b"liga", b"calt", b"clig"].into_iter().enumerate() {
                if options & (1 << i) != 0 {
                    features.push(Feature::new(
                        rustybuzz::ttf_parser::Tag::from_bytes(key),
                        0,
                        ..,
                    ));
                }
            }
            // TypeR's column is laid out in em squares. Substitute the
            // vertical outlines, keeping the horizontal advance used to
            // center the glyph and to set short numeral pairs.
            if options & 16 != 0 {
                features.push(Feature::new(
                    rustybuzz::ttf_parser::Tag::from_bytes(b"vert"),
                    1,
                    ..,
                ));
            }
            let transient = !ranges.is_empty();
            features.append(&mut ranges);
            let plan = ShapePlan::new(
                font,
                direction,
                (script != rustybuzz::script::UNKNOWN).then_some(script),
                input.language().as_ref(),
                &features,
            );
            if transient {
                return rustybuzz::shape_with_plan(font, &plan, input);
            }
            if self.items.len() >= 12 {
                self.items.remove(0);
            }
            let index = self.items.len();
            self.items
                .push((options, alternate, direction, script, plan));
            index
        };
        rustybuzz::shape_with_plan(font, &self.items[index].4, input)
    }
}

pub(super) struct Glyph<'a, 'b> {
    pub face: &'a Face<'b>,
    pub id: GlyphId,
    pub key: u32,
    pub x: f64,
    pub y: f64,
    pub em: f64,
}

// Only separate spans if shaping the complete run actually yielded a
// missing glyph. Keep native shaping, kerning and ligatures everywhere
// else. Only the primary typeface owns the vertical OpenType feature
// of a TypeR twin. A missing character uses its natural orientation and
// the column formatter will supply the turn or lift it needs.
pub(super) fn walk(
    cache: &mut Plans,
    font: &Face<'_>,
    text: &str,
    options: u32,
    alternate: &[u8],
    tracking: f64,
    mut emit: impl FnMut(Glyph<'_, '_>) -> Option<()>,
) -> Option<f64> {
    let mut advance = 0.;
    let mut visit = |face: &Face<'_>, shaped: rustybuzz::GlyphBuffer, alt: bool| {
        let em = f64::from(face.units_per_em());
        for (glyph, pos) in shaped.glyph_infos().iter().zip(shaped.glyph_positions()) {
            if glyph.glyph_id == 0 {
                return None;
            }
            emit(Glyph {
                face,
                id: GlyphId(glyph.glyph_id as u16),
                key: glyph.glyph_id | (u32::from(alt) << 16),
                x: advance + f64::from(pos.x_offset) / em,
                y: f64::from(pos.y_offset) / em,
                em,
            })?;
            advance += f64::from(pos.x_advance) / em + tracking;
        }
        Some(shaped.clear())
    };
    let whole = cache.shape(font, text, options, false);
    if whole.glyph_infos().iter().all(|v| v.glyph_id != 0) {
        cache.scratch = Some(visit(font, whole, false)?);
    } else {
        cache.scratch = Some(whole.clear());
        let alt = Face::from_slice(alternate, 0)?;
        let mut start = 0;
        let mut missing = false;
        for (at, ch) in text.char_indices() {
            let other = font.glyph_index(ch).is_none();
            if missing != other {
                if start < at {
                    let face = if missing { &alt } else { font };
                    cache.scratch = Some(visit(
                        face,
                        cache.shape(
                            face,
                            &text[start..at],
                            if missing { options & !16 } else { options },
                            missing,
                        ),
                        missing,
                    )?);
                }
                start = at;
                missing = other;
            }
        }
        let face = if missing { &alt } else { font };
        cache.scratch = Some(visit(
            face,
            cache.shape(
                face,
                &text[start..],
                if missing { options & !16 } else { options },
                missing,
            ),
            missing,
        )?);
    }
    Some(advance)
}
