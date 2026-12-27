//! Resolve style inheritance, named swatches, tints and document fonts
//! before sending the story to the editor. Only direct children of
//! Properties participate in inheritance.
use super::{Package, child, first, num, text};
use anyhow::{Result, ensure};
use roxmltree::Node;
use serde::Serialize;
use std::collections::HashMap;

#[derive(Default)]
pub(super) struct Props {
    plain: HashMap<String, String>,
    insets: Option<Vec<f64>>,
}
impl Props {
    pub fn from(node: Node<'_, '_>) -> Self {
        let mut plain: HashMap<_, _> = node
            .attributes()
            .map(|a| (a.name().to_owned(), a.value().to_owned()))
            .collect();
        let mut insets = None;
        if let Some(properties) = child(node, "Properties") {
            for field in properties.children().filter(Node::is_element) {
                let name = field.tag_name().name();
                if plain.contains_key(name)
                    || matches!(name, "PathGeometry" | "Contents" | "GraphicBounds")
                {
                    continue;
                }
                let list: Vec<_> = field
                    .children()
                    .filter(|n| n.has_tag_name("ListItem"))
                    .map(text)
                    .collect();
                if name == "InsetSpacing" && !list.is_empty() {
                    insets = Some(list.iter().map(|s| num(s).unwrap_or(0.)).collect());
                }
                plain.insert(
                    name.to_owned(),
                    if list.is_empty() {
                        text(field)
                    } else {
                        list.join(",")
                    },
                );
            }
        }
        Self { plain, insets }
    }
    pub fn get(&self, key: &str) -> Option<&str> {
        self.plain.get(key).map(String::as_str)
    }
    pub fn inset(&self) -> Option<[f64; 4]> {
        let top = self
            .insets
            .as_ref()
            .and_then(|v| v.first())
            .copied()
            .or_else(|| self.get("InsetSpacing").map(|s| num(s).unwrap_or(0.)))?;
        let get = |i| self.insets.as_ref().and_then(|v| v.get(i)).copied();
        let left = get(1).unwrap_or(top);
        Some([top, left, get(2).unwrap_or(top), get(3).unwrap_or(left)])
    }
}
struct Named {
    style: Props,
    prefs: Props,
}

#[derive(Clone, Copy, Debug, Serialize, Default, PartialEq, Eq)]
pub(super) struct Color {
    pub red: u8,
    pub green: u8,
    pub blue: u8,
}
impl Color {
    pub const WHITE: Self = Self {
        red: 255,
        green: 255,
        blue: 255,
    };
}

enum Swatch {
    Color([f64; 3]),
    Tint(String, f64),
    None,
    Other,
}
fn lab(l: f64, a: f64, b: f64) -> [f64; 3] {
    let fy = (l + 16.) / 116.;
    let channel = |t: f64| {
        if t > 0.206893 {
            t * t * t
        } else {
            (t - 16. / 116.) / 7.787
        }
    };
    let x = 0.95047 * channel(fy + a / 500.);
    let y = channel(fy);
    let z = 1.08883 * channel(fy - b / 200.);
    let gamma = |c: f64| {
        255. * if c <= 0.0031308 {
            12.92 * c
        } else {
            1.055 * c.powf(1. / 2.4) - 0.055
        }
    };
    [
        gamma(3.2406 * x - 1.5372 * y - 0.4986 * z),
        gamma(-0.9689 * x + 1.8758 * y + 0.0415 * z),
        gamma(0.0557 * x - 0.204 * y + 1.057 * z),
    ]
}
impl Swatch {
    fn read(n: Node<'_, '_>) -> Option<Self> {
        let attr = |name| n.attribute(name).unwrap_or("");
        Some(match n.tag_name().name() {
            "Color" => {
                let mut values = attr("ColorValue")
                    .split_whitespace()
                    .map(|s| num(s).unwrap_or(0.));
                let [a, b, c, k] = std::array::from_fn(|_| values.next().unwrap_or(0.));
                let rgb = match attr("Space") {
                    "RGB" => [a, b, c],
                    "LAB" => lab(a, b, c),
                    _ => [a, b, c].map(|v| 255. * (1. - v / 100.) * (1. - k / 100.)),
                };
                Self::Color(rgb)
            }
            "Tint" => Self::Tint(
                attr("BaseColor").into(),
                num(attr("TintValue")).unwrap_or(0.),
            ),
            "Swatch" => Self::None,
            "MixedInk" | "Gradient" => Self::Other,
            _ => return None,
        })
    }
}

#[derive(Default)]
pub(super) struct Catalog {
    named: HashMap<String, Named>,
    colors: HashMap<String, Swatch>,
    pub layers: HashMap<String, (usize, bool)>,
    pub fonts: HashMap<(String, String), String>,
}
impl Catalog {
    pub fn load(root: Node<'_, '_>, pkg: &mut Package<'_>) -> Result<Self> {
        let mut result = Self::default();
        for (i, el) in root
            .children()
            .filter(|n| n.has_tag_name("Layer"))
            .rev()
            .enumerate()
        {
            if let Some(name) = el.attribute("Self") {
                result.layers.insert(
                    name.into(),
                    (i + 1, el.attribute("Visible") != Some("false")),
                );
            }
        }
        let styles = first(root, "Styles", "Resources/Styles.xml");
        if pkg.docs.contains_key(styles) {
            let doc = pkg.xml(styles)?;
            for node in doc.descendants().filter(Node::is_element) {
                if !matches!(
                    node.tag_name().name(),
                    "ParagraphStyle" | "CharacterStyle" | "ObjectStyle"
                ) {
                    continue;
                }
                if let Some(name) = node.attribute("Self") {
                    let style = Props::from(node);
                    let prefs = child(node, "TextFramePreference")
                        .map(Props::from)
                        .unwrap_or_default();
                    result.named.insert(name.into(), Named { style, prefs });
                }
            }
        }
        let graphic = first(root, "Graphic", "Resources/Graphic.xml");
        if pkg.docs.contains_key(graphic) {
            let doc = pkg.xml(graphic)?;
            for n in doc.descendants().filter(Node::is_element) {
                if let Some(name) = n.attribute("Self")
                    && let Some(swatch) = Swatch::read(n)
                {
                    result.colors.insert(name.into(), swatch);
                }
            }
        }
        let fonts = first(root, "Fonts", "Resources/Fonts.xml");
        if pkg.docs.contains_key(fonts) {
            let doc = pkg.xml(fonts)?;
            for el in doc.descendants().filter(|n| n.has_tag_name("Font")) {
                if let (Some(family), Some(style), Some(ps)) = (
                    el.attribute("FontFamily"),
                    el.attribute("FontStyleName"),
                    el.attribute("PostScriptName"),
                ) {
                    ensure!(
                        family.len() + style.len() + ps.len() <= 1024,
                        "Excessive font metadata"
                    );
                    result
                        .fonts
                        .insert((family.into(), style.into()), ps.into());
                }
            }
        }
        Ok(result)
    }
    pub fn color(&self, name: &str, tint: Option<f64>) -> Option<Color> {
        if matches!(name, "" | "n" | "Swatch/None") {
            return None;
        }
        let mut amount = tint.unwrap_or(-1.);
        let mut sample = self.colors.get(name);
        if let Some(Swatch::Tint(base, v)) = sample {
            if amount < 0. {
                amount = *v;
            }
            sample = self.colors.get(base);
        }
        let Some(Swatch::Color(rgb)) = sample else {
            if name.contains("Paper") {
                return Some(Color::WHITE);
            }
            return (!matches!(sample, Some(Swatch::None))).then_some(Color::default());
        };
        let [red, green, blue] = rgb.map(|v| {
            let x = if (0.0..100.0).contains(&amount) {
                255. - (255. - v) * (amount / 100.)
            } else {
                v
            };
            x.round().clamp(0., 255.) as u8
        });
        Some(Color { red, green, blue })
    }
    pub fn chain<'a>(
        &'a self,
        mut name: Option<&'a str>,
        prefix: &str,
        prefs: bool,
    ) -> Vec<&'a Props> {
        let mut out = Vec::new();
        for _ in 0..30 {
            let Some(id) = name.filter(|s| !s.is_empty()) else {
                break;
            };
            let Some(n) = self.named.get(id).or_else(|| {
                if prefs {
                    None
                } else {
                    self.named.get(&format!("{prefix}/{id}"))
                }
            }) else {
                break;
            };
            out.push(if prefs { &n.prefs } else { &n.style });
            name = n.style.get("BasedOn");
        }
        out
    }
    pub fn text<'a>(&'a self, ps: &'a Props, cs: &'a Props) -> Cascade<'a> {
        let mut order = vec![cs];
        if let Some(name) = cs
            .get("AppliedCharacterStyle")
            .filter(|s| !s.ends_with("[No character style]"))
        {
            order.extend(self.chain(Some(name), "CharacterStyle", false));
        }
        order.push(ps);
        order.extend(self.chain(ps.get("AppliedParagraphStyle"), "ParagraphStyle", false));
        Cascade(order)
    }
    pub fn item<'a>(&'a self, el: &'a Props) -> Cascade<'a> {
        let mut order = vec![el];
        order.extend(self.chain(el.get("AppliedObjectStyle"), "ObjectStyle", false));
        Cascade(order)
    }
}
pub(super) struct Cascade<'a>(Vec<&'a Props>);
impl<'a> Cascade<'a> {
    pub fn get(&self, key: &str) -> Option<&'a str> {
        self.0.iter().find_map(|s| s.get(key))
    }
    pub fn value(&self, key: &str) -> &'a str {
        self.get(key).unwrap_or(match key {
            "PointSize" => "12",
            "Leading" => "Auto",
            "AutoLeading" => "120",
            "HorizontalScale" | "VerticalScale" => "100",
            "Capitalization" | "Position" => "Normal",
            "FillColor" => "Color/Black",
            "FillTint" | "StrokeTint" => "-1",
            "Justification" => "LeftAlign",
            "AppliedFont" => "Minion Pro",
            "FontStyle" => "Regular",
            "StrokeWeight" => "1",
            "StrokeColor" => "Swatch/None",
            "Ligatures" => "true",
            "KerningMethod" => "$ID/Metric",
            "Underline" | "StrikeThru" | "Tatechuyoko" | "RotateSingleByteCharacters" => "false",
            _ => "0",
        })
    }
    pub fn number(&self, k: &str) -> f64 {
        num(self.value(k)).unwrap_or(0.)
    }
    pub fn fallback(&self, k: &str, f: f64) -> f64 {
        match self.number(k) {
            0. => f,
            v => v,
        }
    }
}
