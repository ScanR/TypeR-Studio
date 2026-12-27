//! Create new IDML packages in one pass or write a revision of an
//! existing document, preserving member bytes outside the edited areas.
mod edit;
mod format;
mod frame;
mod xml;
pub use edit::update;
mod resources;
mod story;
use anyhow::{Context, Result, ensure};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use frame::{BoxSpec, Frame};
use resources::{Face, Resources};
use serde::Deserialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::fmt::Write as _;

const HEAD: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n";
const PACKAGE: &str = super::PACKAGING;
const LIMIT: usize = 160 << 20;
const MIMETYPE: &str = "application/vnd.adobe.indesign-idml-package";
#[derive(Deserialize)]
struct Layer {
    name: String,
    visible: bool,
    lines: Vec<Vec<(String, usize)>>,
    styles: Vec<Face>,
    geometry: BoxSpec,
    #[serde(default)]
    stroke: Value,
    paragraph: Value,
}
#[derive(Deserialize)]
struct Page {
    path: String,
    resolution: f64,
    embedded: bool,
    layers: Vec<Layer>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Target {
    extra_bold: f64,
    text_layer: String,
    next: usize,
    pages: Vec<Page>,
}
fn fill_art(source: &str, image: &[u8]) -> Result<String> {
    // Wrapped 76-column base64. Only the final chunk can be padded.
    let marker = "<![CDATA[]]>";
    let (before, after) = source.split_once(marker).context("IDML image slot")?;
    let mut out = String::with_capacity(source.len() + image.len().div_ceil(57) * 77);
    out.push_str(before);
    out.push_str("<![CDATA[");
    for (i, chunk) in image.chunks(57).enumerate() {
        if i != 0 {
            out.push('\n');
        }
        STANDARD.encode_string(chunk, &mut out);
    }
    out.push_str("]]>");
    out.push_str(after);
    Ok(out)
}

fn designmap(template: &str, entries: &[String]) -> Result<String> {
    if entries.is_empty() {
        return Ok(template.into());
    }
    let mut output = template.replacen(
        r#"StoryList="""#,
        &format!(r#"StoryList="{}""#, entries.join(" ")),
        1,
    );
    let at = output
        .rfind("<idPkg:Spread ")
        .context("No InDesign spreads")?;
    let end = at + output[at..].find("/>").context("Open IDML spread marker")? + 2;
    let mut links = String::new();
    for key in entries {
        write!(links, r#"<idPkg:Story src="Stories/Story_{key}.xml"/>"#)?;
    }
    output.insert_str(end, &links);
    Ok(output)
}
pub fn write<'a>(
    input: impl Iterator<Item = (&'a str, &'a [u8])>,
) -> Result<Vec<(String, Vec<u8>)>> {
    let mut parts = Vec::new();
    let mut images = Vec::new();
    let mut spec = None;
    let mut members = HashSet::new();
    for (name, body) in input {
        ensure!(members.insert(name), "Repeated page name");
        if name.starts_with("art/") {
            images.push(body);
        } else if name == "index.json" {
            spec = Some(body);
        } else {
            ensure!(
                name.ends_with(".xml") && !name.starts_with("Stories/") && name != "mimetype",
                "Unexpected IDML entry"
            );
            parts.push((name, std::str::from_utf8(body)?));
        }
    }
    let spec = spec.context("Missing IDML plan")?;
    ensure!(spec.len() <= 16 << 20, "Oversized IDML preview");
    let Target {
        pages,
        text_layer,
        extra_bold,
        mut next,
    } = serde_json::from_slice(spec)?;
    ensure!(
        next <= 1_000_000 && text_layer == "u200" && !pages.is_empty(),
        "Unexpected IDML template"
    );
    let source: BTreeMap<_, _> = parts.iter().copied().collect();
    let mut pictures = images.into_iter();
    let mut result = vec![("mimetype".into(), MIMETYPE.as_bytes().to_vec())];
    let mut stories = Vec::new();
    let mut spreads = BTreeMap::new();
    let mut keys = vec![];
    let mut assets = Resources::fresh();
    let mut used = 0;
    for page in pages {
        ensure!(
            page.path.starts_with("Spreads/")
                && page.resolution > 0.
                && page.resolution.is_finite(),
            "Invalid spread"
        );
        let body = source
            .get(page.path.as_str())
            .context("Missing XML spread")?;
        let source = if page.embedded {
            fill_art(body, pictures.next().context("Missing page art")?)?
        } else {
            (*body).to_owned()
        };
        let mut updated = String::new();
        let k = page.resolution / 72.;
        for layer in &page.layers {
            let frame = format::id(&mut next);
            let name = format::id(&mut next);
            let xml =
                story::write_story(&mut assets, layer, &name, "8.0", extra_bold, LIMIT - used)?;
            used += xml.len();
            stories.push((format!("Stories/Story_{name}.xml"), xml.into_bytes()));
            Frame {
                layer,
                id: &frame,
                parent: &text_layer,
                story: &name,
                k,
                page: [1. / k, 0., 0., 1. / k, 0., 0.],
            }
            .insert(&mut assets, &mut updated)?;
            ensure!(
                used + updated.len() <= LIMIT && stories.len() <= 5000,
                "IDML story budget"
            );
            keys.push(name);
        }
        let mut xml = source;
        if !updated.is_empty() {
            let index = xml.rfind("</Spread>").context("Unclosed page")?;
            xml.insert_str(index, &updated);
        }
        used += xml.len();
        ensure!(
            used <= LIMIT && spreads.insert(page.path, xml).is_none(),
            "Oversized or repeated spread"
        );
    }
    ensure!(pictures.next().is_none(), "Extra IDML images");
    for (name, template) in parts {
        let xml = match name {
            "designmap.xml" => designmap(template, &keys)?,
            "Resources/Fonts.xml" => assets.fonts(template)?,
            "Resources/Graphic.xml" => assets.colors(template)?,
            _ if name.starts_with("Spreads/") => {
                spreads.remove(name).context("Unmapped IDML spread")?
            }
            _ => template.into(),
        };
        result.push((name.into(), xml.into_bytes()));
    }
    result.extend(stories);
    Ok(result)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn embedded_art_has_no_extra_line_at_a_chunk_boundary() {
        for n in [0, 1, 2, 3, 56, 57, 58, 114, 115, 4096] {
            let picture: Vec<u8> = (0..n).map(|i| (i % 251) as u8).collect();
            let xml = fill_art("<Contents><![CDATA[]]></Contents>", &picture).unwrap();
            let content = xml
                .strip_prefix("<Contents><![CDATA[")
                .unwrap()
                .strip_suffix("]]></Contents>")
                .unwrap();
            assert!(!content.ends_with('\n'));
            assert!(content.lines().all(|l| l.len() <= 76));
            assert_eq!(STANDARD.decode(content.replace('\n', "")).unwrap(), picture);
        }
    }
    #[test]
    fn missing_spread_cannot_be_replaced_with_an_empty_sheet() {
        let meta=br#"{"extraBold":0.04,"textLayer":"u200","next":540,"pages":[{"path":"Spreads/A.xml","resolution":72,"embedded":false,"layers":[]}]}"#;
        assert!(write([("index.json", meta.as_slice())].into_iter()).is_err());
    }
}
