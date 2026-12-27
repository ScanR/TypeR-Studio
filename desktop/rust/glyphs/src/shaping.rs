use super::directions;
use super::programs::{Alternatives, Face};
use harfrust::{Buffer, Direction, Feature, Script, ShapeOptions, ShapePlan, ShaperFont, Tag};
use ttf_parser::GlyphId;

// Some faces have no positioning table for combining marks. HarfRust
// centres them using the glyph's ink extents. Measure these after
// applying the same oblique transform as the renderer.
struct Slanted<'a, 'b>(&'a Face<'b>);
impl harfrust::FontFuncs for Slanted<'_, '_> {
    fn glyph_extents(
        &self,
        font: &ShaperFont<'_, '_>,
        id: harfrust::GlyphId,
    ) -> Option<harfrust::GlyphExtents> {
        let mut b = font.default_glyph_extents(id)?;
        if let Some((lo, hi)) =
            super::path::slanted(self.0, GlyphId(u16::try_from(id.to_u32()).ok()?))
        {
            b.x_bearing = lo.round() as i32;
            b.width = (hi - lo).round() as i32;
        }
        Some(b)
    }
}
struct Plan {
    options: u32,
    slot: u8,
    direction: Direction,
    script: Option<Script>,
    plan: ShapePlan,
    features: Vec<Feature>,
}
#[derive(Default)]
pub(super) struct Plans {
    pub size: f64,
    items: Vec<Plan>,
    scratch: Option<Buffer>,
    kerns_space: Option<bool>,
}
impl Plans {
    // Plans contain resolved OpenType lookups and are only valid for the
    // current face, including its alternate program for accented letters.
    pub fn invalidate(&mut self) {
        self.items.clear();
        self.kerns_space = None;
    }
    pub(super) fn recycle(&mut self, mut buffer: Buffer) {
        buffer.clear();
        self.scratch = Some(buffer);
    }
    pub(super) fn shape(
        &mut self,
        font: &Face<'_>,
        text: &str,
        options: u32,
        slot: u8,
    ) -> Option<Buffer> {
        let alternate = slot != 0;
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
                input.set_language(Some(tag));
            }
        }
        if options & directions::SCRIPT != 0 {
            input.set_direction(if options & directions::REVERSE != 0 {
                Direction::RightToLeft
            } else {
                Direction::LeftToRight
            });
        }
        let options = super::han::local(font, text, options);
        input.guess_segment_properties();
        let direction = input.direction();
        let options = if options & directions::SCRIPT != 0
            && options & directions::RETAIN != 0
            && input
                .script()
                .is_some_and(|s| s != Script::LATIN && s != Script::GREEK && s != Script::CYRILLIC)
        {
            options & !10
        } else {
            options
        };
        let mut shaper = ShaperFont::new(font.font);
        let oblique = Slanted(font);
        if options & directions::MIXED != 0
            && ((options & OBLIQUE != 0 && !font.is_italic()) || alternate && options & 1024 != 0)
        {
            shaper.set_font_funcs(Some(&oblique));
        }
        let script = input.script();
        let mut ranges = if options & 256 != 0 {
            super::han::options(
                font,
                text,
                options,
                options & 1 == 0 && !(alternate && options & 8192 != 0),
            )
        } else {
            Vec::new()
        };
        // A legacy kern table is not a request for shaping across
        // word boundaries. Preserve GPOS and contextual lookups on both
        // sides, but skip a traditional space pair inside the line.
        if options & 1 == 0
            && text.contains(' ')
            && font.tables().kern.is_some()
            && !font.tables().gpos.is_some_and(|table| {
                table
                    .features
                    .into_iter()
                    .any(|f| f.tag == ttf_parser::Tag::from_bytes(b"kern"))
            })
        {
            for (at, _) in text.match_indices(' ') {
                ranges.push(Feature {
                    tag: Tag::new(b"kern"),
                    value: 0,
                    start: at as u32,
                    end: at as u32 + 1,
                });
            }
        }
        let pos = self.items.iter().position(|p| {
            ranges.is_empty()
                && p.options == options
                && p.slot == slot
                && p.direction == direction
                && p.script == script
        });
        let index = if let Some(i) = pos {
            i
        } else {
            let mut features = Vec::new();
            for (i, key) in [b"kern", b"liga", b"calt", b"clig"].into_iter().enumerate() {
                if options & (1 << i) != 0 {
                    features.push(Feature::new(Tag::new(key), 0, ..));
                }
            }
            // TypeR's column is laid out in em squares. Substitute the
            // vertical outlines, keeping the horizontal advance used to
            // center the glyph and to set short numeral pairs.
            if options & 16 != 0 {
                features.push(Feature::new(Tag::new(b"vert"), 1, ..));
            }
            if options & CAPS != 0 {
                features.push(Feature::new(Tag::new(b"smcp"), 1, ..));
            }
            let transient = !ranges.is_empty();
            features.append(&mut ranges);
            let plan = ShapePlan::new(font.font, direction, script, input.language(), &features);
            if transient {
                harfrust::shape(
                    &shaper,
                    &mut input,
                    ShapeOptions::new().plan(Some(&plan)).features(&features),
                )
                .ok()?;
                return Some(input);
            }
            if self.items.len() >= 12 {
                self.items.remove(0);
            }
            let index = self.items.len();
            self.items.push(Plan {
                options,
                slot,
                direction,
                script,
                plan,
                features,
            });
            index
        };
        harfrust::shape(
            &shaper,
            &mut input,
            ShapeOptions::new()
                .plan(Some(&self.items[index].plan))
                .features(&self.items[index].features),
        )
        .ok()?;
        Some(input)
    }
}

pub(super) struct Glyph<'a, 'b> {
    pub face: &'a Face<'b>,
    pub id: GlyphId,
    pub key: u32,
    pub x: f64,
    pub y: f64,
    pub em: f64,
    pub step: bool,
}

// The editor inserts a non-joiner when ligatures are suppressed. Its
// invisible glyph has zero advance and must not add another tracking gap.
pub(super) fn adds_tracking(text: &str, cluster: u32) -> bool {
    !text
        .as_bytes()
        .get(cluster as usize..)
        .is_some_and(|s| s.starts_with("\u{200c}".as_bytes()))
}

// Only separate spans if shaping the complete run actually yielded a
// missing glyph. Keep native shaping, kerning and ligatures everywhere
// else. Only the primary typeface owns the vertical OpenType feature
// of a TypeR twin. A missing character uses its natural orientation and
// the column formatter will supply the turn or lift it needs.
pub(super) const CAPS: u32 = 1 << 14;
pub(super) const OBLIQUE: u32 = 1 << 15;
const TURKISH: u32 = 1 << 16;

/// Small capitals either come from the font's smcp feature or from
/// separate uppercase runs at the smaller, pixel-rounded type size.
/// Tracking is in the caller's em, independent of the run's scale.
pub(super) fn walk(
    cache: &mut Plans,
    font: &Face<'_>,
    text: &str,
    options: u32,
    alternate: Alternatives<'_>,
    geometry: [f64; 2],
    mut emit: impl FnMut(Glyph<'_, '_>) -> Option<()>,
) -> Option<f64> {
    let [tracking, small] = geometry;
    if options & directions::MIXED != 0 {
        if options & CAPS != 0 {
            return None;
        }
        #[cfg(feature = "color")]
        let color = options & crate::color::COLOR != 0;
        #[cfg(not(feature = "color"))]
        let color = false;
        #[cfg(feature = "color")]
        if color {
            crate::color::begin();
        }
        let split = tracking != 0.
            && (color || text.contains(' '))
            && text.chars().any(|c| matches!(c as u32, 0x600..=0x8ff))
            && (options & 1 != 0
                || !*cache
                    .kerns_space
                    .get_or_insert_with(|| directions::kerns_space(font)));
        let options = if split {
            options | directions::WORDS
        } else {
            options
        };
        let mut advance = 0.;
        directions::segments(text, options, |part, features| {
            #[cfg(feature = "color")]
            if features & crate::color::COLOR != 0 {
                let strike = crate::color::strike(cache.size, features & crate::color::SKEW != 0)?;
                crate::color::split(part, features & directions::REVERSE != 0, |s, color| {
                    crate::color::fragment(
                        text,
                        s,
                        advance,
                        color,
                        features & directions::REVERSE != 0,
                    );
                    if color {
                        // This tag is only used for the metrics pass. A
                        // real face cannot produce a key above 28 bits.
                        let step =
                            features & directions::JOINED == 0 || features & directions::WORDS != 0;
                        emit(Glyph {
                            step,
                            face: font,
                            id: GlyphId(0),
                            key: u32::MAX,
                            x: advance,
                            y: 0.,
                            em: strike.em,
                        })?;
                        advance += strike.advance + if step { tracking } else { 0. };
                    } else {
                        advance = run(
                            cache,
                            font,
                            s,
                            features,
                            alternate,
                            [tracking, 1., advance],
                            &mut emit,
                        )?;
                    }
                    Some(())
                })?;
                return Some(());
            }
            advance = run(
                cache,
                font,
                part,
                features,
                alternate,
                [tracking, 1., advance],
                &mut emit,
            )?;
            Some(())
        })?;
        return Some(advance);
    }
    if options & CAPS == 0
        || font.tables().gsub.is_some_and(|table| {
            table
                .features
                .into_iter()
                .any(|f| f.tag == ttf_parser::Tag::from_bytes(b"smcp"))
        })
    {
        return run(
            cache,
            font,
            text,
            options,
            alternate,
            [tracking, 1., 0.],
            emit,
        );
    }
    if !(0.1..=1.5).contains(&small) {
        return None;
    }
    let options = options & !CAPS;
    let mut group = String::with_capacity(text.len());
    let mut reduced = false;
    let mut advance = 0.;
    let mut part = |s: &str, tiny: bool, at: f64| {
        run(
            cache,
            font,
            s,
            options,
            alternate,
            [tracking, if tiny { small } else { 1. }, at],
            &mut emit,
        )
    };
    for ch in text.chars() {
        let lowercase = ch.is_lowercase();
        if reduced != lowercase && !group.is_empty() {
            advance = part(&group, reduced, advance)?;
            group.clear();
        }
        reduced = lowercase;
        if lowercase && ch == 'i' && options & TURKISH != 0 {
            group.push('\u{130}');
        } else if lowercase {
            group.extend(ch.to_uppercase());
        } else {
            group.push(ch);
        }
    }
    if !group.is_empty() {
        advance = part(&group, reduced, advance)?;
    }
    Some(advance)
}

fn run(
    cache: &mut Plans,
    font: &Face<'_>,
    text: &str,
    options: u32,
    alternate: Alternatives<'_>,
    geometry: [f64; 3],
    mut emit: impl FnMut(Glyph<'_, '_>) -> Option<()>,
) -> Option<f64> {
    let [tracking, scale, mut advance] = geometry;
    let px = cache.size * scale;
    let mut visit = |face: &Face<'_>, mut shaped: Buffer, slot: u8, part: &str| {
        let em = f64::from(face.units_per_em()) / scale;
        let glyphs = shaped.glyph_infos();
        if face.system != 0 {
            super::system::ready(face.system, glyphs.iter().map(|v| v.glyph_id as u16))?;
        }
        let shift = super::system::tracking(face, px);
        for (i, (glyph, pos)) in glyphs.iter().zip(shaped.glyph_positions()).enumerate() {
            if glyph.glyph_id == 0
                && !(slot == 0
                    && options & directions::SCRIPT != 0
                    && (directions::keep_cluster(part)
                        || part
                            .get(glyph.cluster as usize..)
                            .is_some_and(directions::keycap)))
            {
                return None;
            }
            let step = if tracking != 0. && options & directions::MIXED != 0 {
                glyphs
                    .get(i + 1)
                    .is_none_or(|next| next.cluster != glyph.cluster)
                    && directions::track(
                        part.get(glyph.cluster as usize..)?.chars().next()?,
                        options,
                    )
            } else {
                tracking == 0.
                    || (glyphs
                        .get(i + 1)
                        .is_none_or(|next| next.cluster != glyph.cluster)
                        && adds_tracking(part, glyph.cluster))
            };
            emit(Glyph {
                step,
                face,
                id: GlyphId(glyph.glyph_id as u16),
                key: glyph.glyph_id
                    | (u32::from(slot != 0) << 16)
                    | (u32::from(slot.saturating_sub(1)) << 20),
                x: advance + f64::from(pos.x_offset) / em,
                y: f64::from(pos.y_offset) / em,
                em,
            })?;
            advance += (f64::from(pos.x_advance) + shift) / em + if step { tracking } else { 0. };
        }
        shaped.clear();
        Some(shaped)
    };
    let whole = cache.shape(font, text, options, 0)?;
    if whole.glyph_infos().iter().all(|v| v.glyph_id != 0) {
        cache.scratch = Some(visit(font, whole, 0, text)?);
    } else {
        // HarfBuzz can compose or decompose a letter from outlines in a
        // face that lacks its nominal codepoint. Split only where shaping
        // actually produced .notdef and keep each such cluster intact.
        let mut cuts: Vec<(usize, u8)> = Vec::new();
        for glyph in whole.glyph_infos() {
            let at = glyph.cluster as usize;
            if let Some((start, slot)) = cuts.last_mut()
                && *start == at
            {
                *slot |= u8::from(glyph.glyph_id == 0);
            } else {
                cuts.push((at, u8::from(glyph.glyph_id == 0)));
            }
        }
        cache.recycle(whole);
        let reverse = options & directions::REVERSE != 0;
        if reverse {
            cuts.reverse();
        }
        if cuts.first()?.0 != 0 {
            return None;
        }
        let mut programs = alternate.iter();
        let first = programs.next()?.face()?;
        // Parse the rest only if the first fallback does not cover the
        // whole cluster. This is common for punctuation between scripts
        // or Latin digits printed inside right-to-left speech bubbles.
        let mut further = Vec::new();
        for index in 0..cuts.len() {
            let (start, slot) = cuts[index];
            if slot == 0 {
                continue;
            }
            let end = cuts.get(index + 1).map_or(text.len(), |x| x.0);
            let section = text.get(start..end)?;
            let has = |p: &Face<'_>| {
                section.chars().all(|c| {
                    matches!(c, '\u{200c}' | '\u{200d}' | '\u{fe0e}' | '\u{fe0f}')
                        || p.glyph_index(c).is_some()
                })
            };
            if !has(&first) {
                let mut i = 0;
                loop {
                    if i == further.len() {
                        let Some(next) = programs.next() else {
                            if options & directions::SCRIPT != 0
                                && directions::keep_cluster(section)
                            {
                                cuts[index].1 = 0;
                            }
                            break;
                        };
                        further.push(next.face()?);
                    }
                    if has(&further[i]) {
                        cuts[index].1 = (i + 2) as u8;
                        break;
                    }
                    i += 1;
                }
            }
        }
        // A punctuation mark next to a kana usually follows the same
        // fallback script as the syllable. Keep it there when the
        // primary face supplied neither, rather than switching back to
        // a Chinese fallback just for the closing bracket or full stop.
        if first.system != 0 && !further.is_empty() {
            for i in 1..cuts.len() {
                let previous = cuts[i - 1].1;
                if cuts[i].1 != 1 || previous <= 1 {
                    continue;
                }
                let ch = text.get(cuts[i].0..)?.chars().next()?;
                if matches!(
                    ch,
                    '、' | '。'
                        | '（'
                        | '）'
                        | '「'
                        | '」'
                        | '『'
                        | '』'
                        | '・'
                        | '【'
                        | '】'
                        | '〈'
                        | '〉'
                        | '《'
                        | '》'
                        | '！'
                        | '？'
                        | '：'
                        | '；'
                        | '，'
                        | '．'
                ) && further
                    .get((previous - 2) as usize)?
                    .glyph_index(ch)
                    .is_some()
                {
                    cuts[i].1 = previous;
                }
            }
        }
        cuts.dedup_by_key(|v| v.1);
        let mut part = |index: usize| -> Option<()> {
            let (start, slot) = cuts[index];
            let end = cuts.get(index + 1).map_or(text.len(), |x| x.0);
            let section = text.get(start..end)?;
            let face = match slot {
                0 => font,
                1 => &first,
                x => further.get((x - 2) as usize)?,
            };
            let flags = if slot != 0 && options & directions::SCRIPT == 0 {
                options & !16
            } else {
                options
            };
            let flags = super::han::edge(
                face,
                if slot != 0 { font } else { &first },
                text,
                start,
                end,
                flags,
            )?;
            let shape = cache.shape(face, section, flags, slot)?;
            cache.scratch = Some(visit(face, shape, slot, section)?);
            Some(())
        };
        if reverse {
            for i in (0..cuts.len()).rev() {
                part(i)?;
            }
        } else {
            for i in 0..cuts.len() {
                part(i)?;
            }
        }
    }
    Some(advance)
}
