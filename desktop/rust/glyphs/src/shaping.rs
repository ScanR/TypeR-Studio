use rustybuzz::{Face, Feature, UnicodeBuffer, ttf_parser::GlyphId};

pub(super) struct Glyph<'a, 'b> {
    pub face: &'a Face<'b>,
    pub id: GlyphId,
    pub key: u32,
    pub x: f64,
    pub y: f64,
    pub em: f64,
}

fn shape(font: &Face<'_>, text: &str, options: u32) -> rustybuzz::GlyphBuffer {
    let mut input = UnicodeBuffer::new();
    input.push_str(text);
    input.guess_segment_properties();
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
    rustybuzz::shape(font, &features, input)
}

// Only separate spans if shaping the complete run actually yielded a
// missing glyph. Keep native shaping, kerning and ligatures everywhere
// else. Fallback data includes Latin accents only, never colour emoji.
pub(super) fn walk(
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
        Some(())
    };
    let whole = shape(font, text, options);
    if whole.glyph_infos().iter().all(|v| v.glyph_id != 0) {
        visit(font, whole, false)?;
    } else {
        let alt = Face::from_slice(alternate, 0)?;
        let mut start = 0;
        let mut missing = false;
        for (at, ch) in text.char_indices() {
            let other = font.glyph_index(ch).is_none();
            if missing != other {
                if start < at {
                    let face = if missing { &alt } else { font };
                    visit(face, shape(face, &text[start..at], options), missing)?;
                }
                start = at;
                missing = other;
            }
        }
        let face = if missing { &alt } else { font };
        visit(face, shape(face, &text[start..], options), missing)?;
    }
    Some(advance)
}
