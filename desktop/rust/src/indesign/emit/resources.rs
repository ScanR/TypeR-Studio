//! InDesign resources use a document-wide identity for each font and
//! swatch. Retain the first style encountered for a given family/style.
use super::{
    Context, Result, Value, ensure,
    format::{Color, attr},
};
use serde::Deserialize;
use std::{
    collections::{HashMap, HashSet},
    fmt::Write as _,
};

#[derive(Default)]
pub(super) struct Resources {
    names: HashSet<(String, String)>,
    families: HashMap<String, usize>,
    fonts: Vec<Family>,
    swatches: HashMap<Color, String>,
    colors: String,
    old_families: usize,
    black: bool,
    paper: bool,
    has_fonts: bool,
    has_colors: bool,
}
struct Family {
    name: String,
    key: String,
    items: String,
}
#[derive(Deserialize)]
pub(super) struct Face {
    pub family: String,
    pub weight: String,
    pub ps: String,
    #[serde(flatten)]
    pub data: Value,
}
impl Resources {
    pub fn fresh() -> Self {
        Self {
            black: true,
            paper: true,
            has_fonts: true,
            has_colors: true,
            ..Self::default()
        }
    }
    pub fn register(&mut self, face: &Face) -> Result<()> {
        ensure!(
            face.family.len() + face.weight.len() + face.ps.len() <= 1024,
            "Excessive font name"
        );
        if !self.has_fonts || face.ps.is_empty() {
            return Ok(());
        }
        if !self
            .names
            .insert((face.family.clone(), face.weight.clone()))
        {
            return Ok(());
        }
        ensure!(self.names.len() <= 4096, "Excessive font list");
        let index = *self.families.entry(face.family.clone()).or_insert_with(|| {
            let i = self.fonts.len();
            let compact: String = face
                .family
                .chars()
                .filter(char::is_ascii_alphanumeric)
                .collect();
            self.fonts.push(Family {
                name: attr(&face.family),
                key: format!("diTypeR{i}{compact}"),
                items: String::new(),
            });
            i
        });
        let f = &mut self.fonts[index];
        let key = &f.key;
        let name = &f.name;
        let kind = attr(&face.weight);
        let full = format!("{name} {kind}");
        let ps = attr(&face.ps);
        write!(
            f.items,
            r#"<Font Self="{key}Fontn{full}" FontFamily="{name}" Name="{full}" PostScriptName="{ps}" Status="Unknown" FontStyleName="{kind}" FontType="Unknown" WritingScript="0" FullName="{full}" FullNameNative="{full}" FontStyleNameNative="{kind}" PlatformName="$ID/" Version=""/>"#
        )?;
        Ok(())
    }
    pub fn swatch(&mut self, color: Color) -> Result<&str> {
        let Color {
            red: r,
            green: g,
            blue: b,
        } = color;
        if !self.has_colors || self.black && r == 0 && g == 0 && b == 0 {
            return Ok("Color/Black");
        }
        if self.paper && r == 255 && g == 255 && b == 255 {
            return Ok("Color/Paper");
        }
        ensure!(self.swatches.len() <= 65536, "Excessive swatch table");
        if !self.swatches.contains_key(&color) {
            let label = format!("R={r} G={g} B={b}");
            let key = format!("Color/TypeR {label}");
            write!(
                self.colors,
                r#"<Color Self="{key}" Model="Process" Space="RGB" ColorValue="{r} {g} {b}" ColorOverride="Normal" AlternateSpace="NoAlternateColor" AlternateColorValue="" Name="{label}" ColorEditable="true" ColorRemovable="true" Visible="true" SwatchCreatorID="7937"/>"#
            )?;
            self.swatches.insert(color, key);
        }
        Ok(&self.swatches[&color])
    }
    pub fn fonts(&self, xml: &str) -> Result<String> {
        if self.fonts.is_empty() {
            return Ok(xml.to_owned());
        }
        let (prefix, end) = xml
            .rsplit_once("</idPkg:Fonts>")
            .context("Non-standard font file")?;
        let mut out = String::from(prefix);
        for f in &self.fonts {
            write!(
                out,
                r#"<FontFamily Self="{}" Name="{}">{}</FontFamily>"#,
                f.key, f.name, f.items
            )?;
        }
        out.push_str("</idPkg:Fonts>");
        out.push_str(end);
        Ok(out)
    }
    pub fn colors(&self, xml: &str) -> Result<String> {
        if self.colors.is_empty() {
            return Ok(xml.into());
        }
        let last = xml.rfind("<Color ").context("Non-standard color sheet")?;
        let at = last + xml[last..].find("/>").context("Open color record")? + 2;
        let mut result = String::with_capacity(xml.len() + self.colors.len());
        result.push_str(&xml[..at]);
        result.push_str(&self.colors);
        result.push_str(&xml[at..]);
        Ok(result)
    }
}
use super::xml::Changes;
use roxmltree::Node;
impl Resources {
    pub fn from_documents(
        fonts: Option<Node<'_, '_>>,
        colors: Option<Node<'_, '_>>,
    ) -> Result<Self> {
        let mut data = Self::default();
        if let Some(root) = fonts {
            data.has_fonts = true;
            for family in root.children().filter(|n| n.has_tag_name("FontFamily")) {
                let name = family
                    .attribute("Name")
                    .context("Missing font family name")?;
                let key = family.attribute("Self").context("Missing font family id")?;
                ensure!(name.len() + key.len() <= 4096, "Excessive family metadata");
                let i = data.fonts.len();
                data.families.entry(name.into()).or_insert(i);
                data.fonts.push(Family {
                    name: attr(name),
                    key: attr(key),
                    items: String::new(),
                });
            }
            data.old_families = data.fonts.len();
            for node in root.descendants().filter(|n| n.has_tag_name("Font")) {
                if let (Some(family), Some(style)) = (
                    node.attribute("FontFamily"),
                    node.attribute("FontStyleName"),
                ) {
                    data.names.insert((family.into(), style.into()));
                }
            }
        }
        if let Some(root) = colors {
            data.has_colors = true;
            for node in root.descendants().filter(Node::is_element) {
                let Some(name) = node.attribute("Self") else {
                    continue;
                };
                data.black |= name == "Color/Black";
                data.paper |= name == "Color/Paper";
                if node.has_tag_name("Color")
                    && node.attribute("Space") == Some("RGB")
                    && let Some([r, g, b]) = node
                        .attribute("ColorValue")
                        .and_then(crate::indesign::geometry::values)
                {
                    ensure!(name.len() <= 4096, "Excessive swatch name");
                    let component = |n: f64| n.round().clamp(0., 255.) as u8;
                    data.swatches
                        .entry(Color {
                            red: component(r),
                            green: component(g),
                            blue: component(b),
                        })
                        .or_insert_with(|| attr(name));
                }
            }
        }
        Ok(data)
    }
    pub fn amend_fonts(&self, root: Node<'_, '_>) -> Result<Option<String>> {
        let mut edits = Changes::default();
        for (f, el) in self
            .fonts
            .iter()
            .zip(root.children().filter(|n| n.has_tag_name("FontFamily")))
        {
            if !f.items.is_empty() {
                edits.inside(el, &f.items)?;
            }
        }
        let mut extra = String::new();
        for f in &self.fonts[self.old_families..] {
            write!(
                extra,
                r#"<FontFamily Self="{}" Name="{}">{}</FontFamily>"#,
                f.key, f.name, f.items
            )?;
        }
        if !extra.is_empty() {
            if let Some(first) = crate::indesign::child(root, "CompositeFont") {
                edits.insert(first.range().start, extra);
            } else {
                edits.inside(root, extra)?;
            }
        }
        if edits.is_empty() {
            Ok(None)
        } else {
            Ok(Some(edits.apply(root.document().input_text())?))
        }
    }
    pub fn amend_colors(&self, root: Node<'_, '_>) -> Result<Option<String>> {
        if self.colors.is_empty() {
            return Ok(None);
        }
        let mut edits = Changes::default();
        if let Some(last) = root.children().rev().find(|n| n.has_tag_name("Color")) {
            edits.insert(last.range().end, &self.colors);
        } else if let Some(first) = root.first_element_child() {
            edits.insert(first.range().start, &self.colors);
        } else {
            edits.inside(root, &self.colors)?;
        }
        Ok(Some(edits.apply(root.document().input_text())?))
    }
}
