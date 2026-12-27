//! Apple Color Emoji uses a bitmap strike instead of contours. No bitmap
//! has to leave the system font. Use the same positions and integer ink
//! extents as the canvas that originally stored the lettering, leaving
//! color compositing itself to the installed font renderer.
use crate::{spans::type_pixels, system::Box};
use unicode_properties::emoji::{EmojiStatus, UnicodeEmoji};
use unicode_segmentation::UnicodeSegmentation;

pub(super) const COLOR: u32 = 1 << 29;
pub(super) const SKEW: u32 = 1 << 30;

fn presentation(s: &str) -> bool {
    let Some(c) = s.chars().next() else {
        return false;
    };
    use EmojiStatus::*;
    match c.emoji_status() {
        EmojiPresentation
        | EmojiPresentationAndModifierBase
        | EmojiPresentationAndEmojiComponent
        | EmojiPresentationAndModifierAndEmojiComponent => true,
        EmojiOther | EmojiModifierBase | EmojiOtherAndEmojiComponent => {
            s.contains('\u{fe0f}')
                || s.chars().skip(1).any(|p| {
                    matches!(
                        p.emoji_status(),
                        EmojiPresentationAndModifierAndEmojiComponent
                    )
                })
        }
        _ => false,
    }
}

/// Preserve clusters (modifiers, regional pairs, keycaps and ZWJ
/// sequences), and keep surrounding text together for kerning.
pub(super) fn split(
    text: &str,
    reverse: bool,
    mut visit: impl FnMut(&str, bool) -> Option<()>,
) -> Option<()> {
    if reverse {
        let mut end = text.len();
        for (i, s) in text.grapheme_indices(true).rev() {
            if presentation(s) {
                if i + s.len() < end {
                    visit(&text[i + s.len()..end], false)?;
                }
                visit(s, true)?;
                end = i;
            }
        }
        if end != 0 {
            visit(&text[..end], false)?;
        }
    } else {
        let mut begin = 0;
        for (i, s) in text.grapheme_indices(true) {
            if presentation(s) {
                if i > begin {
                    visit(&text[begin..i], false)?;
                }
                visit(s, true)?;
                begin = i + s.len();
            }
        }
        if begin < text.len() {
            visit(&text[begin..], false)?;
        }
    }
    Some(())
}

pub(super) struct Strike {
    pub bounds: Box,
    pub advance: f64,
    pub em: f64,
}
pub(super) fn strike(size: f64, skew: bool) -> Option<Strike> {
    let sx = type_pixels(size, 0);
    if !(1.0..=16384.).contains(&sx) {
        return None;
    }
    let px = if super::spans::large_strike(sx, skew) {
        64.
    } else {
        sx
    };
    // At small sizes the bitmap is oversize to keep its details
    // readable. The baseline moves back toward 1/8 em between strikes.
    let (width, bottom) = if px <= 16. {
        (px * 1.25, px / 4.)
    } else if px < 24. {
        (px * 0.5 + 12., 6. - px / 8.)
    } else {
        (px, px / 8.)
    };
    // The full-size strike extends just beyond the integer box. Its
    // fractional advance is rounded independently of the one-pixel pad.
    let right = if px >= 24. { width + 0.0001 } else { width };
    // The raster backend stores origin and extent as floats before
    // deriving the opposite edge. Preserve its rounding at exact strikes.
    let top = f64::from((right - bottom) as f32);
    let extent = f64::from(right as f32) - top;
    let q = if skew { 0.25 } else { 0. };
    let bounds = Box {
        min_x: (-q * bottom).floor() - 1.,
        max_x: (right + q * top).ceil() + 1.,
        min_y: -extent.ceil() - 1.,
        max_y: top.ceil() + 1.,
        offset: 0.,
    };
    Some(Strike {
        bounds,
        advance: width.round() / px,
        em: px,
    })
}

// Keep the visual order produced by the paragraph shaper, including
// mixed LTR/RTL runs. Byte ranges refer to the unmodified UTF-8 input of
// the current measurement. The caller copies any runs before re-entry.
#[derive(Default)]
struct Fragments {
    parts: Vec<[f64; 4]>,
    colored: bool,
    overflow: bool,
}
thread_local! {static PARTS: std::cell::RefCell<Fragments>=Default::default();}
pub(super) fn begin() {
    PARTS.with_borrow_mut(|out| {
        out.parts.clear();
        out.colored = false;
        out.overflow = false;
    });
}
pub(super) fn fragment(text: &str, s: &str, x: f64, color: bool, rtl: bool) {
    PARTS.with_borrow_mut(|out| {
        let start = (s.as_ptr() as usize).wrapping_sub(text.as_ptr() as usize);
        if out.parts.len() >= 1024 || start > text.len() || s.len() > text.len() - start {
            out.overflow = true;
            return;
        }
        let flags = u8::from(color) | (u8::from(rtl) << 1);
        out.parts
            .push([start as f64, s.len() as f64, x, f64::from(flags)]);
        out.colored |= color;
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn color_count() -> usize {
    PARTS.with_borrow(|out| {
        if out.colored && !out.overflow {
            out.parts.len()
        } else {
            0
        }
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn color_fragments() -> *const f64 {
    PARTS.with_borrow(|out| out.parts.as_ptr().cast())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn selectors_and_joined_pictures_consume_a_single_stop() {
        for reverse in [false, true] {
            let mut out = Vec::new();
            split(
                "AV🇫🇷👩🏼‍💻!☀️☀#️⃣👨‍👨‍👧‍👦",
                reverse,
                |word, picture| {
                    out.push((word.to_string(), picture));
                    Some(())
                },
            )
            .unwrap();
            if reverse {
                out.reverse();
            }
            assert_eq!(
                out.iter()
                    .map(|(s, p)| (s.as_str(), *p))
                    .collect::<Vec<_>>(),
                [
                    ("AV", false),
                    ("🇫🇷", true),
                    ("👩🏼‍💻", true),
                    ("!", false),
                    ("☀️", true),
                    ("☀", false),
                    ("#️⃣", true),
                    ("👨‍👨‍👧‍👦", true)
                ]
            );
        }
    }
    #[test]
    fn small_bitmap_advance_and_skewed_edges() {
        for (size, w) in [
            (8., 10.),
            (13., 16.),
            (18., 21.),
            (20., 22.),
            (24., 24.),
            (38., 38.),
        ] {
            let s = strike(size, false).unwrap();
            assert_eq!(s.advance, w / s.em);
        }
        let b = strike(38., true).unwrap().bounds;
        assert_eq!([b.min_x, b.max_x, b.min_y, b.max_y], [-3., 48., -6., 35.]);
        assert!(strike(f64::NAN, false).is_none());
    }
}
