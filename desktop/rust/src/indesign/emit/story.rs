//! Paragraphs are made of the laid-out lines. U+2028 preserves explicit
//! line wrapping in a single InDesign paragraph. Adjacent spans coalesce
//! only when they refer to the same style handle.
use super::{
    Context, HEAD, Layer, PACKAGE, Result, Value, ensure,
    format::{Color, attr, entry, nonzero, number as num, quote},
    resources::{Face, Resources},
};
use std::fmt::Write as _;

const SOFT: char = '\u{2028}';
struct Run {
    text: String,
    style: usize,
    cross: bool,
}
#[derive(Default)]
struct Lines {
    runs: Vec<Run>,
    pairs: Vec<u32>,
    units: Vec<u16>,
}
impl Lines {
    fn push(&mut self, style: usize, text: &str, cross: bool) {
        if let Some(last) = self.runs.last_mut()
            && last.style == style
            && !last.cross
            && !cross
            && !last.text.ends_with(SOFT)
        {
            last.text.push_str(text);
        } else {
            self.runs.push(Run {
                text: text.into(),
                style,
                cross,
            });
        }
    }
    fn column(&mut self, text: &str, style: usize, direction: Option<&str>) -> Result<()> {
        match direction {
            Some("cross") => self.push(style, text, !text.contains('\t')),
            Some("rotated") => self.push(style, text, false),
            _ => {
                self.units.clear();
                self.units.extend(text.encode_utf16());
                typer_layout::column_pairs(&self.units, &mut self.pairs);
                if self.pairs.is_empty() {
                    self.push(style, text, false);
                    return Ok(());
                }
                let mut from = 0;
                for i in 0..self.pairs.len() {
                    let at = self.pairs[i] as usize;
                    if from < at {
                        self.push(style, &String::from_utf16(&self.units[from..at])?, false);
                    }
                    self.push(style, &String::from_utf16(&self.units[at..at + 2])?, true);
                    from = at + 2;
                }
                if from < self.units.len() {
                    self.push(style, &String::from_utf16(&self.units[from..])?, false);
                }
            }
        }
        Ok(())
    }
    fn gather(layer: &Layer) -> Result<Self> {
        let mut lines = Self::default();
        for (i, line) in layer.lines.iter().enumerate() {
            if i > 0 {
                match lines.runs.last_mut() {
                    Some(run) if !run.cross => run.text.push(SOFT),
                    last => {
                        let style = last.map_or(0, |r| r.style);
                        lines.runs.push(Run {
                            text: SOFT.into(),
                            style,
                            cross: false,
                        });
                    }
                }
            }
            for (text, style) in line {
                let face = layer.styles.get(*style).context("IDML style not found")?;
                if layer.geometry.vertical {
                    lines.column(text, *style, face.data["baselineDirection"].as_str())?;
                } else {
                    lines.push(*style, text, false);
                }
                ensure!(lines.runs.len() <= 65_536, "Too many IDML runs");
            }
        }
        if lines.runs.is_empty() {
            lines.push(0, "", false);
        }
        Ok(lines)
    }
    fn upright(&self, styles: &[Face]) -> bool {
        let mut totals = [0usize; 2];
        for run in self.runs.iter().filter(|r| !r.cross) {
            let sideways = styles[run.style].data["baselineDirection"] == "rotated";
            let latin = run
                .text
                .chars()
                .filter(|&ch| ch > ' ' && ch < '\u{2000}')
                .count();
            totals[usize::from(sideways)] += latin * 1000 + run.text.encode_utf16().count();
        }
        totals[0] >= totals[1]
    }
}
fn enabled(value: &Value, off: &str) -> bool {
    match value {
        Value::Bool(v) => *v,
        Value::Null => false,
        Value::String(s) => !s.is_empty() && s != off,
        Value::Number(n) => n.as_f64() != Some(0.),
        _ => true,
    }
}
fn attributes(assets: &mut Resources, face: &Face, extra: f64) -> Result<(String, String)> {
    assets.register(face)?;
    let d = &face.data;
    let color = assets.swatch(Color::from(&d["color"])?)?;
    let size = nonzero(entry(d, "impliedFontSize"), nonzero(entry(d, "size"), 12.));
    let family = quote(&face.family, false);
    let weight = attr(&face.weight);
    let tracking = num(entry(d, "tracking"));
    let horizontal = num(nonzero(entry(d, "horizontalScale"), 100.));
    let vertical = num(nonzero(entry(d, "verticalScale"), 100.));
    let shift = num(entry(
        d,
        if d.get("impliedBaselineShift").is_some() {
            "impliedBaselineShift"
        } else {
            "baselineShift"
        },
    ));
    let caps = match d["fontCaps"].as_str() {
        Some("allCaps") => "AllCaps",
        Some("smallCaps") => "SmallCaps",
        _ => "Normal",
    };
    let position = match d["baseline"].as_str() {
        Some("superScript") => "Superscript",
        Some("subScript") => "Subscript",
        _ => "Normal",
    };
    let under = enabled(&d["underline"], "underlineOff");
    let strike = enabled(&d["strikethrough"], "strikethroughOff");
    let liga = d["ligature"] != false;
    let kern = if d["autoKern"] == "manual" {
        "Manual"
    } else {
        "Metric"
    };
    let skew = if d["syntheticItalic"] == true { 12 } else { 0 };
    let bold = d["syntheticBold"] == true;
    let stroke = if bold { color } else { "Swatch/None" };
    let width = if bold {
        num(size
            * if d["extraBold"] == true {
                extra.max(0.025)
            } else {
                0.025
            })
    } else {
        "0".into()
    };
    let leading = if d["autoLeading"] == false && entry(d, "leading") > 0. {
        format!(
            r#"<Leading type="unit">{}</Leading>"#,
            num(entry(d, "leading"))
        )
    } else {
        r#"<Leading type="enumeration">Auto</Leading>"#.into()
    };
    let size = num(size);
    Ok((
        format!(
            r#"<CharacterStyleRange AppliedCharacterStyle="CharacterStyle/$ID/[No character style]" FontStyle="{weight}" PointSize="{size}" Tracking="{tracking}" HorizontalScale="{horizontal}" VerticalScale="{vertical}" BaselineShift="{shift}" Capitalization="{caps}" Position="{position}" Underline="{under}" StrikeThru="{strike}" Ligatures="{liga}" KerningMethod="$ID/{kern}" FillColor="{color}" FillTint="-1" Skew="{skew}" StrokeColor="{stroke}" StrokeWeight="{width}""#
        ),
        format!(
            r#"<Properties><AppliedFont type="string">{family}</AppliedFont>{leading}</Properties><Content>"#
        ),
    ))
}
pub(super) fn write_story(
    assets: &mut Resources,
    layer: &Layer,
    name: &str,
    version: &str,
    extra: f64,
    limit: usize,
) -> Result<String> {
    ensure!(!layer.styles.is_empty(), "Missing story style");
    let vertical = layer.geometry.vertical;
    let orient = if vertical { "Vertical" } else { "Horizontal" };
    let hangs = layer.paragraph["hangingRoman"] == true;
    let mut out = format!(
        r#"{HEAD}<idPkg:Story xmlns:idPkg="{PACKAGE}" DOMVersion="{version}"><Story Self="{name}" UserText="true" IsEndnoteStory="false" AppliedTOCStyle="n" TrackChanges="false" StoryTitle="$ID/" AppliedNamedGrid="n"><StoryPreference OpticalMarginAlignment="{hangs}" OpticalMarginSize="12" FrameType="TextFrameType" StoryOrientation="{orient}" StoryDirection="LeftToRightDirection"/><InCopyExportOption IncludeGraphicProxies="true" IncludeAllResources="false"/>"#
    );
    content(
        &mut out,
        assets,
        layer,
        "ParagraphStyle/$ID/NormalParagraphStyle",
        extra,
        limit,
    )?;
    out.push_str("</Story></idPkg:Story>");
    Ok(out)
}

fn content(
    out: &mut String,
    assets: &mut Resources,
    layer: &Layer,
    base: &str,
    extra: f64,
    limit: usize,
) -> Result<()> {
    ensure!(!layer.styles.is_empty(), "Missing story style");
    let vertical = layer.geometry.vertical;
    let base = attr(base);
    let lines = Lines::gather(layer)?;
    let align = match layer.paragraph["alignment"].as_str() {
        Some("left") => "LeftAlign",
        Some("right") => "RightAlign",
        _ => "CenterAlign",
    };
    let leading = num(nonzero(entry(&layer.paragraph, "autoLeadingPercentage"), 1.2) * 100.);
    write!(
        out,
        r#"<ParagraphStyleRange AppliedParagraphStyle="{base}" Justification="{align}" AutoLeading="{leading}" LeftIndent="0" RightIndent="0" FirstLineIndent="0" SpaceBefore="0" SpaceAfter="0" Hyphenation="false""#
    )?;
    if vertical {
        let upright = lines.upright(&layer.styles);
        write!(
            out,
            r#" Composer="HL Composer J" LeadingModel="LeadingModelRoman" CharacterAlignment="AlignBaseline" GridAlignment="None" RotateSingleByteCharacters="{upright}" AutoTcy="0"><Properties><Mojikumi type="enumeration">Nothing</Mojikumi><KinsokuSet type="enumeration">Nothing</KinsokuSet></Properties>"#
        )?;
    } else {
        out.push('>');
    }
    let mut cache = vec![None; layer.styles.len()];
    for run in lines.runs {
        let index = run.style;
        if cache[index].is_none() {
            cache[index] = Some(attributes(assets, &layer.styles[index], extra)?);
        }
        let (start, end) = cache[index].as_ref().context("IDML style")?;
        out.push_str(start);
        if vertical {
            write!(out, r#" Tatechuyoko="{}""#, run.cross)?;
        }
        out.push('>');
        out.push_str(end);
        out.push_str(&quote(&run.text, false));
        out.push_str("</Content></CharacterStyleRange>");
        ensure!(out.len() <= limit, "IDML text exceeds archive budget");
    }
    out.push_str("</ParagraphStyleRange>");
    Ok(())
}
pub(super) fn amend(
    assets: &mut Resources,
    story: roxmltree::Node<'_, '_>,
    layer: &Layer,
    extra: f64,
    limit: usize,
) -> Result<String> {
    use super::xml::Changes;
    use crate::indesign::child;
    let mut edits = Changes::default();
    let hangs = layer.paragraph["hangingRoman"] == true;
    let vertical = layer.geometry.vertical;
    if let Some(pref) = child(story, "StoryPreference") {
        edits.attribute(
            pref,
            "OpticalMarginAlignment",
            if hangs { "true" } else { "false" },
        )?;
        if vertical || pref.attribute("StoryOrientation") == Some("Vertical") {
            edits.attribute(
                pref,
                "StoryOrientation",
                if vertical { "Vertical" } else { "Horizontal" },
            )?;
        }
    } else if vertical {
        let form = format!(
            r#"<StoryPreference OpticalMarginAlignment="{hangs}" StoryOrientation="Vertical"/>"#
        );
        if let Some(first) = story.first_element_child() {
            edits.insert(first.range().start, form);
        } else {
            edits.inside(story, form)?;
        }
    }
    let base = child(story, "ParagraphStyleRange")
        .and_then(|el| el.attribute("AppliedParagraphStyle"))
        .filter(|s| !s.is_empty())
        .unwrap_or("ParagraphStyle/$ID/NormalParagraphStyle");
    for el in story.children().filter(roxmltree::Node::is_element) {
        if !matches!(
            el.tag_name().name(),
            "StoryPreference" | "InCopyExportOption" | "Properties"
        ) {
            edits.remove(el);
        }
    }
    let mut xml = String::new();
    content(&mut xml, assets, layer, base, extra, limit)?;
    edits.inside(story, xml)?;
    edits.apply(story.document().input_text())
}
