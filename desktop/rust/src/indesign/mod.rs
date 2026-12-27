//! Parse IDML while the uncompressed members are still in the host.
//! The original XML remains untouched for lossless editing of resources
//! which the preview does not use (master spreads, plug-in data, etc.).
mod emit;
pub use emit::{update, write};
mod geometry;
mod spread;
mod story;
mod styles;
use anyhow::{Context, Result, ensure};
use roxmltree::{Document, Node, ParsingOptions};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};

const PACKAGING: &str = "http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging";
const ITEM_LIMIT: usize = 65_536;
const OUTPUT_LIMIT: usize = 64 << 20;

#[derive(Default, Serialize)]
struct Layout {
    pages: Vec<spread::Page>,
    items: Vec<spread::Item>,
    stories: BTreeMap<String, story::Story>,
    styles: Vec<serde_json::Value>,
    links: Vec<String>,
    embedded: usize,
    #[serde(skip)]
    art: Vec<u8>,
}
struct Package<'a> {
    docs: HashMap<&'a str, &'a [u8]>,
    remaining: usize,
    bytes: usize,
}
impl<'a> Package<'a> {
    fn open(packet: &'a [u8]) -> Result<Self> {
        let mut docs = HashMap::new();
        ensure!(packet.len() >= 8, "Missing IDML directory");
        let mut at = 8;
        let n = u16::from_le_bytes(packet[..2].try_into()?);
        for _ in 0..n {
            let record = packet.get(at..at + 8).context("IDML member")?;
            let k = u16::from_le_bytes(record[0..2].try_into()?) as usize;
            let size = u32::from_le_bytes(record[4..8].try_into()?) as usize;
            at += 8;
            let name = std::str::from_utf8(packet.get(at..at + k).context("Invalid IDML name")?)?;
            at += k;
            let input = packet
                .get(at..at + size)
                .context("Unexpected end of IDML file")?;
            at += size;
            if name.ends_with(".xml") {
                docs.insert(name, input);
            }
        }
        ensure!(at == packet.len(), "Trailing IDML data");
        Ok(Self {
            docs,
            remaining: 1_000_000,
            bytes: 192 << 20,
        })
    }
    fn xml(&mut self, path: &str) -> Result<Document<'a>> {
        let text = std::str::from_utf8(self.docs.get(path).context("Missing IDML member")?)?;
        self.bytes = self
            .bytes
            .checked_sub(text.len())
            .context("Excessive IDML references")?;
        let doc = Document::parse_with_options(
            text,
            ParsingOptions {
                nodes_limit: self.remaining.min(750_000) as u32,
                ..Default::default()
            },
        )?;
        self.remaining = self
            .remaining
            .checked_sub(doc.descendants().count())
            .context("Excessive IDML structure")?;
        Ok(doc)
    }
}
fn child<'a, 'i>(node: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
    node.children()
        .find(|c| c.is_element() && c.tag_name().name() == name)
}
fn path<'a, 'i>(node: Node<'a, 'i>, keys: &[&str]) -> Option<Node<'a, 'i>> {
    keys.iter().try_fold(node, |n, tag| child(n, tag))
}
fn text(n: Node<'_, '_>) -> String {
    n.descendants()
        .filter(Node::is_text)
        .filter_map(|t| t.text())
        .collect()
}
fn num(s: &str) -> Option<f64> {
    let s = s.trim();
    if s.is_empty() {
        Some(0.)
    } else {
        s.parse::<f64>().ok().filter(|v| v.is_finite())
    }
}
fn first<'a>(root: Node<'a, '_>, name: &str, otherwise: &'a str) -> &'a str {
    root.descendants()
        .find(|el| el.has_tag_name((PACKAGING, name)))
        .and_then(|el| el.attribute("src"))
        .filter(|p| !p.is_empty())
        .unwrap_or(otherwise)
}
fn parse(packet: &[u8]) -> Result<Layout> {
    let mut pkg = Package::open(packet)?;
    let document = pkg.xml("designmap.xml")?;
    let root = document.root_element();
    let resources = styles::Catalog::load(root, &mut pkg)?;
    let mut layout = Layout::default();
    let mut spans = 0usize;
    let mut styles = story::Styles::default();
    let mut sources = std::collections::HashSet::new();
    for src in root
        .descendants()
        .filter(|el| el.has_tag_name((PACKAGING, "Story")))
    {
        let Some(file) = src.attribute("src").filter(|p| pkg.docs.contains_key(p)) else {
            continue;
        };
        let doc = pkg.xml(file)?;
        if let Some(node) = child(doc.root_element(), "Story") {
            let name = node.attribute("Self").context("Missing IDML story id")?;
            ensure!(sources.insert(file), "Repeated IDML source");
            let story = story::parse(node, &resources, &mut styles)?;
            spans += story.ranges.len();
            ensure!(spans <= ITEM_LIMIT, "Too many IDML text ranges");
            layout.stories.insert(name.to_owned(), story);
        }
    }
    for src in root
        .descendants()
        .filter(|el| el.has_tag_name((PACKAGING, "Spread")))
    {
        let Some(file) = src.attribute("src").filter(|p| pkg.docs.contains_key(p)) else {
            continue;
        };
        let doc = pkg.xml(file)?;
        if let Some(node) = child(doc.root_element(), "Spread") {
            ensure!(sources.insert(file), "Repeated IDML source");
            spread::read(&mut layout, node, &resources)?;
        }
    }
    ensure!(!layout.pages.is_empty(), "Missing IDML page");
    layout.styles = styles.into_vec();
    let mut pages = std::collections::HashSet::new();
    ensure!(
        layout.pages.iter().all(|p| pages.insert(&p.id)),
        "Duplicate IDML page"
    );
    Ok(layout)
}
pub fn append(packet: &mut Vec<u8>) -> Result<()> {
    let mut layout = parse(packet)?;
    let json = serde_json::to_vec(&layout)?;
    ensure!(
        json.len() + layout.art.len() <= OUTPUT_LIMIT,
        "IDML preview too large"
    );
    packet.try_reserve_exact(json.len() + layout.art.len())?;
    packet[2..4].copy_from_slice(&1u16.to_le_bytes());
    packet[4..8].copy_from_slice(&(json.len() as u32).to_le_bytes());
    packet.append(&mut layout.art);
    packet.extend_from_slice(&json);
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    fn packet(source: &str, body: &str) -> Vec<u8> {
        let mut bytes = vec![2, 0, 0, 0, 0, 0, 0, 0];
        let root = format!(r#"<Document xmlns:p="{PACKAGING}">{source}</Document>"#);
        for (name, data) in [("designmap.xml", root.as_str()), ("p.xml", body)] {
            bytes.extend_from_slice(&(name.len() as u16).to_le_bytes());
            bytes.extend_from_slice(&0u16.to_le_bytes());
            bytes.extend_from_slice(&(data.len() as u32).to_le_bytes());
            bytes.extend_from_slice(name.as_bytes());
            bytes.extend_from_slice(data.as_bytes());
        }
        bytes
    }
    const LINK: &str = r#"<p:Spread src="p.xml"/>"#;
    const SHEET: &str =
        r#"<Root><Spread><Page Self="a" GeometricBounds="0 0 640 1210"/></Spread></Root>"#;
    #[test]
    fn model_is_optional_and_truncated_files_are_not_rewritten() {
        let valid = packet(LINK, SHEET);
        for n in 0..valid.len() {
            let mut part = valid[..n].to_vec();
            assert!(append(&mut part).is_err());
            assert_eq!(part, valid[..n]);
        }
        let mut copy = valid.clone();
        append(&mut copy).unwrap();
        assert_eq!(&copy[8..valid.len()], &valid[8..]);
        let preview: serde_json::Value = serde_json::from_slice(&copy[valid.len()..]).unwrap();
        assert_eq!(preview["pages"][0]["self"], "a");
    }
    #[test]
    fn repeated_references_and_external_entities_do_not_enter_the_preview() {
        for (source, data) in [
            (LINK.repeat(10), SHEET),
            (
                LINK.to_owned(),
                r#"<!DOCTYPE f [<!ENTITY x SYSTEM "file:///missing">]><Root><Spread><Page Self="a"/></Spread></Root>"#,
            ),
        ] {
            let original = packet(&source, data);
            let mut copy = original.clone();
            assert!(append(&mut copy).is_err());
            assert_eq!(copy, original);
        }
    }
}
