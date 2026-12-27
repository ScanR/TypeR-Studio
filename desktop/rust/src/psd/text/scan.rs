//! Decode a PSD text tree from the compact (pixel-free) stream in the
//! native file reader. Unsupported descriptor types, legacy text layers
//! and incomplete resources go back to the existing PSD reader.
use super::{layer, read};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};

#[derive(Clone, Copy)]
struct Bytes<'a> {
    src: &'a [u8],
    large: bool,
}
impl<'a> Bytes<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let (first, rest) = self
            .src
            .split_at_checked(n)
            .context("Truncated PSD resource")?;
        self.src = rest;
        Ok(first)
    }
    fn u16(&mut self) -> Result<u16> {
        Ok(u16::from_be_bytes(self.take(2)?.try_into()?))
    }
    fn u32(&mut self) -> Result<u32> {
        Ok(u32::from_be_bytes(self.take(4)?.try_into()?))
    }
    fn double(&mut self) -> Result<f64> {
        let v = f64::from_be_bytes(self.take(8)?.try_into()?);
        ensure!(v.is_finite(), "Invalid PSD transform");
        Ok(v)
    }
    fn section(&mut self, wide: bool) -> Result<Self> {
        let n = if wide {
            usize::try_from(u64::from_be_bytes(self.take(8)?.try_into()?))?
        } else {
            self.u32()? as usize
        };
        Ok(Self {
            src: self.take(n)?,
            large: self.large,
        })
    }
    fn name(&mut self, alignment: usize) -> Result<String> {
        let n = self.take(1)?[0] as usize;
        let s = self.take(n)?;
        self.take((n + 1).next_multiple_of(alignment) - n - 1)?;
        Ok(s.iter().copied().map(char::from).collect())
    }
    fn unicode(&mut self) -> Result<String> {
        let n = self.u32()? as usize;
        ensure!(n <= 65536, "Layer name too long");
        let text = self
            .take(2 * n)?
            .as_chunks::<2>()
            .0
            .iter()
            .map(|b| u16::from_be_bytes(*b));
        let mut s = char::decode_utf16(text).collect::<Result<String, _>>()?;
        if s.ends_with('\0') {
            s.pop();
        }
        Ok(s)
    }
    fn descriptor(&mut self) -> Result<Value> {
        let (value, n) = crate::presets::embedded(self.src)?;
        self.take(n)?;
        Ok(value)
    }
    fn tag(&mut self, alignment: usize) -> Result<(&'a [u8], Self)> {
        let signature = self.take(4)?;
        ensure!(
            matches!(signature, b"8BIM" | b"8B64"),
            "Unexpected PSD record"
        );
        let key = self.take(4)?;
        let wide = signature == b"8B64" || self.large && super::super::metadata::wide_key(key);
        let payload = self.section(wide)?;
        let n = payload.src.len();
        self.take(n.next_multiple_of(alignment) - n)?;
        Ok((key, payload))
    }
}

fn lookup<'a>(d: &'a Value, name: &str) -> Option<&'a Value> {
    d["items"].as_array()?.iter().rev().find_map(|v| {
        let id = v[0].as_str()?;
        (id.strip_prefix("str:").unwrap_or(id) == name).then_some(&v[1])
    })
}
fn value<'a>(d: &'a Value, name: &str) -> &'a Value {
    lookup(d, name).map_or(&Value::Null, |v| &v["value"])
}

fn type_layer(mut data: Bytes<'_>) -> Result<Value> {
    ensure!(data.u16()? == 1, "Unknown type layer version");
    let mut transform = [0.; 6];
    for x in &mut transform {
        *x = data.double()?;
    }
    ensure!(data.u16()? == 50, "Unknown text version");
    let base = data.src;
    let props = data.descriptor()?;
    ensure!(data.u16()? == 1, "Unknown warp version");
    data.descriptor()?;
    data.take(16)?;
    let smooth = match value(&props, "AntA").as_str() {
        Some("Anno") => "none",
        Some("AnCr") => "crisp",
        Some("AnSt") => "strong",
        Some("AnSm") => "smooth",
        Some("antiAliasPlatformGray") => "platform",
        Some("antiAliasPlatformLCD") => "platformLCD",
        _ => "sharp",
    };
    let vertical = value(&props, "Ornt") == "Vrtc";
    let mut out = json!({
        "transform":transform,"text":value(&props,"Txt ").as_str().unwrap_or("").replace('\r',"\n"),
        "index":value(&props,"TextIndex").as_i64().unwrap_or(0),
        "antiAlias":smooth,"orientation":if vertical{"vertical"}else{"horizontal"}
    });
    if let Some(engine) = lookup(&props, "EngineData") {
        let position = |name: &str| {
            engine[name]
                .as_u64()
                .and_then(|n| usize::try_from(n).ok())
                .context("Missing engine data")
        };
        let bytes = base
            .get(position("start")?..position("end")?)
            .context("Invalid engine range")?;
        layer::apply(&mut out, bytes)?;
    }
    Ok(out)
}

fn number(d: &Value, key: &str) -> Result<f64> {
    value(d, key)
        .as_f64()
        .filter(|n| n.is_finite())
        .context("Non-numeric paint attribute")
}
fn percent(d: &Value, key: &str) -> Result<f64> {
    let Some(s) = lookup(d, key) else {
        return Ok(1.);
    };
    ensure!(s["unit"] == "#Prc", "Unknown percentage unit");
    Ok(number(d, key)? / 100.)
}
fn color(d: &Value) -> Result<Value> {
    let p = |key| number(d, key);
    let component = |key| p(key).map(|v| v * 255. / 100.);
    let signed = |key| p(key).map(|v| v / if v < 0. { 128. } else { 127. });
    Ok(if let Some(hue) = lookup(d, "H   ") {
        let max = match hue["unit"].as_str() {
            Some("#Ang") => 360.,
            Some("#Prc") => 100.,
            _ => bail!("Unknown hue"),
        };
        json!({"h":p("H   ")?/max,"s":p("Strt")?/100.,"b":p("Brgh")?/100.})
    } else if lookup(d, "Rd  ").is_some() {
        json!({"r":p("Rd  ")?,"g":p("Grn ")?,"b":p("Bl  ")?})
    } else if lookup(d, "Cyn ").is_some() {
        json!({"c":component("Cyn ")?,"m":component("Mgnt")?,"y":component("Ylw ")?,"k":component("Blck")?})
    } else if lookup(d, "Gry ").is_some() {
        json!({"k":component("Gry ")?})
    } else if lookup(d, "Lmnc").is_some() {
        json!({"l":p("Lmnc")?/100.,"a":signed("A   ")?,"b":signed("B   ")?})
    } else if lookup(d, "redFloat").is_some() {
        json!({"fr":p("redFloat")?,"fg":p("greenFloat")?,"fb":p("blueFloat")?})
    } else {
        bail!("Unsupported stroke color")
    })
}
fn stops(gradient: &Value, key: &str) -> Result<Vec<Value>> {
    let source = lookup(gradient, key)
        .and_then(|d| d["values"].as_array())
        .context("Missing gradient stops")?;
    ensure!(source.len() <= 4096, "Oversized gradient");
    source
        .iter()
        .map(|stop| {
            let mut item = json!({"location":number(stop,"Lctn")?/4096.});
            if key == "Clrs" {
                item["color"] = match lookup(stop, "Clr ") {
                    Some(d) => color(d)?,
                    None => json!({"r":0,"g":0,"b":0}),
                };
            } else {
                item["opacity"] = percent(stop, "Opct")?.into();
            }
            Ok(item)
        })
        .collect()
}
fn gradient(style: &Value, raw: &Value) -> Result<Value> {
    let kind = match value(style, "Type").as_str() {
        Some("Rdl ") => "radial",
        Some("Angl") => "angle",
        Some("Rflc") => "reflected",
        Some("Dmnd") => "diamond",
        _ => "linear",
    };
    let mut def =
        json!({"style":kind,"scale":percent(style,"Scl ")?,"reverse":value(style,"Rvrs")==true});
    if let Some(angle) = lookup(style, "Angl") {
        ensure!(angle["unit"] == "#Ang", "Unknown angle unit");
        def["angle"] = number(style, "Angl")?.into();
    }
    if value(raw, "GrdF") == "CstS" {
        def["type"] = "solid".into();
        def["colorStops"] = Value::Array(stops(raw, "Clrs")?);
        def["opacityStops"] = Value::Array(stops(raw, "Trns")?);
    } else {
        def["type"] = "noise".into();
    }
    Ok(def)
}
fn stroke(style: &Value) -> Result<Value> {
    let fill = match value(style, "PntT").as_str() {
        Some("GrFl") => "gradient",
        Some("Ptrn") => "pattern",
        _ => "color",
    };
    let side = match value(style, "Styl").as_str() {
        Some("InsF") => "inside",
        Some("CtrF") => "center",
        _ => "outside",
    };
    let mut out = json!({"position":side,"fillType":fill,"enabled":value(style,"enab")==true,
        "opacity":percent(style,"Opct")?});
    if let Some(size) = lookup(style, "Sz  ") {
        ensure!(
            matches!(
                size["unit"].as_str(),
                Some("#Pxl" | "#Pnt" | "#Mlm" | "#Pca" | "#Nne")
            ),
            "Unknown stroke units"
        );
        out["size"] = json!({"value":number(style,"Sz  ")?});
    }
    if let Some(paint) = lookup(style, "Clr ") {
        out["color"] = color(paint)?;
    }
    if let Some(paint) = lookup(style, "Grad") {
        out["gradient"] = gradient(style, paint)?;
    }
    Ok(out)
}

fn strokes(mut data: Bytes<'_>) -> Result<Option<Value>> {
    ensure!(data.u32()? == 0, "Unknown layer effects version");
    let effects = data.descriptor()?;
    let list = if let Some(group) = lookup(&effects, "frameFXMulti") {
        group["values"]
            .as_array()
            .context("Unknown stroke group")?
            .iter()
            .take(3)
            .map(stroke)
            .collect::<Result<Vec<_>>>()?
    } else if let Some(one) = lookup(&effects, "FrFX") {
        vec![stroke(one)?]
    } else {
        return Ok(None);
    };
    Ok(Some(json!({"stroke":list})))
}

struct Entry {
    kind: u32,
    data: Value,
}
fn record(r: &mut Bytes<'_>) -> Result<Entry> {
    r.take(16)?;
    let channels = r.u16()? as usize;
    ensure!(channels <= 64, "Unusual channel count");
    r.take(channels * if r.large { 10 } else { 6 })?;
    let blend = r.take(12)?;
    let mut more = r.section(false)?;
    more.section(false)?;
    more.section(false)?;
    let mut name = more.name(4)?;
    let mut kind = 0;
    let mut node = json!({"hidden":blend[10]&2!=0});
    let (mut text, mut effect, mut version) = (None, None, 0);
    while more.src.len() >= 12 {
        let (key, mut payload) = more.tag(2)?;
        match key {
            b"luni" => name = payload.unicode()?,
            b"lsct" | b"lsdk" => kind = payload.u32()?,
            b"TySh" => text = Some(payload),
            b"tySh" => bail!("Legacy layer text"),
            b"lfx2" | b"lmfx" | b"lfxs" => {
                effect = Some(payload);
                version = 2;
            }
            b"lrFX" if version == 0 => version = 1,
            _ => {}
        }
    }
    if let Some(data) = text {
        node["text"] = type_layer(data)?;
        if let Some(e) = effect {
            if let Some(decoded) = strokes(e)? {
                node["effects"] = decoded;
            }
        } else if version != 0 {
            bail!("Legacy layer effects")
        }
    }
    node["name"] = name.into();
    Ok(Entry { kind, data: node })
}
fn layers(mut data: Bytes<'_>) -> Result<Vec<Value>> {
    if data.src.is_empty() {
        return Ok(vec![]);
    }
    let count = (data.u16()? as i16).unsigned_abs() as usize;
    let mut stack: Vec<Vec<Value>> = Vec::new();
    let mut items = Vec::with_capacity(count.min(1024));
    for _ in 0..count {
        let Entry { kind, mut data } = record(&mut data)?;
        // Layer records on disk are in stacking order, so the end
        // marker precedes a group's contents, followed by its name.
        match kind {
            3 => {
                ensure!(stack.len() < 48, "Layer tree too deep");
                stack.push(items);
                items = vec![];
            }
            1 | 2 => {
                let parent = stack.pop().context("Extra group")?;
                data["children"] = Value::Array(items);
                items = parent;
                items.push(data);
            }
            0 => {
                if data.get("text").is_some() {
                    items.push(data);
                }
            }
            _ => bail!("Unrecognised group type"),
        }
    }
    ensure!(stack.is_empty(), "Unclosed group");
    Ok(items)
}
pub fn parse(bytes: &[u8]) -> Result<Value> {
    let mut r = Bytes {
        src: bytes,
        large: false,
    };
    ensure!(r.take(4)? == b"8BPS", "Unknown format");
    let version = r.u16()?;
    ensure!(version == 1 || version == 2, "Unknown PSD version");
    r.large = version == 2;
    r.take(8)?;
    let height = r.u32()?;
    let width = r.u32()?;
    let depth = r.u16()?;
    r.take(2)?;
    r.section(false)?;
    let mut resources = r.section(false)?;
    let mut resolution = 72.;
    while resources.src.len() >= 12 {
        ensure!(resources.take(4)? == b"8BIM", "Unknown image resource");
        let key = resources.u16()?;
        resources.name(2)?;
        let mut data = resources.section(false)?;
        if data.src.len() % 2 != 0 {
            resources.take(1)?;
        }
        if key == 1005 {
            resolution = f64::from(data.u32()?) / 65536.;
        }
    }
    let mut outer = r.section(r.large)?;
    let mut table = Bytes {
        src: &[],
        large: r.large,
    };
    let mut block = &[][..];
    if !outer.src.is_empty() {
        table = outer.section(r.large)?;
        if !outer.src.is_empty() {
            outer.section(false)?;
        }
        while outer.src.len() >= 12 {
            let (key, data) = outer.tag(4)?;
            match key {
                b"Txt2" => block = data.src,
                b"Lr16" if depth == 16 => table = data,
                b"Lr32" if depth == 32 => table = data,
                b"Layr" if depth == 8 => table = data,
                _ => {}
            }
        }
    }
    let spans = if block.is_empty() {
        Value::Array(vec![])
    } else {
        read::styles(block)?
    };
    Ok(
        json!({"width":width,"height":height,"imageResources":{"resolutionInfo":{"horizontalResolution":resolution}},
        "textBlock":spans,"children":layers(table)?}),
    )
}
