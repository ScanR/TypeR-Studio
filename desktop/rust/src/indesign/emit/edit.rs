//! Save only changed stories, frame geometry and linked resources.
//! The commit payload contains the changed members and the new frame
//! ids, so the editor can wait for disk commit before advancing its page.
use crate::indesign::{
    PACKAGING, Package, child,
    emit::{Frame, LIMIT, Layer, MIMETYPE, Resources, format, frame, story, xml::Changes},
    first,
};
use anyhow::{Context, Result, ensure};
use roxmltree::{Document, Node};
use serde::Deserialize;
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fmt::Write as _;

const PLAN: &str = "typer/idml-changes.json";
#[derive(Deserialize)]
struct Change {
    frame: Option<String>,
    layer: Option<Layer>,
    text: bool,
    visible: Option<bool>,
}
#[derive(Deserialize)]
struct Page {
    id: String,
    resolution: f64,
    original: Vec<String>,
    layers: Vec<Change>,
}
#[derive(Deserialize)]
struct Request {
    extra: f64,
    pages: Vec<Page>,
}
#[derive(Default)]
pub struct Update {
    changed: BTreeMap<String, Vec<u8>>,
    added: Vec<String>,
    removed: BTreeSet<String>,
    frames: BTreeMap<String, Vec<String>>,
    size: usize,
}
impl Update {
    pub fn entries<'a>(
        &'a self,
        base: impl Iterator<Item = (&'a str, &'a [u8])>,
    ) -> Result<Vec<(&'a str, &'a [u8])>> {
        let mut entries = vec![("mimetype", MIMETYPE.as_bytes())];
        for (name, data) in base {
            if name == PLAN || name == "mimetype" || self.removed.contains(name) {
                continue;
            }
            let body = self.changed.get(name).map_or(data, Vec::as_slice);
            entries.push((name, body));
        }
        for name in &self.added {
            entries.push((name.as_str(), self.changed[name].as_slice()));
        }
        Ok(entries)
    }
    fn put(&mut self, path: &str, data: String) -> Result<()> {
        // Never allow an ambiguous edit (for example two inserts into
        // the same attribute) to reach the saved archive.
        Document::parse_with_options(
            &data,
            roxmltree::ParsingOptions {
                nodes_limit: 750_000,
                ..Default::default()
            },
        )?;
        self.size = self.size.checked_add(data.len()).context("Change budget")?;
        ensure!(
            self.size <= LIMIT
                && self
                    .changed
                    .insert(path.to_string(), data.into_bytes())
                    .is_none(),
            "Conflicting IDML changes"
        );
        Ok(())
    }
    fn add(&mut self, path: String, data: String) -> Result<()> {
        self.put(&path, data)?;
        self.added.push(path);
        Ok(())
    }
    pub fn response(&self, zip: &[u8]) -> Result<Vec<u8>> {
        let changes: Vec<_> = self
            .changed
            .iter()
            .map(|(name, data)| (name, data.len()))
            .collect();
        let info = serde_json::to_vec(
            &json!({"frames":self.frames,"removed":self.removed,"members":changes,"added":self.added}),
        )?;
        let size = 4 + info.len() + self.size + zip.len();
        ensure!(size <= 128 << 20, "Large IDML transfer");
        let mut output = Vec::with_capacity(size);
        output.extend_from_slice(&(info.len() as u32).to_le_bytes());
        output.extend_from_slice(&info);
        for data in self.changed.values() {
            output.extend_from_slice(data);
        }
        output.extend_from_slice(zip);
        Ok(output)
    }
}
fn next_id(docs: &HashMap<&str, &[u8]>) -> Result<usize> {
    let mut counter = 0x100;
    for (name, bytes) in docs {
        if !name
            .rsplit_once('.')
            .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("xml"))
        {
            continue;
        }
        // Accept both quotation styles. Only numeric Self identifiers
        // participate, not arbitrary hex substrings in binary previews.
        let mut input = std::str::from_utf8(bytes)?;
        while let Some((_, tail)) = input.split_once("Self=") {
            input = tail;
            let Some(delimiter) = tail.as_bytes().first() else {
                continue;
            };
            if !matches!(delimiter, b'"' | b'\'') || tail.as_bytes().get(1) != Some(&b'u') {
                continue;
            }
            let hex = &tail[2..];
            let end = hex.bytes().take_while(u8::is_ascii_hexdigit).count();
            if end > 0 && hex.as_bytes().get(end) == Some(delimiter) {
                let n = usize::from_str_radix(&hex[..end], 16)?;
                ensure!(n < usize::MAX - 100_000, "IDML id overflow");
                counter = counter.max(n);
            }
        }
    }
    Ok(counter + 1)
}

struct Source<'i> {
    name: &'i str,
    doc: Document<'i>,
}
fn load<'i>(pkg: &mut Package<'i>, root: Node<'_, '_>, tag: &str) -> Result<Vec<Source<'i>>> {
    let mut sources = vec![];
    let mut known = HashSet::new();
    for element in root
        .descendants()
        .filter(|n| n.has_tag_name((PACKAGING, tag)))
    {
        let Some((name, _)) = element
            .attribute("src")
            .and_then(|s| pkg.docs.get_key_value(s))
        else {
            continue;
        };
        let name = *name;
        ensure!(known.insert(name), "Repeated source");
        sources.push(Source {
            name,
            doc: pkg.xml(name)?,
        });
    }
    Ok(sources)
}
fn optional<'i>(pkg: &mut Package<'i>, path: &str) -> Result<Option<Document<'i>>> {
    if pkg.docs.contains_key(path) {
        Ok(Some(pkg.xml(path)?))
    } else {
        Ok(None)
    }
}
struct Added {
    names: Vec<String>,
    deleted: HashSet<String>,
    counter: usize,
}
impl Added {
    fn apply(&self, root: Node<'_, '_>, output: &mut Update) -> Result<()> {
        if self.names.is_empty() && self.deleted.is_empty() {
            return Ok(());
        }
        let mut edits = Changes::default();
        let mut items: Vec<_> = root
            .attribute("StoryList")
            .unwrap_or("")
            .split_whitespace()
            .filter(|&v| !self.deleted.contains(v))
            .collect();
        items.extend(self.names.iter().map(String::as_str));
        edits.attribute(root, "StoryList", &items.join(" "))?;
        let mut last = None;
        for stub in root
            .descendants()
            .filter(|n| n.has_tag_name((PACKAGING, "Story")))
        {
            if stub
                .attribute("src")
                .is_some_and(|path| output.removed.contains(path))
            {
                edits.remove(stub);
            } else {
                last = Some(stub);
            }
        }
        if !self.names.is_empty() {
            let mut list = String::new();
            ensure!(
                root.lookup_namespace_uri(Some("idPkg")) == Some(PACKAGING),
                "Unknown IDML namespace"
            );
            for name in &self.names {
                write!(list, r#"<idPkg:Story src="Stories/Story_{name}.xml"/>"#)?;
            }
            let point = last.or_else(|| {
                root.children().rev().find(|el| {
                    matches!(
                        el.tag_name().name(),
                        "Layer"
                            | "MasterSpread"
                            | "Spread"
                            | "Section"
                            | "DocumentUser"
                            | "CrossReferenceFormat"
                            | "Index"
                            | "BackingStory"
                    )
                })
            });
            if let Some(node) = point {
                edits.insert(node.range().end, list);
            } else {
                edits.inside(root, list)?;
            }
        }
        output.put("designmap.xml", edits.apply(root.document().input_text())?)
    }
}

pub fn update<'i>(input: impl Iterator<Item = (&'i str, &'i [u8])>) -> Result<Update> {
    let mut docs = HashMap::new();
    let mut plan = None;
    for (path, bytes) in input {
        if path == PLAN {
            ensure!(plan.replace(bytes).is_none(), "Duplicate layout request");
        } else {
            ensure!(docs.insert(path, bytes).is_none(), "Duplicate IDML member");
        }
    }
    let bytes = plan.context("Missing edit plan")?;
    ensure!(bytes.len() <= 16 << 20, "Oversized edit plan");
    let Request { extra, pages } = serde_json::from_slice(bytes)?;
    ensure!(pages.len() <= 4096, "Too many page changes");
    let mut pkg = Package {
        docs,
        remaining: 1_000_000,
        bytes: 128 << 20,
    };
    let mut output = Update::default();
    let mut added = Added {
        names: vec![],
        deleted: HashSet::new(),
        counter: next_id(&pkg.docs)?,
    };
    let document = pkg.xml("designmap.xml")?;
    let root = document.root_element();
    let version = format::attr(
        root.attribute("DOMVersion")
            .filter(|s| !s.is_empty())
            .unwrap_or("8.0"),
    );
    ensure!(version.len() <= 80, "Unexpected InDesign version");
    let font_path = first(root, "Fonts", "Resources/Fonts.xml");
    let graphic_path = first(root, "Graphic", "Resources/Graphic.xml");
    let fonts = optional(&mut pkg, font_path)?;
    let colors = optional(&mut pkg, graphic_path)?;
    let mut assets = Resources::from_documents(
        fonts.as_ref().map(Document::root_element),
        colors.as_ref().map(Document::root_element),
    )?;
    let spreads = load(&mut pkg, root, "Spread")?;
    let stories = load(&mut pkg, root, "Story")?;
    let mut story_map = HashMap::new();
    for s in &stories {
        if let Some(node) = child(s.doc.root_element(), "Story")
            && let Some(id) = node.attribute("Self")
        {
            ensure!(
                story_map.insert(id, (s.name, node)).is_none(),
                "Ambiguous story"
            );
        }
    }
    let mut page_map = HashMap::new();
    let mut frame_map = HashMap::new();
    let mut changes: Vec<_> = spreads.iter().map(|_| Changes::default()).collect();
    let default_layer = root
        .children()
        .filter(|n| n.has_tag_name("Layer"))
        .min_by_key(|el| {
            el.attribute("Locked") == Some("true") || el.attribute("Visible") == Some("false")
        })
        .and_then(|el| el.attribute("Self"));
    for (i, s) in spreads.iter().enumerate() {
        let Some(spread) = child(s.doc.root_element(), "Spread") else {
            continue;
        };
        let mut target = default_layer;
        for node in spread.descendants().filter(|n| n.has_tag_name("TextFrame")) {
            if let Some(id) = node.attribute("Self") {
                ensure!(frame_map.insert(id, (i, node)).is_none(), "Ambiguous frame");
                // An unlabelled frame is on the closest group's layer.
                target = node
                    .ancestors()
                    .take_while(|n| !n.has_tag_name("Spread"))
                    .find_map(|el| el.attribute("ItemLayer").filter(|s| !s.is_empty()))
                    .or(target);
            }
        }
        for page in spread.children().filter(|n| n.has_tag_name("Page")) {
            if let Some(id) = page.attribute("Self") {
                ensure!(
                    page_map.insert(id, (i, spread, page, target)).is_none(),
                    "Ambiguous page"
                );
            }
        }
    }
    for page in pages {
        let Some(&(spread_id, spread, node, parent)) = page_map.get(page.id.as_str()) else {
            continue;
        };
        let mut seen = HashSet::new();
        let mut kept = Vec::new();
        let k = page.resolution / 72.;
        ensure!(k > 0. && k.is_finite(), "Invalid page resolution");
        let to_page = frame::page_transform(node, k)?;
        for change in page.layers {
            if let Some(id) = change.frame {
                ensure!(seen.insert(id.clone()), "Duplicate IDML layer");
                let &(source, el) = frame_map.get(id.as_str()).context("Missing text frame")?;
                if let Some(layer) = change.layer {
                    if change.text
                        && let Some((path, node)) =
                            el.attribute("ParentStory").and_then(|s| story_map.get(s))
                    {
                        let body =
                            story::amend(&mut assets, *node, &layer, extra, LIMIT - output.size)?;
                        output.put(path, body)?;
                    }
                    frame::amend(&mut assets, &mut changes[source], el, &layer, k, to_page)?;
                }
                if let Some(start) = change.visible {
                    changes[source].attribute(
                        el,
                        "Visible",
                        if start { "true" } else { "false" },
                    )?;
                }
                kept.push(id);
            } else {
                let layer = change.layer.context("Missing new text")?;
                let id = format::id(&mut added.counter);
                let name = format::id(&mut added.counter);
                let path = format!("Stories/Story_{name}.xml");
                ensure!(
                    !pkg.docs.contains_key(path.as_str()) && added.names.len() <= 5000,
                    "Invalid new story name"
                );
                let text = story::write_story(
                    &mut assets,
                    &layer,
                    &name,
                    &version,
                    extra,
                    LIMIT - output.size,
                )?;
                output.add(path, text)?;
                let mut xml = String::new();
                Frame {
                    layer: &layer,
                    id: &id,
                    parent: parent.context("No document layer")?,
                    story: &name,
                    k,
                    page: to_page,
                }
                .insert(&mut assets, &mut xml)?;
                changes[spread_id].inside(spread, xml)?;
                kept.push(id);
                added.names.push(name);
            }
        }
        for old in page.original {
            if seen.contains(&old) {
                continue;
            }
            let Some(&(index, el)) = frame_map.get(old.as_str()) else {
                continue;
            };
            if ["PreviousTextFrame", "NextTextFrame"]
                .iter()
                .any(|&a| el.attribute(a).is_some_and(|s| !s.is_empty() && s != "n"))
            {
                kept.push(old);
                continue;
            }
            changes[index].remove(el);
            if let Some(story) = el.attribute("ParentStory")
                && let Some((path, _)) = story_map.get(story)
            {
                output.removed.insert((*path).into());
                added.deleted.insert(story.into());
            }
        }
        ensure!(
            output.frames.insert(page.id, kept).is_none(),
            "Duplicate page edit"
        );
    }
    added.apply(root, &mut output)?;
    if let Some(doc) = fonts
        && let Some(xml) = assets.amend_fonts(doc.root_element())?
    {
        output.put(font_path, xml)?;
    }
    if let Some(doc) = colors
        && let Some(xml) = assets.amend_colors(doc.root_element())?
    {
        output.put(graphic_path, xml)?;
    }
    for (source, change) in spreads.iter().zip(changes) {
        if !change.is_empty() {
            output.put(source.name, change.apply(source.doc.input_text())?)?;
        }
    }
    ensure!(
        !output.changed.keys().any(|p| output.removed.contains(p)),
        "Changed and removed story"
    );
    Ok(output)
}
