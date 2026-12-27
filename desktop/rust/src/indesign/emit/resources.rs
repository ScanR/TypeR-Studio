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
    pub fn register(&mut self, face: &Face) -> Result<()> {
        ensure!(
            face.family.len() + face.weight.len() + face.ps.len() <= 1024,
            "Excessive font name"
        );
        if face.ps.is_empty() {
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
        if r == 0 && g == 0 && b == 0 {
            return Ok("Color/Black");
        }
        if r == 255 && g == 255 && b == 255 {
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
