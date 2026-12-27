//! Flatten InDesign stories without expanding per-character style lists.
//! Native and WebAssembly layout share the automatic upright-pair rule.
use super::{
    ITEM_LIMIT, child,
    styles::{Cascade, Catalog, Color, Props},
    text,
};
use anyhow::{Result, ensure};
use roxmltree::Node;
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Serialize)]
pub(super) struct Story {
    text: String,
    pub ranges: Vec<Span>,
    paragraph: Value,
    stroke: Option<Stroke>,
    vertical: bool,
}
#[derive(Serialize)]
pub(super) struct Span {
    from: usize,
    to: usize,
    style: usize,
}
#[derive(Serialize)]
struct Stroke {
    color: Color,
    weight: f64,
}
struct Part {
    start: usize,
    end: usize,
    style: usize,
    cross: Option<usize>,
    upright: bool,
}
/// Many frames use the same few paragraph and character styles. Send a
/// single indexed set without coalescing intentionally separate ranges.
#[derive(Default)]
pub(super) struct Styles(HashMap<Value, usize>);
impl Styles {
    fn add(&mut self, style: Value) -> Result<usize> {
        let id = self.0.len();
        ensure!(id < 24576, "Too many distinct styles");
        Ok(*self.0.entry(style).or_insert(id))
    }
    pub fn into_vec(self) -> Vec<Value> {
        let mut list = vec![Value::Null; self.0.len()];
        for (style, i) in self.0 {
            list[i] = style;
        }
        list
    }
}
fn style(c: &Catalog, props: &Cascade<'_>) -> Result<(Value, Color)> {
    let get = |key| props.value(key);
    let listed = get("AppliedFont");
    let variant = get("FontStyle");
    ensure!(
        listed.len() + variant.len() <= 1024,
        "Excessive IDML font name"
    );
    let family = listed.strip_prefix("$ID/").unwrap_or(listed);
    let name = variant.strip_prefix("$ID/").unwrap_or(variant);
    let ps = c.fonts.get(&(family.into(), name.into()));
    let size = props.number("PointSize");
    let leading = props.number("Leading");
    let raised = get("Position");
    let color = c
        .color(get("FillColor"), Some(props.number("FillTint")))
        .unwrap_or_default();
    let mut result = json!({
        "fontPostScriptName":ps,
        "fontName":family,
        "fontStyleName":name,
        "size":size,
        "impliedFontSize":size,
        "autoLeading":leading<=0.,
        "tracking":props.number("Tracking"),
        "horizontalScale":props.fallback("HorizontalScale",100.),
        "verticalScale":props.fallback("VerticalScale",100.),
        "syntheticBold":false,
        "syntheticItalic":props.number("Skew")>0.,
        "fontCaps":match get("Capitalization"){
            "AllCaps"=>"allCaps","SmallCaps"|"CapToSmallCap"=>"smallCaps",_=>"normal"
        },
        "baselineShift":props.number("BaselineShift"),
        "baseline":if raised.contains("Superscript"){"superScript"}else if raised.contains("Subscript"){"subScript"}else{"normal"},
        "underline":if get("Underline")=="true"{"underlineOnLeftInVertical"}else{"underlineOff"},
        "strikethrough":if get("StrikeThru")=="true"{"xHeightStrikethroughOn"}else{"strikethroughOff"},
        "ligature":get("Ligatures")!="false","altligature":false,"color":color
    });
    if leading > 0. {
        result["leading"] = leading.into();
    }
    if get("KerningMethod").contains("Manual") || get("KerningMethod").contains("None") {
        result["autoKern"] = "manual".into();
    }
    Ok((result, color))
}

#[derive(Default)]
struct Builder {
    vertical: bool,
    first: Option<usize>,
    props: Vec<Props>,
    stroke: Option<Stroke>,
    parts: Vec<Part>,
    units: Vec<u16>,
    styles: Vec<Value>,
    seen: HashMap<(usize, usize), Choice>,
    shared: HashMap<String, usize>,
}
#[derive(Clone, Copy)]
struct Choice {
    style: usize,
    upright: bool,
    together: bool,
    stroke: Option<(Color, f64)>,
}
impl Builder {
    fn choice(&mut self, c: &Catalog, ps: usize, cs: usize) -> Result<Choice> {
        if let Some(&known) = self.seen.get(&(ps, cs)) {
            return Ok(known);
        }
        let props = c.text(&self.props[ps], &self.props[cs]);
        let stroke = props.number("StrokeWeight");
        let outline = c
            .color(props.value("StrokeColor"), Some(props.number("StrokeTint")))
            .filter(|_| stroke > 0.);
        ensure!(self.styles.len() < 16384, "Large IDML style table");
        let (mut value, color) = style(c, &props)?;
        if outline == Some(color) {
            value["syntheticBold"] = true.into();
        }
        let slot = self.styles.len();
        let style = if self.vertical {
            *self.shared.entry(value.to_string()).or_insert(slot)
        } else {
            slot
        };
        if style == slot {
            self.styles.push(value);
        }
        let result = Choice {
            style,
            upright: props.value("RotateSingleByteCharacters") == "true",
            together: props.value("Tatechuyoko") == "true" && cs != 0,
            stroke: outline.filter(|&o| o != color).map(|o| (o, stroke)),
        };
        self.seen.insert((ps, cs), result);
        Ok(result)
    }
    fn add(&mut self, c: &Catalog, raw: &str, ps: usize, cs: usize) -> Result<()> {
        let start = self.units.len();
        let mut ink = false;
        for v in raw.chars() {
            let ch = match v {
                '\u{feff}' | '\u{ad}' | '\u{200b}' => continue,
                '\u{2028}' | '\u{2029}' | '\n' => '\r',
                '\t' => ' ',
                _ => v,
            };
            ink |= !ch.is_whitespace() || ch == '\u{85}';
            self.units.extend_from_slice(ch.encode_utf16(&mut [0; 2]));
        }
        let end = self.units.len();
        if start == end {
            return Ok(());
        }
        ensure!(
            end <= 4 << 20 && self.parts.len() < ITEM_LIMIT,
            "IDML story too long"
        );
        let choice = self.choice(c, ps, cs)?;
        if ink
            && self.stroke.is_none()
            && let Some((color, weight)) = choice.stroke
        {
            self.stroke = Some(Stroke { color, weight });
        }
        let cross = (self.vertical && choice.together).then_some(cs);
        if let Some(last) = self.parts.last_mut()
            && last.style == choice.style
            && last.cross == cross
            && (!self.vertical || last.upright == choice.upright)
        {
            last.end = end;
        } else {
            self.parts.push(Part {
                start,
                end,
                style: choice.style,
                cross,
                upright: choice.upright,
            });
        }
        Ok(())
    }
    fn visit(
        &mut self,
        c: &Catalog,
        parent: Node<'_, '_>,
        ps: usize,
        cs: usize,
        depth: usize,
    ) -> Result<()> {
        ensure!(depth < 96, "Deep IDML change history");
        for node in parent.children().filter(Node::is_element) {
            match node.tag_name().name() {
                "ParagraphStyleRange" | "CharacterStyleRange" => {
                    let id = self.props.len();
                    ensure!(id < ITEM_LIMIT, "Too many IDML styles");
                    self.props.push(Props::from(node));
                    if node.has_tag_name("ParagraphStyleRange") {
                        self.first.get_or_insert(id);
                        self.visit(c, node, id, 0, depth + 1)?;
                    } else {
                        self.visit(c, node, ps, id, depth + 1)?;
                    }
                }
                "Content" => self.add(c, &text(node), ps, cs)?,
                "Br" => self.add(c, "\r", ps, cs)?,
                "TextVariableInstance" => {
                    self.add(c, node.attribute("ResultText").unwrap_or(""), ps, cs)?
                }
                "Change" if node.attribute("ChangeType") == Some("DeletedText") => {}
                "Properties" | "Note" | "Footnote" | "Endnote" | "EndnoteRange" | "Table"
                | "Rectangle" | "Oval" | "Polygon" | "GraphicLine" | "TextFrame" | "Group"
                | "Button" | "HiddenText" => {}
                _ => self.visit(c, node, ps, cs, depth + 1)?,
            }
        }
        Ok(())
    }
    // Compute pair candidates on full upright runs. Adjacent runs can
    // have explicit tate-chu-yoko on some digits and none on others.
    fn pairs(&self) -> HashSet<usize> {
        let mut out = HashSet::new();
        if !self.vertical || !self.parts.iter().any(|p| p.cross.is_some() && p.upright) {
            return out;
        }
        let mut buf = Vec::new();
        let mut j = 0;
        while j < self.parts.len() {
            let first = &self.parts[j];
            j += 1;
            if !first.upright {
                continue;
            }
            while j < self.parts.len()
                && self.parts[j].style == first.style
                && self.parts[j].upright
            {
                j += 1;
            }
            let end = self.parts[j - 1].end.min(self.units.len());
            if first.start >= end {
                break;
            }
            typer_layout::column_pairs(&self.units[first.start..end], &mut buf);
            out.extend(buf.iter().map(|&i| first.start + i as usize));
        }
        out
    }
    fn ranges(&self, table: &mut Styles) -> Result<Vec<Span>> {
        let pairs = self.pairs();
        let mut ranges: Vec<Span> = vec![];
        let mut last_key = None;
        let mut emit = |from: usize, to: usize, index: usize, way: &'static str| -> Result<()> {
            if to <= from {
                return Ok(());
            }
            if let Some(prev) = ranges.last_mut()
                && last_key == Some((index, way))
            {
                prev.to = to;
                return Ok(());
            }
            ensure!(ranges.len() < ITEM_LIMIT, "Too many vertical runs");
            let mut style = self.styles[index].clone();
            if !way.is_empty() {
                style["baselineDirection"] = way.into();
            }
            ranges.push(Span {
                from,
                to,
                style: table.add(style)?,
            });
            last_key = Some((index, way));
            Ok(())
        };
        for part in &self.parts {
            let end = part.end.min(self.units.len());
            let mut at = part.start;
            if end <= at {
                break;
            }
            if part.cross.is_some() && part.upright {
                for i in part.start..=end {
                    if i == end || self.units[i] == 13 {
                        let way = if i - at == 2 && pairs.contains(&at) {
                            ""
                        } else {
                            "cross"
                        };
                        emit(at, i, part.style, way)?;
                        if i < end {
                            emit(i, i + 1, part.style, "cross")?;
                        }
                        at = i + 1;
                    }
                }
            } else {
                let way = if part.cross.is_some() {
                    "cross"
                } else if self.vertical && !part.upright {
                    "rotated"
                } else {
                    ""
                };
                emit(at, end, part.style, way)?;
            }
        }
        Ok(ranges)
    }
}
pub(super) fn parse(node: Node<'_, '_>, c: &Catalog, table: &mut Styles) -> Result<Story> {
    let pref = child(node, "StoryPreference");
    let vertical = pref.and_then(|n| n.attribute("StoryOrientation")) == Some("Vertical");
    let mut b = Builder {
        vertical,
        props: vec![Props::default()],
        ..Builder::default()
    };
    b.visit(c, node, 0, 0, 0)?;
    while b.units.last() == Some(&13) {
        b.units.pop();
    }
    let mut ranges = b.ranges(table)?;
    let ps = c.text(&b.props[b.first.unwrap_or(0)], &b.props[0]);
    if ranges.is_empty() {
        ranges.push(Span {
            from: 0,
            to: 0,
            style: table.add(style(c, &ps)?.0)?,
        });
    }
    let mut paragraph = json!({
        "alignment":match ps.value("Justification"){
            "CenterAlign"|"CenterJustified"|"FullyJustified"=>"center",
            "RightAlign"|"RightJustified"|"AwayFromBindingSide"=>"right",
            _=>"left"
        },
        "autoLeadingPercentage":ps.fallback("AutoLeading",120.)/100.
    });
    if pref.and_then(|n| n.attribute("OpticalMarginAlignment")) == Some("true") {
        paragraph["hangingRoman"] = true.into();
    }
    Ok(Story {
        text: String::from_utf16(&b.units)?,
        ranges,
        paragraph,
        stroke: b.stroke,
        vertical,
    })
}
