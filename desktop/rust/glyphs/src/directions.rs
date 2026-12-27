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
                config |= JOINED;
            }
            visit(part, config)?;
        }
    }
    Some(())
}
pub(super) fn track(c: char, options: u32) -> bool {
    if options & JOINED != 0 {
        return c.is_whitespace();
    }
    !matches!(c,'\u{0600}'..='\u{06ff}'|'\u{0700}'..='\u{074f}'|'\u{0750}'..='\u{077f}'|'\u{08a0}'..='\u{08ff}'|'\u{200c}'|'\u{200d}')
}
#[cfg(test)]
mod tests {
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
