use super::{
    Context, Layer, Result, Value, ensure,
    format::{Color, attr, entry, finite, number as num},
    resources::Resources,
};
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
    fn matrix(&self, k: f64) -> Result<String> {
        let [a, b, c, d] = self.spin;
        let [x, y] = self.origin;
        let mut words = vec![];
        for value in [a * k, b * k, c * k, d * k, x, y] {
            words.push(num(finite((1. / k) * value)?));
        }
        Ok(words.join(" "))
    }
    fn draw(&self, out: &mut String, k: f64) -> Result<()> {
        let w = num(finite(self.width / k)?);
        let h = num(finite(self.height / k)?);
        out.push_str(
            r#"<Properties><PathGeometry><GeometryPathType PathOpen="false"><PathPointArray>"#,
        );
        for (x, y) in [("0", "0"), ("0", &h), (&w, &h), (&w, "0")] {
            write!(
                out,
                r#"<PathPointType Anchor="{x} {y}" LeftDirection="{x} {y}" RightDirection="{x} {y}"/>"#
            )?;
        }
        out.push_str("</PathPointArray></GeometryPathType></PathGeometry></Properties>");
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
fn glow(assets: &mut Resources, stroke: &Value, out: &mut String, k: f64) -> Result<()> {
    let inner = entry(stroke, "size");
    if inner <= 0. || stroke["enabled"] == false {
        return Ok(());
    }
    let outer = entry(&stroke["outer"], "size").max(0.);
    let size = num(((inner + outer) / k).min(1000.));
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
}
impl Frame<'_> {
    pub fn insert(&self, assets: &mut Resources, out: &mut String) -> Result<()> {
        let Self {
            layer,
            id,
            parent,
            story,
            k,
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
        let transform = layer.geometry.matrix(k)?;
        write!(
            out,
            r#"<TextFrame Self="{id}" ParentStory="{story}" PreviousTextFrame="n" NextTextFrame="n" ContentType="TextType" ItemLayer="{parent}" Visible="{visible}" Name="{name}" AppliedObjectStyle="ObjectStyle/$ID/[None]" FillColor="Swatch/None" StrokeColor="Swatch/None" StrokeWeight="0" ItemTransform="{transform}">"#
        )?;
        layer.geometry.draw(out, k)?;
        glow(assets, &layer.stroke, out, k)?;
        out.push_str("</TextFrame>");
        Ok(())
    }
}
