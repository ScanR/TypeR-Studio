//! Generate one style sheet per distinct span. The number of sheets is
//! bounded by the layer's style changes, independently of dialogue length.
use super::format::{self, Style};
use super::tree::{self, quote};
use anyhow::{Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::Write;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
pub struct Additional(pub bool, pub bool, pub Option<u32>);

#[derive(Deserialize)]
pub struct Edit {
    pub prior: Option<usize>,
    pub way: Option<u32>,
    pub fallback: Additional,
    pub ranges: Vec<(usize, usize, Additional)>,
}
struct Part {
    start: usize,
    style: Style,
}

fn parts(text: &Value, len: usize) -> Option<Vec<Part>> {
    let mut base = json!({"kerning":0,"autoKerning":true,"fillColor":{"r":0,"g":0,"b":0}});
    if let Some(fields) = text["style"].as_object() {
        base.as_object_mut()?
            .extend(fields.iter().map(|(k, v)| (k.clone(), v.clone())));
    }
    let mut at = 0;
    let mut out = Vec::new();
    if let Some(runs) = text["styleRuns"].as_array() {
        for (i, run) in runs.iter().enumerate() {
            let mut n = usize::try_from(run["length"].as_u64()?).ok()?.min(len - at);
            if n == 0 {
                continue;
            }
            if len - at - n == 1 && i == runs.len() - 1 {
                n += 1;
            }
            let mut style = base.clone();
            if let Some(fields) = run["style"].as_object() {
                style
                    .as_object_mut()?
                    .extend(fields.iter().map(|(k, v)| (k.clone(), v.clone())));
            }
            out.push(Part {
                start: at,
                style: Style::from(&style)?,
            });
            at += n;
        }
    }
    if at < len {
        out.push(Part {
            start: at,
            style: Style::from(&base)?,
        });
    }
    Some(out)
}

fn settings(edit: &Edit, len: usize) -> Result<Vec<(usize, Additional)>> {
    // At overlaps the first original range wins. This also covers
    // imported layers whose range list is not in reading order.
    use std::collections::BTreeSet;
    ensure!(edit.ranges.len() <= 65_536, "Too many style boundaries");
    let last = len - 1;
    let mut events = vec![(0, false, usize::MAX)];
    for (i, &(start, end, _)) in edit.ranges.iter().enumerate() {
        if end > start && start < last {
            events.push((start, true, i));
            if end < last {
                events.push((end, false, i));
            }
        }
    }
    events.sort_unstable();
    let mut active = BTreeSet::new();
    let mut spans = Vec::new();
    let mut events = events.into_iter().peekable();
    while let Some((pos, enter, id)) = events.next() {
        if enter {
            active.insert(id);
        } else {
            active.remove(&id);
        }
        if events.peek().is_some_and(|e| e.0 == pos) {
            continue;
        }
        let value = active.first().map_or(edit.fallback, |&i| edit.ranges[i].2);
        if spans.last().is_none_or(|&(_, v)| v != value) {
            spans.push((pos, value));
        }
    }
    Ok(spans)
}

fn paragraphs(out: &mut Vec<u8>, text: &str, properties: &str) -> Result<()> {
    out.extend(b" /5 << /0 [");
    for line in text.split_terminator('\r') {
        out.extend(b" << /0 << /0 << /0 (\xfe\xff) /5 ");
        out.extend_from_slice(properties.as_bytes());
        write!(out, " /6 0 >> >> /1 {} >>", line.encode_utf16().count() + 1)?;
        ensure!(out.len() <= tree::MAX_BYTES, "Text has too many paragraphs");
    }
    out.extend(b" ] >>");
    Ok(())
}
fn pairs(out: &mut Vec<u8>, styles: &[Part], len: usize) -> Result<()> {
    if !styles.iter().skip(1).any(|p| p.style.kern != 0.) {
        return Ok(());
    }
    out.extend(b" /8 << /0 [");
    let mut at = 0usize;
    for part in styles.iter().skip(1).filter(|p| p.style.kern != 0.) {
        if part.start - 1 > at {
            write!(out, " << /0 << >> /1 {} >>", part.start - 1 - at)?;
        }
        write!(
            out,
            " << /0 << /0 {} >> /1 1 >>",
            format::whole(part.style.kern)
        )?;
        at = part.start;
    }
    write!(out, " << /0 << >> /1 {} >> ] >>", len - at)?;
    Ok(())
}

pub(super) struct Made {
    pub model: Vec<u8>,
    pub frame: Vec<u8>,
}
pub(super) fn model(
    edit: &Edit,
    text: &Value,
    fresh: bool,
    mut font: impl FnMut(&str) -> usize,
) -> Result<Option<Made>> {
    let Some(fields) = text.as_object() else {
        return Ok(None);
    };
    if fields.keys().any(|k| {
        !matches!(
            k.as_str(),
            "text"
                | "transform"
                | "antiAlias"
                | "shapeType"
                | "orientation"
                | "style"
                | "paragraphStyle"
                | "boxBounds"
                | "warp"
                | "styleRuns"
        )
    }) {
        return Ok(None);
    }
    let smoothing = match text["antiAlias"].as_str() {
        Some("none") => 0,
        Some("crisp") => 1,
        Some("strong") => 2,
        Some("smooth") => 3,
        Some("sharp") => 4,
        _ => return Ok(None),
    };
    let Some(frame) = format::frame(text, fresh) else {
        return Ok(None);
    };
    let Some(properties) = format::paragraph(&text["paragraphStyle"], edit.way) else {
        return Ok(None);
    };
    let mut value = text["text"]
        .as_str()
        .unwrap_or("")
        .replace("\r\n", "\r")
        .replace('\n', "\r");
    value.push('\r');
    ensure!(value.len() <= tree::MAX_BYTES / 2, "Oversized dialogue");
    let len = value.encode_utf16().count();
    let Some(styles) = parts(text, len) else {
        return Ok(None);
    };
    let spoken = settings(edit, len)?;
    let mut cuts = Vec::with_capacity((styles.len() + spoken.len()) * 2 + 1);
    for start in styles
        .iter()
        .map(|s| s.start)
        .chain(spoken.iter().map(|s| s.0))
    {
        if start > 0 {
            cuts.push(start - 1);
        }
        cuts.push(start);
    }
    cuts.push(len);
    cuts.sort_unstable();
    cuts.dedup();

    let mut out = Vec::with_capacity(value.len() * 2 + 512);
    out.extend(b"<< /0 ");
    quote(&mut out, &value);
    paragraphs(&mut out, &value, &properties)?;
    out.extend(b" /6 << /0 [");
    let mut sheet = String::new();
    let mut count = 0usize;
    let push = |out: &mut Vec<u8>, sheet: &str, count: usize| -> Result<()> {
        if count > 0 {
            out.extend(b" << /0 << /0 << /0 (\xfe\xff) /5 0 /6 ");
            write!(out, "{sheet} >> >> /1 {count} >>")?;
            ensure!(out.len() <= tree::MAX_BYTES, "Too many character styles");
        }
        Ok(())
    };
    for edge in cuts.windows(2) {
        let at = edge[0];
        let next = (at + 1).min(len - 1);
        let style_at = |pos| &styles[styles.partition_point(|p| p.start <= pos) - 1].style;
        let said_at = |pos| spoken[spoken.partition_point(|&(start, _)| start <= pos) - 1].1;
        let here = style_at(at);
        let Additional(_, contextual, language) = said_at(at);
        let pair = if !style_at(next).auto {
            0
        } else if said_at(next).0 {
            2
        } else {
            1
        };
        let current = here.sheet(font(&here.font), pair, contextual, language);
        if current != sheet {
            push(&mut out, &sheet, count)?;
            sheet = current;
            count = 0;
        }
        count += edge[1] - at;
    }
    push(&mut out, &sheet, count)?;
    out.extend(b" ] >>");
    pairs(&mut out, &styles, len)?;
    if smoothing != 3 {
        write!(out, " /10 << /0 {smoothing} /2 true >>")?;
    }
    out.extend(b" >>");
    Ok(Some(Made {
        model: out,
        frame: frame.into_bytes(),
    }))
}
