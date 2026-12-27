//! East Asian spacing in a rotated side run. A pair of wide brackets
//! shares half an em on the facing edges. Let the font position those
//! glyphs using its own half-width feature. Ranges are UTF-8 byte offsets.
use rustybuzz::{Feature, ttf_parser::Tag};

#[derive(Clone, Copy, PartialEq)]
enum Class {
    Open,
    Close,
    Other,
}

fn class(c: char) -> Class {
    match c {
        '（' | '［' | '｛' | '〔' | '〈' | '《' | '「' | '『' | '【' | '〖' | '〘' | '〚'
        | '｟' => Class::Open,
        '）' | '］' | '｝' | '〕' | '〉' | '》' | '」' | '』' | '】' | '〗' | '〙' | '〛'
        | '｠' | '。' | '、' | '，' | '．' => Class::Close,
        _ => Class::Other,
    }
}
pub(super) fn options(text: &str, upright: bool, kern: bool) -> Vec<Feature> {
    let mut features = if upright { Vec::new() } else { trim(text) };
    // Keep full-em kana spacing even when a Japanese font offers
    // proportional kerning. Do not lose the kerning of adjacent Latin
    // letters such as AV in the same caption.
    if kern && text.len() >= 6 {
        let mut start = None;
        for (at, ch) in text
            .char_indices()
            .chain(std::iter::once((text.len(), ' ')))
        {
            if matches!(ch,'\u{3041}'..='\u{30ff}'|'\u{31f0}'..='\u{31ff}') {
                start.get_or_insert(at);
            } else if let Some(first) = start.take()
                && at - first >= 6
            {
                features.push(Feature {
                    tag: Tag::from_bytes(b"kern"),
                    value: 0,
                    start: first as u32,
                    end: at as u32,
                });
            }
        }
    }
    features
}

fn trim(text: &str) -> Vec<Feature> {
    let mut features = Vec::new();
    if text.len() < 6 {
        return features;
    }
    let mut last = (0, Class::Other);
    for (pos, c) in text.char_indices() {
        let here = class(c);
        let at = match (last.1, here) {
            (Class::Close, Class::Open | Class::Close) => Some(last.0),
            (Class::Open, Class::Open) => Some(pos),
            _ => None,
        };
        if let Some(at) = at {
            features.push(Feature {
                tag: Tag::from_bytes(b"halt"),
                value: 1,
                start: at as u32,
                end: (at + 3) as u32,
            });
        }
        last = (pos, here);
    }
    features
}

#[cfg(test)]
mod tests {
    #[test]
    fn kana_beside_latin() {
        let run = super::options("AVって駅ティ", false, true);
        assert_eq!(
            run.iter().map(|f| (f.start, f.end)).collect::<Vec<_>>(),
            [(2, 8), (11, 17)]
        );
        assert!(super::options("続けて", false, false).is_empty());
    }
    #[test]
    fn offsets_do_not_split_surrogate_pairs() {
        let pairs = super::trim("🍡「「山」」「abc。、「空");
        assert_eq!(
            pairs.iter().map(|f| f.start).collect::<Vec<_>>(),
            [7, 13, 16, 25, 28]
        );
        assert!(super::trim("絵（夢） ！。").is_empty());
    }
}
