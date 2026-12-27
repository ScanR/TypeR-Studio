//! Photoshop Actions, descriptor streams and Styles. Check every count
//! against the remaining input before reserving space. Preserve IDs and
//! field order (including duplicate keys) as pairs, not as JSON maps.
use super::{BUDGET, DEPTH, Format, dump};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value as V, json};
struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
    legacy: bool,
    remaining: usize,
    ranges: bool,
}
impl<'a> Reader<'a> {
    #[inline]
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let at = self.at;
        ensure!(n <= self.bytes.len() - at, "Short preset at {at}");
        self.at += n;
        Ok(&self.bytes[at..self.at])
    }
    #[inline]
    fn reserve(&mut self, n: usize) -> Result<()> {
        self.remaining = self
            .remaining
            .checked_sub(n)
            .context("Preset too complex")?;
        Ok(())
    }
    fn u8(&mut self) -> Result<u8> {
        Ok(self.take(1)?[0])
    }
    fn u16(&mut self) -> Result<u16> {
        Ok(u16::from_be_bytes(self.take(2)?.try_into().unwrap()))
    }
    fn u32(&mut self) -> Result<u32> {
        Ok(u32::from_be_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn count(&mut self, min: usize) -> Result<usize> {
        let n = self.u32()? as usize;
        ensure!(
            n <= (self.bytes.len() - self.at) / min,
            "Invalid item count"
        );
        self.reserve(n)?;
        Ok(n)
    }
    fn latin(&mut self, n: usize) -> Result<String> {
        self.reserve(n)?;
        let bytes = self.take(n)?;
        if bytes.is_ascii() {
            return Ok(std::str::from_utf8(bytes)?.to_owned());
        }
        Ok(bytes.iter().map(|&v| char::from(v)).collect())
    }
    fn label(&mut self) -> Result<String> {
        let n = self.u32()? as usize;
        self.latin(n)
    }
    fn id(&mut self) -> Result<String> {
        let n = if self.legacy { 0 } else { self.u32()? as usize };
        if n == 0 {
            return self.latin(4);
        }
        let mut id = self.latin(n)?;
        if n == 4 || id.starts_with("str:") {
            id.insert_str(0, "str:");
        }
        Ok(id)
    }
    fn text(&mut self, v: &mut V, key: &str) -> Result<()> {
        let n = self.count(2)?;
        let raw = self.take(n * 2)?;
        let end = if raw.ends_with(&[0, 0]) {
            n - 1
        } else {
            if v.get("bare").is_none() {
                v["bare"] = V::Array(Vec::with_capacity(2));
            }
            v["bare"].as_array_mut().unwrap().push(V::from(key));
            n
        };
        let units = raw[..2 * end]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|u| u16::from_be_bytes(*u));
        let text = char::decode_utf16(units).collect::<Result<String, _>>()?;
        v[key] = V::from(text);
        Ok(())
    }
    fn class(&mut self, d: &mut V) -> Result<()> {
        if self.legacy {
            d["name"] = V::from("");
        } else {
            self.text(d, "name")?;
        }
        d["classId"] = V::from(self.id()?);
        Ok(())
    }
    fn descriptor(&mut self, d: &mut V, depth: usize, kind: &str) -> Result<()> {
        ensure!(depth <= DEPTH, "Descriptor too deep");
        if kind == "ObAr" && !self.legacy {
            d["prefix"] = self.u32()?.into();
        }
        if self.legacy && kind.is_empty() {
            d["name"] = V::from("");
            d["classId"] = V::from("null");
        } else {
            self.class(d)?;
        }
        if kind == "ObAr" && self.legacy {
            d["prefix"] = self.u32()?.into();
        }
        let n = self.count(if self.legacy { 8 } else { 9 })?;
        let mut items = Vec::with_capacity(n.min(256));
        for _ in 0..n {
            self.reserve(144)?;
            let id = self.id()?;
            items.push(V::Array(vec![id.into(), self.value(depth + 1)?]));
        }
        d["items"] = V::Array(items);
        Ok(())
    }
    fn bare_descriptor(&mut self) -> Result<V> {
        let mut d = V::Null;
        self.descriptor(&mut d, 0, "")?;
        Ok(d)
    }
    fn versioned(&mut self) -> Result<V> {
        ensure!(self.u32()? == 16, "Bad descriptor version");
        self.bare_descriptor()
    }
    fn reference(&mut self) -> Result<V> {
        self.reserve(128)?;
        let form = self.latin(4)?;
        let mut v = V::Null;
        self.class(&mut v)?;
        match form.as_str() {
            "prop" => v["key"] = self.id()?.into(),
            "Clss" => (),
            "Enmr" => {
                v["enumType"] = self.id()?.into();
                v["value"] = self.id()?.into();
            }
            "rele" => v["offset"] = (self.u32()? as i32).into(),
            "Idnt" => v["id"] = self.u32()?.into(),
            "indx" => v["index"] = self.u32()?.into(),
            "name" => self.text(&mut v, "value")?,
            _ => bail!("Unknown reference"),
        }
        v["form"] = form.into();
        Ok(v)
    }
    fn double(&mut self) -> Result<(V, Option<V>)> {
        let raw = self.take(8)?;
        let x = f64::from_be_bytes(raw.try_into().unwrap());
        let bits = (!x.is_finite() || x.to_bits() == (-0f64).to_bits()).then(|| V::from(dump(raw)));
        Ok((V::from(x), bits))
    }
    fn value(&mut self, depth: usize) -> Result<V> {
        ensure!(depth <= DEPTH, "Descriptor too deep");
        self.reserve(80)?;
        let kind = self.latin(4)?;
        let mut v = V::Null;
        match kind.as_str() {
            "obj " => {
                let n = self.count(8)?;
                let mut refs = Vec::with_capacity(n.min(128));
                for _ in 0..n {
                    refs.push(self.reference()?);
                }
                v["refs"] = V::Array(refs);
            }
            "Objc" | "GlbO" | "ObAr" => self.descriptor(&mut v, depth + 1, &kind)?,
            "VlLs" => {
                let n = self.count(4)?;
                let mut vals = Vec::with_capacity(n.min(256));
                for _ in 0..n {
                    vals.push(self.value(depth + 1)?);
                }
                v["values"] = V::Array(vals);
            }
            "doub" | "UntF" => {
                if kind == "UntF" {
                    v["unit"] = self.latin(4)?.into();
                }
                let (x, b) = self.double()?;
                v["value"] = x;
                if let Some(bits) = b {
                    v["bits"] = bits;
                }
            }
            "UnFl" => {
                v["unit"] = self.latin(4)?.into();
                let n = self.count(8)?;
                self.reserve(n * 32)?;
                let mut vals = Vec::with_capacity(n);
                let mut bits = None;
                for i in 0..n {
                    let (x, b) = self.double()?;
                    vals.push(x);
                    if let Some(b) = b {
                        bits.get_or_insert_with(|| vec![V::Null; n])[i] = b;
                    }
                }
                v["values"] = V::Array(vals);
                if let Some(bits) = bits {
                    v["bits"] = V::Array(bits);
                }
            }
            "TEXT" => self.text(&mut v, "value")?,
            "enum" => {
                v["enumType"] = self.id()?.into();
                v["value"] = self.id()?.into();
            }
            "long" => v["value"] = (self.u32()? as i32).into(),
            "comp" => {
                let x = i64::from_be_bytes(self.take(8)?.try_into().unwrap());
                v["value"] = if x.unsigned_abs() < (1 << 53) {
                    V::from(x)
                } else {
                    V::from(x.to_string())
                };
            }
            "bool" => {
                let b = self.u8()?;
                v["value"] = V::Bool(b != 0);
                if b > 1 {
                    v["byte"] = b.into();
                }
            }
            "type" | "GlbC" => self.class(&mut v)?,
            "alis" | "Pth " | "tdta" => {
                let n = self.count(1)?;
                self.reserve(n)?;
                if self.ranges {
                    let start = self.at;
                    self.take(n)?;
                    v["start"] = start.into();
                    v["end"] = self.at.into();
                } else {
                    v["data"] = dump(self.take(n)?).into();
                }
            }
            _ => bail!("Unknown descriptor type"),
        }
        v["type"] = kind.into();
        Ok(v)
    }
    fn step(&mut self) -> Result<V> {
        self.reserve(260)?;
        let expanded = self.u8()? != 0;
        let enabled = self.u8()? != 0;
        let with_dialog = self.u8()? != 0;
        let options = self.u8()?;
        let kind = self.latin(4)?;
        let event = match kind.as_str() {
            "TEXT" => self.label()?,
            "long" => self.latin(4)?,
            _ => bail!("Unknown event"),
        };
        let dictionary = self.label()?;
        let mut step = json!({"expanded":expanded,"enabled":enabled,"withDialog":with_dialog,
            "dialogOptions":options,"eventType":kind,"event":event,"dictionaryName":dictionary});
        step["descriptor"] = match self.u32()? {
            u32::MAX => self.bare_descriptor()?,
            0 => V::Null,
            _ => bail!("Bad descriptor flag"),
        };
        Ok(step)
    }
    fn set(&mut self) -> Result<V> {
        self.reserve(96)?;
        let mut set = V::Null;
        self.text(&mut set, "name")?;
        set["expanded"] = V::Bool(self.u8()? != 0);
        let count = self.count(15)?;
        let mut actions = Vec::with_capacity(count.min(128));
        for _ in 0..count {
            self.reserve(260)?;
            let mut action = V::Null;
            action["index"] = self.u16()?.into();
            action["shiftKey"] = V::Bool(self.u8()? != 0);
            action["commandKey"] = V::Bool(self.u8()? != 0);
            action["colorIndex"] = self.u16()?.into();
            self.text(&mut action, "name")?;
            action["expanded"] = V::Bool(self.u8()? != 0);
            let n = self.count(20)?;
            let mut items = Vec::with_capacity(n.min(256));
            for _ in 0..n {
                items.push(self.step()?);
            }
            action["items"] = V::Array(items);
            actions.push(action);
        }
        set["actions"] = V::Array(actions);
        Ok(set)
    }
    fn actions(&mut self, palette: bool) -> Result<V> {
        let version = self.u32()?;
        self.legacy = version == 12 && !palette;
        ensure!(version == 16 || self.legacy, "Unknown action format");
        let mut file = if palette {
            let n = self.count(9)?;
            let mut sets = Vec::with_capacity(n.min(64));
            for _ in 0..n {
                sets.push(self.set()?);
            }
            let mut p = V::Null;
            p["sets"] = V::Array(sets);
            p
        } else {
            self.set()?
        };
        file["version"] = version.into();
        let mut extra = Vec::new();
        while !palette && self.at < self.bytes.len() {
            let at = self.at;
            match self.set() {
                Ok(set) => extra.push(set),
                Err(_) => {
                    self.at = at;
                    break;
                }
            }
        }
        if !extra.is_empty() {
            file["moreSets"] = V::Array(extra);
        }
        if self.at < self.bytes.len() {
            self.reserve(2 * (self.bytes.len() - self.at))?;
            file["trailing"] = dump(&self.bytes[self.at..]).into();
        }
        Ok(file)
    }
    fn styles(&mut self) -> Result<V> {
        ensure!(self.take(8)? == super::SIGNATURE, "Not a styles file");
        let patterns = self.u32()? as usize;
        self.take(patterns)?;
        let count = self.count(4)?;
        ensure!(count <= 10_000, "Style count");
        let mut styles = Vec::with_capacity(count);
        for _ in 0..count {
            let len = self.u32()? as usize;
            let block = self.take(len)?;
            let mut part = Self {
                bytes: block,
                at: 0,
                legacy: false,
                remaining: self.remaining,
                ranges: self.ranges,
            };
            let identity = part.versioned()?;
            let style = part.versioned()?;
            self.remaining = part.remaining;
            self.at = (self.at + ((4 - len % 4) % 4)).min(self.bytes.len());
            let mut row = V::Null;
            row["identity"] = identity;
            row["style"] = style;
            styles.push(row);
        }
        let mut out = V::Null;
        out["styles"] = V::Array(styles);
        out["tree"] = self.tree().unwrap_or(V::Null);
        Ok(out)
    }
    fn tree(&mut self) -> Result<V> {
        ensure!(self.take(8)? == b"8BIMphry", "No groups");
        let len = self.u32()? as usize;
        let block = self.take(len)?;
        Self {
            bytes: block,
            at: 0,
            legacy: false,
            remaining: self.remaining,
            ranges: self.ranges,
        }
        .versioned()
    }
}

// Layer descriptors share the action format, but the EngineData
// payload may contain an entire dialogue. Keep its original byte range.
pub(crate) fn embedded(bytes: &[u8]) -> Result<(V, usize)> {
    let mut r = Reader {
        bytes,
        at: 0,
        legacy: false,
        remaining: BUDGET,
        ranges: true,
    };
    let value = r.versioned()?;
    Ok((value, r.at))
}

pub(super) fn decode(bytes: &[u8], kind: Format) -> Result<V> {
    let mut r = Reader {
        bytes,
        at: 0,
        legacy: false,
        remaining: BUDGET,
        ranges: false,
    };
    match kind {
        Format::Swatches | Format::Exchange => {
            super::swatches::read(bytes, kind == Format::Exchange)
        }
        Format::Styles => r.styles(),
        Format::Palette | Format::Actions => r.actions(kind == Format::Palette),
        Format::Descriptor => {
            let out = r.bare_descriptor()?;
            ensure!(r.at == bytes.len(), "Unexpected trailer");
            Ok(out)
        }
    }
}
