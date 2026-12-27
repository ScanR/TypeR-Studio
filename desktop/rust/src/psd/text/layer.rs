//! Interpret the named engine data of one type layer. A character
//! range is measured in UTF-16 units, including Photoshop's final return.
//! This reader consumes only attributes needed by a text or font scan.
use super::tree::{self, Node};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};

const JUSTIFY: [&str; 7] = [
    "left",
    "right",
    "center",
    "justify-left",
    "justify-right",
    "justify-center",
    "justify-all",
];
const PARAGRAPH: &[&str] = &[
    "Justification",
    "FirstLineIndent",
    "StartIndent",
    "EndIndent",
    "SpaceBefore",
    "SpaceAfter",
    "AutoHyphenate",
    "HyphenatedWordSize",
    "PreHyphen",
    "PostHyphen",
    "ConsecutiveHyphens",
    "Zone",
    "WordSpacing",
    "LetterSpacing",
    "GlyphSpacing",
    "AutoLeading",
    "LeadingType",
    "Hanging",
    "Burasagari",
    "KinsokuOrder",
    "EveryLineComposer",
];
const STYLE: &[&str] = &[
    "Font",
    "FontSize",
    "FauxBold",
    "FauxItalic",
    "AutoLeading",
    "Leading",
    "HorizontalScale",
    "VerticalScale",
    "Tracking",
    "AutoKerning",
    "Kerning",
    "BaselineShift",
    "FontCaps",
    "FontBaseline",
    "Underline",
    "Strikethrough",
    "Ligatures",
    "DLigatures",
    "BaselineDirection",
    "Tsume",
    "StyleRunAlignment",
    "Language",
    "NoBreak",
    "FillColor",
    "StrokeColor",
    "FillFlag",
    "StrokeFlag",
    "FillFirst",
    "YUnderline",
    "OutlineWidth",
    "CharacterDirection",
    "HindiNumbers",
    "Kashida",
    "DiacriticPos",
];

fn values(n: &Node<'_>) -> Result<Vec<f64>> {
    let list = n.list().context("Expected text vector")?;
    ensure!(list.len() <= 16, "Text vector too long");
    list.iter()
        .map(|entry| {
            entry
                .scalar()
                .and_then(|v| v.as_f64())
                .context("Non-numeric text vector")
        })
        .collect()
}
fn color(n: &Node<'_>) -> Result<Value> {
    let v = values(n.field("Values").context("Missing text color")?)?;
    let c = |i: usize| v[i] * 255.;
    Ok(match n.field("Type").and_then(|n| n.index(&[])) {
        Some(0) if v.len() >= 2 => json!({"k":c(1)}),
        Some(1) if v.len() >= 4 => {
            let mut rgb = json!({"r":c(1),"g":c(2),"b":c(3)});
            if v[0] != 1. {
                rgb["a"] = c(0).into();
            }
            rgb
        }
        Some(2) if v.len() >= 5 => json!({"c":c(1),"m":c(2),"y":c(3),"k":c(4)}),
        _ => bail!("Unsupported text color"),
    })
}

fn decode(properties: &Node<'_>, fields: &[&str], fonts: &[Value]) -> Result<Value> {
    let mut style = json!({});
    for &name in fields {
        let Some(field) = properties.field(name) else {
            continue;
        };
        let value = match name {
            "Justification" => Value::from(
                field
                    .index(&[])
                    .and_then(|i| JUSTIFY.get(i))
                    .copied()
                    .unwrap_or("left"),
            ),
            "Font" => {
                let Some(font) = field.index(&[]).and_then(|i| fonts.get(i)) else {
                    continue;
                };
                font.clone()
            }
            "FillColor" | "StrokeColor" => color(field)?,
            "WordSpacing" | "LetterSpacing" | "GlyphSpacing" => Value::from(values(field)?),
            _ => field.scalar().context("Non-scalar text style")?,
        };
        let mut key = name.to_owned();
        key[..1].make_ascii_lowercase();
        style[key] = value;
    }
    Ok(style)
}

// ag-psd moves identical properties to the layer's base style. Keeping
// run boundaries for any differing property also preserves the positions
// of explicit pair adjustments and separately formatted paragraphs.
fn split_common(runs: &mut Vec<Value>) -> Value {
    let Some(first) = runs.first() else {
        return json!({});
    };
    let mut common = first["style"].clone();
    if let Some(keys) = common.as_object_mut() {
        keys.retain(|name, v| runs.iter().all(|r| r["style"].get(name) == Some(v)));
        let mut any = false;
        for run in runs.iter_mut() {
            if let Some(values) = run["style"].as_object_mut() {
                for name in keys.keys() {
                    values.remove(name);
                }
                any |= !values.is_empty();
            }
        }
        if !any {
            runs.clear();
        }
    }
    common
}

struct Fonts {
    list: Vec<Value>,
    default: usize,
}
impl Fonts {
    fn new(resources: &Node<'_>) -> Result<Self> {
        let records = resources
            .field("FontSet")
            .and_then(Node::list)
            .context("Missing font table")?;
        ensure!(records.len() <= 16_384, "Too many font records");
        let mut list = Vec::with_capacity(records.len());
        for font in records {
            let name = font
                .field("Name")
                .context("Invalid font record")?
                .string(&[]);
            ensure!(name.len() <= 2048, "Excessive font name");
            let mut entry = json!({"name":name});
            for (key, tag) in [
                ("script", "Script"),
                ("type", "FontType"),
                ("synthetic", "Synthetic"),
            ] {
                if let Some(v) = font.field(tag).and_then(Node::scalar) {
                    entry[key] = v;
                }
            }
            list.push(entry);
        }
        let normal = resources
            .field("TheNormalStyleSheet")
            .and_then(|n| n.index(&[]))
            .unwrap_or(0);
        let default = resources
            .field("StyleSheetSet")
            .and_then(Node::list)
            .and_then(|records| records.get(normal))
            .and_then(|record| record.path(&["StyleSheetData", "Font"]))
            .and_then(|n| n.index(&[]))
            .filter(|&i| i < list.len())
            .unwrap_or(0);
        Ok(Self { list, default })
    }

    fn decode_runs(
        &self,
        engine: &Node<'_>,
        paragraph: bool,
        trailing: bool,
        out: &mut Value,
    ) -> Result<()> {
        let (source, path, keys, base, overrides) = if paragraph {
            (
                "ParagraphRun",
                ["ParagraphSheet", "Properties"],
                PARAGRAPH,
                "paragraphStyle",
                "paragraphStyleRuns",
            )
        } else {
            (
                "StyleRun",
                ["StyleSheet", "StyleSheetData"],
                STYLE,
                "style",
                "styleRuns",
            )
        };
        let table = engine.field(source).context("Missing type runs")?;
        let records = table
            .field("RunArray")
            .and_then(Node::list)
            .context("Missing runs")?;
        let lengths = table
            .field("RunLengthArray")
            .and_then(Node::list)
            .context("Missing run lengths")?;
        ensure!(
            records.len() == lengths.len() && records.len() <= 16_384,
            "Inconsistent text runs"
        );
        let mut runs = Vec::with_capacity(records.len());
        for (i, (record, length)) in records.iter().zip(lengths).enumerate() {
            let mut length = length.index(&[]).context("Non-integer run length")?;
            ensure!(length <= tree::MAX_BYTES, "Text run too long");
            if trailing && i + 1 == records.len() {
                length = length.checked_sub(1).context("Missing return")?;
                if length == 0 && (!paragraph || records.len() == 1) {
                    continue;
                }
            }
            let properties = record.path(&path).context("Missing style")?;
            let mut style = decode(properties, keys, &self.list)?;
            if !paragraph
                && style.get("font").is_none()
                && let Some(font) = self.list.get(self.default)
            {
                style["font"] = font.clone();
            }
            runs.push(json!({"length":length,"style":style}));
        }
        out[base] = split_common(&mut runs);
        if !runs.is_empty() {
            out[overrides] = Value::Array(runs);
        }
        Ok(())
    }
}
pub(super) fn apply(out: &mut Value, data: &[u8]) -> Result<()> {
    let root = tree::layer(data)?;
    let engine = root
        .field("EngineDict")
        .context("Missing engine dictionary")?;
    let resources = root
        .field("ResourceDict")
        .context("Missing resource table")?;
    let fonts = Fonts::new(resources)?;
    let mut text = engine
        .path(&["Editor", "Text"])
        .context("Missing engine text")?
        .string(&[])
        .replace('\r', "\n");
    let trailing = text.ends_with('\n');
    if trailing {
        text.pop();
    }
    out["text"] = Value::String(text);
    if let Some(shape) = engine
        .path(&["Rendered", "Shapes", "Children"])
        .and_then(|v| v.at(&[0]))
        .and_then(|v| v.path(&["Cookie", "Photoshop"]))
    {
        let boxed = shape.field("ShapeType").and_then(|n| n.index(&[])) == Some(1);
        out["shapeType"] = Value::from(if boxed { "box" } else { "point" });
        if let Some(bounds) = shape.field("BoxBounds") {
            let area = values(bounds)?;
            ensure!(area.len() == 4, "Incomplete text frame");
            out["boxBounds"] = Value::from(area);
        }
    }
    fonts.decode_runs(engine, true, trailing, out)?;
    fonts.decode_runs(engine, false, trailing, out)?;
    Ok(())
}
