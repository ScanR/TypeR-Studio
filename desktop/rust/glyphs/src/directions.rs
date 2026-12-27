//! Visual runs inside a single styled item. Paragraph layout has already
//! placed the item. These levels specify how to shape its own content,
//! including neutral brackets, decimal digits and combining marks.
use unicode_bidi::{Level, ParagraphBidiInfo};
use unicode_script::{Script, UnicodeScript};
pub(super) const MIXED: u32 = 1 << 18;
pub(super) const RTL: u32 = 1 << 19;
pub(super) const REVERSE: u32 = 1 << 20;
pub(super) const SCRIPT: u32 = 1 << 21;
pub(super) const JOINED: u32 = 1 << 22;
pub(super) const RETAIN: u32 = 1 << 23;
// Word-by-word shaping isolates a neutral word between two pieces
// of Arabic. A face that kerns a space with the previous or next glyph
// must instead keep the complete joined run.
pub(super) fn kerns_space(face: &super::programs::Face<'_>) -> bool {
    use ttf_parser::gpos::{PairAdjustment as Pairs, PositioningSubtable as Sub};
    let (Some(space), Some(positions)) = (face.glyph_index(' '), face.tables().gpos) else {
        return false;
    };
    let mut budget = 16_384usize;
    for lookup in positions.lookups.into_iter().take(256) {
        for rule in lookup.subtables.into_iter::<Sub>().take(256) {
            if budget == 0 {
                return true;
            }
            budget -= 1;
            let Sub::Pair(pair) = rule else { continue };
            if pair.coverage().contains(space) {
                return true;
            }
            match pair {
                Pairs::Format1 { sets, .. } => {
                    if usize::from(sets.len()) > budget {
                        return true;
                    }
                    budget -= usize::from(sets.len());
                    if (0..sets.len()).any(|i| sets.get(i).and_then(|set| set.get(space)).is_some())
                    {
                        return true;
                    }
                }
                Pairs::Format2 { classes, .. } if classes.1.get(space) != 0 => return true,
                _ => {}
            }
        }
    }
    false
}
pub(super) const WORDS: u32 = 1 << 27;
pub(super) fn segments(
    text: &str,
    options: u32,
    mut visit: impl FnMut(&str, u32) -> Option<()>,
) -> Option<()> {
    let base = if options & RTL != 0 {
        Level::rtl()
    } else {
        Level::ltr()
    };
    let bidi = ParagraphBidiInfo::new(text, Some(base));
    let (levels, runs) = bidi.visual_runs(0..text.len());
    if runs.len() > 1024 {
        return None;
    }
    let mut groups = Vec::new();
    for run in runs {
        let rtl = levels.get(run.start)?.is_rtl();
        let data = text.get(run)?;
        let mut start = 0;
        let mut script = None;
        groups.clear();
        // Keep spaces and inherited marks attached to the preceding
        // script, unless they come first in the visual run.
        for (i, c) in data.char_indices() {
            let s = c.script();
            if matches!(s, Script::Common | Script::Unknown | Script::Inherited) {
                continue;
            }
            if script.is_some_and(|p| p != s) {
                groups.push(&data[start..i]);
                start = i;
            }
            script = Some(s);
        }
        groups.push(&data[start..]);
        if rtl {
            groups.reverse();
        }
        let flags = options | SCRIPT | if rtl { REVERSE } else { 0 };
        for part in &groups {
            let mut config = flags;
            if rtl && part.chars().any(|c| c.script() == Script::Arabic) {
                if flags & WORDS != 0 && part.contains(' ') {
                    // Spaces follow a word in logical order, so reverse
                    // the groups before shaping each of them right-to-left.
                    for word in part.split_inclusive(' ').rev() {
                        let linked = word.starts_with(['،', '؛', '؟'])
                            || word.chars().any(|c| c.script() == Script::Arabic);
                        visit(word, if linked { flags | JOINED } else { flags })?;
                    }
                    continue;
                }
                config |= JOINED;
            }
            visit(part, config)?;
        }
    }
    Some(())
}
pub(super) fn track(c: char, options: u32) -> bool {
    // A standalone inherited mark has no neighbouring letter. Its
    // cluster still receives a caret and a spacing stop.
    if c.script() == Script::Inherited && !matches!(c, '\u{200c}' | '\u{200d}') {
        return true;
    }
    if options & JOINED != 0 {
        return c.is_whitespace();
    }
    !matches!(c,'\u{0600}'..='\u{06ff}'|'\u{0700}'..='\u{074f}'|'\u{0750}'..='\u{077f}'|'\u{08a0}'..='\u{08ff}'|'\u{200c}'|'\u{200d}')
}
// Never separate a combining mark from a base of a different
// script. If none of the available faces covers this cluster, keep
// the original face's missing-glyph advance for the whole cluster.
// A lone unsupported character (emoji, icon, new script) must still
// use the platform font cascade.
pub(super) fn keep_cluster(section: &str) -> bool {
    let mut chars = section.chars();
    let Some(c) = chars.next() else {
        return false;
    };
    if matches!(c, '#' | '*' | '0'..='9') && chars.as_str() == "\u{20e3}" {
        return true;
    }
    let script = c.script();
    !matches!(script, Script::Common | Script::Unknown | Script::Inherited)
        && chars.any(|mark| {
            mark.script() == Script::Inherited
                && unicode_bidi::bidi_class(mark) == unicode_bidi::BidiClass::NSM
                && !mark.script_extension().contains_script(script)
        })
}
pub(super) fn keycap(text: &str) -> bool {
    let mut chars = text.chars();
    matches!(chars.next(), Some('#' | '*' | '0'..='9')) && chars.next() == Some('\u{20e3}')
}
#[cfg(test)]
mod tests {
    #[test]
    fn only_a_mark_outside_the_base_script_can_retain_a_missing_advance() {
        assert!(!super::keep_cluster("نَ"));
        assert!(!super::keep_cluster("שָׁ"));
        assert!(!super::keep_cluster("e\u{301}"));
        assert!(!super::keep_cluster("🖋\u{fe0f}"));
        assert!(super::keep_cluster("עَ"));
    }
    #[test]
    fn spaces_split_neutral_words_only_when_the_face_allows_it() {
        for flag in [0, super::WORDS] {
            let mut active = 0;
            super::segments("لا - لا", flag, |part, f| {
                active += part.chars().filter(|&c| super::track(c, f)).count();
                Some(())
            })
            .unwrap();
            assert_eq!(active, if flag == 0 { 2 } else { 3 });
        }
    }
    #[test]
    fn digits_inside_rtl_script_keep_their_order() {
        let mut runs = Vec::new();
        super::segments("سلام 123 الآن", super::RTL, |text, flags| {
            runs.push((text.to_string(), flags & super::REVERSE != 0));
            Some(())
        })
        .unwrap();
        assert_eq!(
            runs,
            vec![
                (" الآن".to_string(), true),
                ("123".to_string(), false),
                ("سلام ".to_string(), true)
            ]
        );
    }
    #[test]
    fn marks_remain_with_their_letter() {
        let mut runs = Vec::new();
        super::segments("é e\u{301}กุ้ง", 0, |text, _| {
            runs.push(text.to_string());
            Some(())
        })
        .unwrap();
        assert_eq!(runs, ["é e\u{301}", "กุ้ง"]);
    }
}
