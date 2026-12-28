use super::xml::Changes;
use super::{
    Context, Layer, Result, Value, ensure,
    format::{Color, attr, entry, finite, number as num},
    resources::Resources,
};
use crate::indesign::{
    child,
    geometry::{IDENTITY, Matrix, compose, inverse, transform, values},
};
use roxmltree::Node;
use serde::Deserialize;
use std::fmt::Write as _;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct BoxSpec {
    origin: [f64; 2],
    spin: [f64; 4],
    width: f64,
    height: f64,
    auto: bool,
    align: String,
    #[serde(default)]
    pub vertical: bool,
    vertical_align: String,
}
impl BoxSpec {
    fn reference(&self) -> &'static str {
        match (self.vertical, self.align.as_str()) {
            (true, "right") => "BottomRightPoint",
            (true, "left") | (false, "right") => "TopRightPoint",
            (true, _) => "RightCenterPoint",
            (false, "left") => "TopLeftPoint",
            _ => "TopCenterPoint",
        }
    }
    fn matrix(&self, k: f64, page: Matrix, parent: Matrix) -> Result<String> {
        let [a, b, c, d] = self.spin;
        let [x, y] = self.origin;
        let mut words = vec![];
        let m = compose(
            inverse(parent),
            compose(page, [a * k, b * k, c * k, d * k, x, y]),
        );
        for value in m {
            words.push(num(finite(value)?));
        }
        Ok(words.join(" "))
    }
    fn rectangle(&self, out: &mut String, k: f64) -> Result<()> {
        let w = num(finite(self.width / k)?);
        let h = num(finite(self.height / k)?);
        out.push_str(r#"<PathGeometry><GeometryPathType PathOpen="false"><PathPointArray>"#);
        for (x, y) in [("0", "0"), ("0", &h), (&w, &h), (&w, "0")] {
            write!(
                out,
                r#"<PathPointType Anchor="{x} {y}" LeftDirection="{x} {y}" RightDirection="{x} {y}"/>"#
            )?;
        }
        out.push_str("</PathPointArray></GeometryPathType></PathGeometry>");
        Ok(())
    }
    fn preferences(&self, out: &mut String) -> Result<()> {
        let reference = self.reference();
        let offset = if self.vertical {
            "EmboxHeight"
        } else {
            "AscentOffset"
        };
        let automatic = self.auto;
        let sizing = if automatic { "HeightAndWidth" } else { "Off" };
        let align = &self.vertical_align;
        ensure!(
            matches!(align.as_str(), "CenterAlign" | "TopAlign"),
            "Invalid frame alignment"
        );
        write!(
            out,
            r#"<TextFramePreference TextColumnCount="1" FirstBaselineOffset="{offset}" VerticalJustification="{align}" AutoSizingType="{sizing}" AutoSizingReferencePoint="{reference}" UseNoLineBreaksForAutoSizing="{automatic}"><Properties><InsetSpacing type="list">"#
        )?;
        for _ in 0..4 {
            out.push_str(r#"<ListItem type="unit">0</ListItem>"#);
        }
        out.push_str("</InsetSpacing></Properties></TextFramePreference>");
        Ok(())
    }
}
/// The width of all the strokes around the stroke, as `aroundOf` in photoshop.js
fn around(stroke: &Value, size: f64) -> f64 {
    let outer = entry(&stroke["outer"], "size").max(0.);
    if let Some(more) = stroke["more"].as_array() {
        return outer
            + more
                .iter()
                .map(|ring| entry(ring, "size").max(0.))
                .sum::<f64>();
    }
    // An older document's third stroke says how far it reaches from the letters
    let edge = match stroke["position"].as_str() {
        Some("inner") => 0.,
        Some("center") => size / 2.,
        _ => size,
    };
    outer + (entry(&stroke["third"], "size") - edge - outer).max(0.)
}
fn glow(assets: &mut Resources, stroke: &Value, out: &mut String, k: f64) -> Result<()> {
    let inner = entry(stroke, "size");
    if inner <= 0. || stroke["enabled"] == false {
        return Ok(());
    }
    let size = num(((inner + around(stroke, inner)) / k).min(1000.));
    let opacity = num(stroke
        .get("opacity")
        .and_then(Value::as_f64)
        .unwrap_or(100.));
    let color = stroke.get("color").context("Missing glow color")?;
    let key = assets.swatch(Color::from(color)?)?;
    write!(
        out,
        r#"<ContentTransparencySetting><OuterGlowSetting Applied="true" BlendMode="Normal" Opacity="{opacity}" Noise="0" EffectColor="{key}" Technique="Precise" Spread="100" Size="{size}"/></ContentTransparencySetting>"#
    )?;
    Ok(())
}
pub(super) struct Frame<'a> {
    pub layer: &'a Layer,
    pub id: &'a str,
    pub parent: &'a str,
    pub story: &'a str,
    pub k: f64,
    pub page: Matrix,
}
impl Frame<'_> {
    pub fn insert(&self, assets: &mut Resources, out: &mut String) -> Result<()> {
        let Self {
            layer,
            id,
            parent,
            story,
            k,
            page,
        } = *self;
        let name = if layer.name.is_empty() {
            "$ID/".into()
        } else {
            // The editor creates names as literal XML attributes. First
            // normalize CRLF, then replace each tab or line break.
            attr(
                &layer
                    .name
                    .replace("\r\n", "\n")
                    .replace(['\t', '\n', '\r'], " "),
            )
        };
        let visible = layer.visible;
        let transform = layer.geometry.matrix(k, page, IDENTITY)?;
        let parent = attr(parent);
        write!(
            out,
            r#"<TextFrame Self="{id}" ParentStory="{story}" PreviousTextFrame="n" NextTextFrame="n" ContentType="TextType" ItemLayer="{parent}" Visible="{visible}" Name="{name}" AppliedObjectStyle="ObjectStyle/$ID/[None]" FillColor="Swatch/None" StrokeColor="Swatch/None" StrokeWeight="0" ItemTransform="{transform}">"#
        )?;
        out.push_str("<Properties>");
        layer.geometry.rectangle(out, k)?;
        out.push_str("</Properties>");
        layer.geometry.preferences(out)?;
        glow(assets, &layer.stroke, out, k)?;
        out.push_str("</TextFrame>");
        Ok(())
    }
}
pub(super) fn page_transform(page: Node<'_, '_>, k: f64) -> Result<Matrix> {
    let [top, left, _, _] = values(page.attribute("GeometricBounds").unwrap_or("0 0 792 612"))
        .context("Missing page bounds")?;
    Ok(compose(
        transform(page),
        [1. / k, 0., 0., 1. / k, left, top],
    ))
}
pub(super) fn amend(
    assets: &mut Resources,
    changes: &mut Changes,
    el: Node<'_, '_>,
    layer: &Layer,
    k: f64,
    page: Matrix,
) -> Result<()> {
    let mut group = IDENTITY;
    let parents: Vec<_> = el
        .ancestors()
        .skip(1)
        .take_while(|n| !n.has_tag_name("Spread"))
        .collect();
    ensure!(parents.len() <= 96, "Deep IDML group");
    for parent in parents.into_iter().rev() {
        ensure!(parent.has_tag_name("Group"), "Unsupported nested frame");
        group = compose(group, transform(parent));
    }
    changes.attribute(el, "ItemTransform", &layer.geometry.matrix(k, page, group)?)?;
    let mut rectangle = String::new();
    layer.geometry.rectangle(&mut rectangle, k)?;
    if let Some(properties) = child(el, "Properties") {
        if let Some(node) = child(properties, "PathGeometry") {
            changes.replace(node.range(), rectangle);
        } else {
            changes.inside(properties, rectangle)?;
        }
    } else {
        changes.inside(el, format!("<Properties>{rectangle}</Properties>"))?;
    }
    let mut pref = String::new();
    layer.geometry.preferences(&mut pref)?;
    if let Some(old) = child(el, "TextFramePreference") {
        changes.replace(old.range(), pref);
    } else {
        changes.inside(el, pref)?;
    }
    if let Some(old) = child(el, "ContentTransparencySetting") {
        changes.remove(old);
    }
    let mut halo = String::new();
    glow(assets, &layer.stroke, &mut halo, k)?;
    if !halo.is_empty() {
        changes.inside(el, halo)?;
    }
    Ok(())
}
