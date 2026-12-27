//! East Asian spacing. The same dot falls on the left in a Japanese
//! face and in the middle in many traditional Chinese fonts. Use the
//! face's own ink for signs which change position between families.
use super::programs::Face;
use harfrust::{Feature, Tag};
#[derive(Clone, Copy, PartialEq, Debug)]
enum Sign {
    Open,
    Close,
    Center,
    Left,
    Right,
    Other,
}
fn position(glyph: &Face<'_>, c: char) -> Option<Sign> {
    let id = glyph.glyph_index(c)?;
    let w = i32::from(glyph.glyph_hor_advance(id)?);
    let (a, b) = if glyph.system != 0 {
        super::system::ready(glyph.system, std::iter::once(id.0))?;
        let bounds = glyph.ink_box(id)?;
        (bounds.min_x.round() as i32, bounds.max_x.round() as i32)
    } else {
        let bounds = glyph.glyph_bounding_box(id)?;
        (i32::from(bounds.x_min), i32::from(bounds.x_max))
    };
    Some(if b * 2 <= w {
        Sign::Close
    } else if a * 2 >= w {
        Sign::Open
    } else if a * 4 >= w && (b - a) * 2 <= w {
        Sign::Center
    } else {
        Sign::Other
    })
}
fn full(glyph: &Face<'_>, c: char) -> Option<bool> {
    Some(glyph.glyph_hor_advance(glyph.glyph_index(c)?)? == glyph.units_per_em())
}
fn sign(glyph: &Face<'_>, c: char, flags: u32) -> Sign {
    match c {
        '（' | '［' | '｛' | '〔' | '〈' | '《' | '「' | '『' | '【' | '〖' | '〘' | '〚'
        | '｟' => Sign::Open,
        '）' | '］' | '｝' | '〕' | '〉' | '》' | '」' | '』' | '】' | '〗' | '〙' | '〛'
        | '｠' => Sign::Close,
        '。' | '、' | '，' | '．' | '：' if flags & LEFT_ALIGNED != 0 => Sign::Close,
        '。' | '、' | '，' | '．' | '：' if full(glyph, c) == Some(true) => {
            position(glyph, c).unwrap_or(Sign::Other)
        }
        '・' => Sign::Center,
        '(' | '[' | '{' => Sign::Left,
        ')' | ']' | '}' => Sign::Right,
        '“' | '‘' if full(glyph, c) == Some(true) => Sign::Open,
        '”' | '’' if full(glyph, c) == Some(true) => Sign::Close,
        _ => Sign::Other,
    }
}
fn trim(left: Sign, right: Sign) -> Option<bool> {
    use Sign::*;
    match (left, right) {
        (Open | Center | Close | Left, Open) => Some(true),
        (Close, Close | Center | Right) => Some(false),
        _ => None,
    }
}
pub(super) const BEFORE: u32 = 1 << 24;
pub(super) const AFTER: u32 = 1 << 25;
pub(super) const LEFT_ALIGNED: u32 = 1 << 26;
// A traditional Chinese face can offer a localized table of forms
// for simplified Chinese. Pick spacing from that local form while
// leaving the actual glyph selection to the text's strong script.
pub(super) fn local(font: &Face<'_>, text: &str, flags: u32) -> u32 {
    if flags & 256 != 0
        && flags & 0xe0 == 2 << 5
        && text.contains(['。', '、', '：', '；', '，', '．'])
        && full(font, '。') == Some(true)
        && position(font, '。') == Some(Sign::Center)
    {
        flags | LEFT_ALIGNED
    } else {
        flags
    }
}
// When a pair straddles the boundary between two font programs, only
// the face whose advance should be reduced gets a half-width lookup.
pub(super) fn edge(
    face: &Face<'_>,
    other: &Face<'_>,
    text: &str,
    start: usize,
    end: usize,
    flags: u32,
) -> Option<u32> {
    if flags & 256 == 0 || flags & 16 != 0 {
        return Some(flags);
    }
    let section = text.get(start..end)?;
    let mut flags = local(face, section, flags);
    let adjacent = |c, flags: u32| {
        // Korean resolves the boundary punctuation with a centered
        // full stop or comma even when its Chinese neighbour uses a
        // left-aligned form. The two runs keep their full advances.
        if other.system != 0 && flags & 0xe0 == 4 << 5 && matches!(c, '。' | '、' | '，' | '．')
        {
            Sign::Other
        } else {
            sign(other, c, flags & !LEFT_ALIGNED)
        }
    };
    if let Some(c) = text.get(..start)?.chars().next_back()
        && trim(
            adjacent(c, flags),
            sign(face, section.chars().next()?, flags),
        ) == Some(true)
    {
        flags |= BEFORE;
    }
    if let Some(c) = text.get(end..)?.chars().next()
        && trim(
            sign(face, section.chars().next_back()?, flags),
            adjacent(c, flags),
        ) == Some(false)
    {
        flags |= AFTER;
    }
    Some(flags)
}
pub(super) fn options(glyph: &Face<'_>, text: &str, flags: u32, kern: bool) -> Vec<Feature> {
    let mut features = Vec::new();
    if text.len() < 4 && flags & (BEFORE | AFTER) == 0 {
        return features;
    }
    if flags & 16 == 0 {
        let mut last = (Sign::Other, 0, 0, ' ');
        if flags & BEFORE != 0 {
            features.push(Feature {
                tag: Tag::new(b"halt"),
                value: 1,
                start: 0,
                end: 1,
            });
        }
        for (i, c) in text.char_indices() {
            let here = sign(glyph, c, flags);
            // Full-width semicolons are in their own punctuation run.
            let paired = c == '；'
                && last.3 == c
                && (flags & LEFT_ALIGNED != 0 || position(glyph, c) == Some(Sign::Close));
            if let Some(after) = if paired {
                Some(false)
            } else {
                trim(last.0, here)
            } {
                let (at, len) = if after {
                    (i, c.len_utf8())
                } else {
                    (last.1, last.2)
                };
                features.push(Feature {
                    tag: Tag::new(b"halt"),
                    value: 1,
                    start: at as u32,
                    end: (at + len) as u32,
                });
            }
            last = (here, i, c.len_utf8(), c);
        }
        if flags & AFTER != 0 && last.2 != 0 {
            features.push(Feature {
                tag: Tag::new(b"halt"),
                value: 1,
                start: last.1 as u32,
                end: text.len() as u32,
            });
        }
    }
    if kern {
        square_kana(text, &mut features);
    }
    features
}
// Adjacent kana use a full square. Keep the boundary next to a
// punctuation mark or a long vowel eligible for pair positioning.
fn square_kana(text: &str, out: &mut Vec<Feature>) {
    let mut first = None;
    let mut after_bar = false;
    let mut bar = false;
    for (at, ch) in text
        .char_indices()
        .chain(std::iter::once((text.len(), ' ')))
    {
        if matches!(ch,'\u{3041}'..='\u{3096}'|'\u{309d}'..='\u{309f}'|'\u{30a1}'..='\u{30fa}'|'\u{30fd}'..='\u{30ff}'|'\u{31f0}'..='\u{31ff}')
        {
            if first.is_none() {
                first = Some(at);
                after_bar = bar;
            }
        } else if let Some(begin) = first.take()
            && at - begin >= 6
        {
            let keep_start = after_bar;
            let (start, end) = if keep_start {
                (begin + 3, at)
            } else {
                (begin, at - 3)
            };
            out.push(Feature {
                tag: Tag::new(b"kern"),
                value: 0,
                start: start as u32,
                end: end as u32,
            });
        }
        bar = ch == 'ー';
    }
}
#[cfg(test)]
mod tests {
    #[test]
    fn only_neighbouring_kana_share_a_square_grid() {
        let mut marks = Vec::new();
        super::square_kana("AVって駅ティック、ーきょう", &mut marks);
        assert_eq!(
            marks.iter().map(|m| (m.start, m.end)).collect::<Vec<_>>(),
            [(2, 5), (11, 20), (32, 38)]
        );
        marks.clear();
        super::square_kana("ひーろ、す。", &mut marks);
        assert!(marks.is_empty());
    }
    #[test]
    fn avoid_closing_space_twice() {
        use super::{Sign::*, trim};
        assert_eq!(trim(Close, Open), Some(true));
        assert_eq!(trim(Close, Center), Some(false));
        assert_eq!(trim(Center, Center), None);
    }
}
