//! Flatten spread groups once. View coordinates and clipping remain
//! relative to a page so the editor can use the resolution of linked art.
use super::geometry::{Bounds, IDENTITY, Matrix, Path, bounds, compose, inverse, paths, transform};
use super::styles::{Catalog, Color, Props};
use super::{ITEM_LIMIT, Layout, OUTPUT_LIMIT, child, num, path, text};
use anyhow::{Context, Result, ensure};
use base64::{
    Engine as _,
    engine::general_purpose::{STANDARD, STANDARD_NO_PAD},
};
use roxmltree::Node;
use serde::Serialize;

#[derive(Serialize)]
pub(super) struct Page {
    #[serde(rename = "self")]
    pub(super) id: String,
    name: String,
    transform: Matrix,
    bounds: Bounds,
    items: Vec<usize>,
}
#[derive(Serialize)]
pub(super) struct Item {
    #[serde(rename = "self")]
    id: String,
    tag: String,
    transform: Matrix,
    shown: bool,
    #[serde(skip)]
    rank: usize,
    paths: Vec<Path>,
    opacity: f64,
    fill: Option<Color>,
    outline: Option<Color>,
    weight: f64,
    graphic: Option<Image>,
    frame: Option<Frame>,
}
#[derive(Serialize)]
struct Image {
    id: Option<String>,
    uri: String,
    offset: Option<[usize; 2]>,
    bounds: Option<[f64; 4]>,
    transform: Matrix,
}
#[derive(Serialize)]
struct Frame {
    story: String,
    name: String,
    local: Bounds,
    insets: [f64; 4],
    center: bool,
    embox: bool,
    glow: Option<Glow>,
}
#[derive(Serialize)]
struct Glow {
    color: Color,
    size: f64,
    opacity: f64,
}

fn picture(layout: &mut Layout, n: Node<'_, '_>, matrix: Matrix) -> Result<Option<Image>> {
    let Some(el) = n.children().find(|it| {
        matches!(
            it.tag_name().name(),
            "Image" | "PDF" | "EPS" | "ImportedPage" | "SVG" | "WMF" | "PICT"
        )
    }) else {
        return Ok(None);
    };
    let uri = child(el, "Link")
        .and_then(|link| link.attribute("LinkResourceURI"))
        .unwrap_or("");
    let offset = if let Some(contents) = path(el, &["Properties", "Contents"]) {
        let data = text(contents);
        let mut data = data.into_bytes();
        data.retain(|b| !b.is_ascii_whitespace());
        ensure!(
            layout.art.len() + data.len() / 4 * 3 <= OUTPUT_LIMIT,
            "Embedded art exceeds preview budget"
        );
        let start = layout.art.len();
        let decoder = if data.ends_with(b"=") {
            STANDARD
        } else {
            STANDARD_NO_PAD
        };
        decoder.decode_vec(data, &mut layout.art)?;
        layout.embedded += 1;
        Some([start, layout.art.len()])
    } else {
        if !uri.is_empty() {
            layout.links.push(uri.into());
        }
        None
    };
    let mut bounds = None;
    if let Some(b) = path(el, &["Properties", "GraphicBounds"]) {
        let read = |k| num(b.attribute(k).unwrap_or("")).context("Non-numeric graphic bounds");
        bounds = Some([read("Left")?, read("Top")?, read("Right")?, read("Bottom")?]);
    }
    Ok(Some(Image {
        id: el.attribute("Self").map(str::to_owned),
        uri: uri.into(),
        offset,
        bounds,
        transform: compose(matrix, transform(el)),
    }))
}

fn text_frame(c: &Catalog, el: Node<'_, '_>, style: &Props, paths: &[Path]) -> Option<Frame> {
    if el
        .attribute("PreviousTextFrame")
        .is_some_and(|s| !s.is_empty() && s != "n")
    {
        return None;
    }
    let story = el.attribute("ParentStory")?.to_owned();
    let name = el
        .attribute("Name")
        .filter(|s| !s.starts_with("$ID/"))
        .unwrap_or("")
        .into();
    let direct = child(el, "TextFramePreference")
        .map(Props::from)
        .unwrap_or_default();
    let mut prefs = vec![&direct];
    prefs.extend(c.chain(style.get("AppliedObjectStyle"), "ObjectStyle", true));
    let attr = |k| prefs.iter().find_map(|p| p.get(k));
    let center = attr("VerticalJustification") == Some("CenterAlign");
    let embox = attr("FirstBaselineOffset") == Some("EmboxHeight");
    let insets = prefs.iter().find_map(|p| p.inset()).unwrap_or_default();
    let glow = path(el, &["ContentTransparencySetting", "OuterGlowSetting"])
        .filter(|n| {
            n.attribute("Applied") == Some("true") && n.attribute("Technique") == Some("Precise")
        })
        .map(|n| Glow {
            color: c
                .color(n.attribute("EffectColor").unwrap_or(""), None)
                .unwrap_or(Color::WHITE),
            size: n.attribute("Size").and_then(num).unwrap_or(0.),
            opacity: n.attribute("Opacity").and_then(num).unwrap_or(75.),
        });
    Some(Frame {
        story,
        name,
        insets,
        glow,
        local: bounds(paths, IDENTITY)?,
        center,
        embox,
    })
}

#[derive(Clone, Copy)]
struct Group<'a> {
    matrix: Matrix,
    layer: Option<&'a str>,
    hidden: bool,
    depth: u8,
}
struct Scene<'a> {
    c: &'a Catalog,
    layout: &'a mut Layout,
    start: usize,
}
impl Scene<'_> {
    fn walk<'a>(&mut self, group: Group<'a>, parent: Node<'a, '_>) -> Result<()> {
        ensure!(group.depth < 96, "Deep IDML group");
        for el in parent.children().filter(Node::is_element) {
            let tag = el.tag_name().name();
            if !matches!(
                tag,
                "Rectangle" | "Oval" | "Polygon" | "GraphicLine" | "TextFrame" | "Group"
            ) {
                continue;
            }
            let layer = el
                .attribute("ItemLayer")
                .filter(|s| !s.is_empty())
                .or(group.layer);
            let hidden = group.hidden || el.attribute("Visible") == Some("false");
            let matrix = compose(group.matrix, transform(el));
            ensure!(
                matrix.iter().all(|v| v.is_finite() && v.abs() < 1e12),
                "Invalid group transform"
            );
            if tag == "Group" {
                self.walk(
                    Group {
                        matrix,
                        layer,
                        hidden,
                        depth: group.depth + 1,
                    },
                    el,
                )?;
                continue;
            }
            let graphic = picture(self.layout, el, matrix)?;
            let contour = paths(el)?;
            let Some(rect) = bounds(&contour, matrix) else {
                continue;
            };
            let middle = rect.center();
            let pages = &mut self.layout.pages[self.start..];
            let best = pages
                .iter()
                .map(|p| p.bounds.distance_from(middle, inverse(p.transform)))
                .fold(400., f64::min);
            if best >= 400. {
                continue;
            }
            let index = self.layout.items.len();
            ensure!(index < ITEM_LIMIT, "Too many IDML objects");
            for page in pages {
                if page.bounds.distance_from(middle, inverse(page.transform)) <= best {
                    page.items.push(index);
                }
            }
            let c = self.c;
            let (rank, on) = layer
                .and_then(|id| c.layers.get(id))
                .copied()
                .unwrap_or((0, true));
            let shown = on && !hidden;
            let props = Props::from(el);
            let style = c.item(&props);
            let fill = c.color(
                style.get("FillColor").unwrap_or(""),
                style.get("FillTint").and_then(num),
            );
            let outline = c.color(
                style.get("StrokeColor").unwrap_or(""),
                style.get("StrokeTint").and_then(num),
            );
            let weight = style.get("StrokeWeight").and_then(num).unwrap_or(0.);
            let opacity = path(el, &["TransparencySetting", "BlendingSetting"])
                .and_then(|n| n.attribute("Opacity"))
                .and_then(num)
                .map_or(1., |v| (v / 100.).clamp(0., 1.));
            let frame = if tag == "TextFrame" {
                text_frame(c, el, &props, &contour)
            } else {
                None
            };
            self.layout.items.push(Item {
                id: el.attribute("Self").context("No item id")?.into(),
                tag: tag.into(),
                transform: matrix,
                shown,
                rank,
                paths: contour,
                opacity,
                fill,
                outline,
                weight,
                graphic,
                frame,
            });
        }
        Ok(())
    }
}
pub(super) fn read(layout: &mut Layout, spread: Node<'_, '_>, c: &Catalog) -> Result<()> {
    let start = layout.pages.len();
    let mut names = std::collections::HashSet::new();
    for el in spread.children().filter(|n| n.has_tag_name("Page")) {
        let id = el.attribute("Self").context("Missing IDML page id")?;
        ensure!(
            names.insert(id) && layout.pages.len() < 4096 && layout.pages.len() - start < 128,
            "Invalid IDML page list"
        );
        let name = el
            .attribute("Name")
            .filter(|s| !s.is_empty())
            .map_or_else(|| (layout.pages.len() + 1).to_string(), str::to_owned);
        let transform = transform(el);
        let bounds = Bounds::page(el)?;
        layout.pages.push(Page {
            id: id.into(),
            name,
            bounds,
            transform,
            items: vec![],
        });
    }
    let mut scene = Scene { c, layout, start };
    scene.walk(
        Group {
            matrix: IDENTITY,
            layer: None,
            hidden: false,
            depth: 0,
        },
        spread,
    )?;
    for page in &mut scene.layout.pages[start..] {
        page.items.sort_by_key(|&i| scene.layout.items[i].rank);
    }
    Ok(())
}
