use super::{BUDGET, DEPTH, Format, SIGNATURE};
use anyhow::{Context, Result, bail, ensure};
use serde_json::Value as V;
fn list(v: &V) -> Result<&[V]> {
    if v.is_null() {
        return Ok(&[]);
    }
    Ok(v.as_array().context("Expected list")?)
}
fn text(v: &V) -> Result<&str> {
    if v.is_null() {
        Ok("")
    } else {
        v.as_str().context("Expected string")
    }
}
fn yes(v: &V) -> Result<bool> {
    if v.is_null() {
        Ok(false)
    } else {
        v.as_bool().context("Expected flag")
    }
}
fn unsigned(v: &V) -> Result<u32> {
    if v.is_null() {
        Ok(0)
    } else {
        Ok(v.as_i64().context("Expected integer")? as u32)
    }
}
struct Writer {
    out: Vec<u8>,
    legacy: bool,
}
impl Writer {
    fn u16(&mut self, n: u16) {
        self.out.extend_from_slice(&n.to_be_bytes());
    }
    fn u32(&mut self, n: u32) {
        self.out.extend_from_slice(&n.to_be_bytes());
    }
    fn latin(&mut self, s: &str) -> Result<()> {
        if s.is_ascii() {
            self.out.extend_from_slice(s.as_bytes());
        } else {
            for c in s.chars() {
                self.out.push(u8::try_from(u32::from(c))?);
            }
        }
        Ok(())
    }
    fn code(&mut self, code: &str) -> Result<()> {
        ensure!(code.chars().count() == 4, "Invalid four-byte code");
        self.latin(code)
    }
    fn id(&mut self, v: &V) -> Result<()> {
        let id = text(v)?;
        ensure!(!id.is_empty(), "Missing ID");
        if self.legacy {
            return self.code(id);
        }
        if id.chars().count() == 4 {
            self.u32(0);
            self.latin(id)
        } else {
            self.label(id.strip_prefix("str:").unwrap_or(id))
        }
    }
    fn label(&mut self, s: &str) -> Result<()> {
        self.u32(s.chars().count() as u32);
        self.latin(s)
    }
    fn unicode(&mut self, v: &V, key: &str) -> Result<()> {
        let s = text(&v[key])?;
        let terminated = !list(&v["bare"])?.iter().any(|name| name == key);
        self.u32(s.encode_utf16().count() as u32 + u32::from(terminated));
        if s.is_ascii() {
            for &b in s.as_bytes() {
                self.out.extend_from_slice(&[0, b]);
            }
        } else {
            for unit in s.encode_utf16() {
                self.u16(unit);
            }
        }
        if terminated {
            self.u16(0);
        }
        Ok(())
    }
    fn class(&mut self, v: &V) -> Result<()> {
        if !self.legacy {
            self.unicode(v, "name")?;
        }
        self.id(&v["classId"])
    }
    fn hex(&mut self, v: &V) -> Result<()> {
        let s = text(v)?.as_bytes();
        let (chunks, rest) = s.as_chunks::<2>();
        ensure!(rest.is_empty(), "Odd hex length");
        for &[a, b] in chunks {
            let hi = char::from(a).to_digit(16).context("Not hex")?;
            let lo = char::from(b).to_digit(16).context("Not hex")?;
            self.out.push((hi * 16 + lo) as u8);
        }
        Ok(())
    }
    fn double(&mut self, v: &V, bits: &V) -> Result<()> {
        if !bits.is_null() {
            ensure!(text(bits)?.len() == 16, "Invalid double");
            self.hex(bits)
        } else {
            self.out
                .extend_from_slice(&v.as_f64().context("Missing number")?.to_be_bytes());
            Ok(())
        }
    }
    fn descriptor(&mut self, v: &V, depth: usize, kind: &str) -> Result<()> {
        ensure!(depth <= DEPTH, "Too deep");
        if !self.legacy && kind == "ObAr" {
            self.u32(unsigned(&v["prefix"])?);
        }
        if !self.legacy || !kind.is_empty() {
            self.class(v)?;
        }
        if self.legacy && kind == "ObAr" {
            self.u32(unsigned(&v["prefix"])?);
        }
        let items = list(&v["items"])?;
        self.u32(items.len() as u32);
        for pair in items {
            let [id, value] = list(pair)? else {
                bail!("Expected key and value")
            };
            self.id(id)?;
            self.value(value, depth + 1)?;
        }
        Ok(())
    }
    fn value(&mut self, v: &V, depth: usize) -> Result<()> {
        ensure!(depth <= DEPTH && self.out.len() < BUDGET, "Too many items");
        let kind = text(&v["type"])?;
        self.code(kind)?;
        let value = &v["value"];
        match kind {
            "obj " => {
                let refs = list(&v["refs"])?;
                self.u32(refs.len() as u32);
                for part in refs {
                    let form = text(&part["form"])?;
                    self.code(form)?;
                    self.class(part)?;
                    match form {
                        "prop" => self.id(&part["key"])?,
                        "Clss" => (),
                        "Enmr" => {
                            self.id(&part["enumType"])?;
                            self.id(&part["value"])?;
                        }
                        "rele" => self.u32(unsigned(&part["offset"])?),
                        "Idnt" => self.u32(unsigned(&part["id"])?),
                        "indx" => self.u32(unsigned(&part["index"])?),
                        "name" => self.unicode(part, "value")?,
                        _ => bail!("Bad reference"),
                    }
                }
            }
            "Objc" | "GlbO" | "ObAr" => self.descriptor(v, depth + 1, kind)?,
            "VlLs" => {
                let values = list(&v["values"])?;
                self.u32(values.len() as u32);
                for child in values {
                    self.value(child, depth + 1)?;
                }
            }
            "doub" | "UntF" => {
                if kind == "UntF" {
                    self.code(text(&v["unit"])?)?;
                }
                self.double(value, &v["bits"])?;
            }
            "UnFl" => {
                self.code(text(&v["unit"])?)?;
                let values = list(&v["values"])?;
                self.u32(values.len() as u32);
                for (i, n) in values.iter().enumerate() {
                    self.double(n, &v["bits"][i])?;
                }
            }
            "TEXT" => self.unicode(v, "value")?,
            "enum" => {
                self.id(&v["enumType"])?;
                self.id(value)?;
            }
            "long" => self.u32(unsigned(value)?),
            "comp" => {
                let x = if let Some(str) = value.as_str() {
                    str.parse::<i128>()? as i64
                } else {
                    value.as_i64().context("Invalid 64-bit integer")?
                };
                self.out.extend_from_slice(&x.to_be_bytes());
            }
            "bool" => self.out.push(if v.get("byte").is_some() {
                unsigned(&v["byte"])? as u8
            } else {
                u8::from(yes(value)?)
            }),
            "type" | "GlbC" => self.class(v)?,
            "alis" | "Pth " | "tdta" => {
                self.u32((text(&v["data"])?.len() / 2) as u32);
                self.hex(&v["data"])?;
            }
            _ => bail!("Bad type"),
        }
        Ok(())
    }
    fn step(&mut self, v: &V) -> Result<()> {
        self.out.push(yes(&v["expanded"])? as u8);
        self.out.push(u8::from(v["enabled"] != false));
        self.out.push(yes(&v["withDialog"])? as u8);
        self.out.push(unsigned(&v["dialogOptions"])? as u8);
        let kind = match text(&v["eventType"])? {
            "" => "TEXT",
            tag => tag,
        };
        self.code(kind)?;
        let event = v["event"].as_str().context("Event")?;
        match kind {
            "TEXT" => self.label(event)?,
            "long" => self.code(event)?,
            _ => bail!("Unknown event type"),
        }
        self.label(text(&v["dictionaryName"])?)?;
        if v["descriptor"].is_null() {
            self.u32(0);
        } else {
            self.u32(u32::MAX);
            self.descriptor(&v["descriptor"], 0, "")?;
        }
        Ok(())
    }
    fn set(&mut self, v: &V) -> Result<()> {
        self.unicode(v, "name")?;
        self.out.push(yes(&v["expanded"])? as u8);
        let actions = list(&v["actions"])?;
        self.u32(actions.len() as u32);
        for a in actions {
            self.u16(unsigned(&a["index"])? as u16);
            self.out.push(yes(&a["shiftKey"])? as u8);
            self.out.push(yes(&a["commandKey"])? as u8);
            self.u16(unsigned(&a["colorIndex"])? as u16);
            self.unicode(a, "name")?;
            self.out.push(yes(&a["expanded"])? as u8);
            let steps = list(&a["items"])?;
            self.u32(steps.len() as u32);
            for s in steps {
                self.step(s)?;
            }
        }
        Ok(())
    }
    fn actions(&mut self, v: &V, palette: bool) -> Result<()> {
        let version = if palette || v.get("version").is_none() {
            16
        } else {
            unsigned(&v["version"])?
        };
        ensure!(version == 12 || version == 16, "Bad version");
        self.legacy = version == 12;
        self.u32(version);
        if palette {
            let sets = list(&v["sets"])?;
            self.u32(sets.len() as u32);
            for set in sets {
                self.set(set)?;
            }
        } else {
            self.set(v)?;
            for set in list(&v["moreSets"])? {
                self.set(set)?;
            }
        }
        self.hex(&v["trailing"])
    }
    fn versioned(&mut self, v: &V) -> Result<()> {
        self.u32(16);
        self.descriptor(v, 0, "")
    }
    fn close_length(&mut self, at: usize) {
        let size = (self.out.len() - at - 4) as u32;
        self.out[at..at + 4].copy_from_slice(&size.to_be_bytes());
    }
    fn styles(&mut self, v: &V) -> Result<()> {
        let styles = list(&v["styles"])?;
        ensure!(styles.len() <= 10_000, "Style count");
        self.out.extend_from_slice(SIGNATURE);
        self.u32(0);
        self.u32(styles.len() as u32);
        for s in styles {
            let at = self.out.len();
            self.u32(0);
            self.versioned(&s["identity"])?;
            self.versioned(&s["style"])?;
            self.out.resize(self.out.len().next_multiple_of(4), 0);
            self.close_length(at);
        }
        if !v["tree"].is_null() {
            self.out.extend_from_slice(b"8BIMphry");
            let at = self.out.len();
            self.u32(0);
            self.versioned(&v["tree"])?;
            self.close_length(at);
        }
        Ok(())
    }
}
pub(super) fn encode(v: &V, kind: Format) -> Result<Vec<u8>> {
    ensure!(v.is_object(), "Missing preset");
    let mut w = Writer {
        out: Vec::new(),
        legacy: false,
    };
    match kind {
        Format::Swatches => return super::swatches::write(v),
        Format::Exchange => bail!("Read-only format"),
        Format::Styles => w.styles(v)?,
        Format::Descriptor => w.descriptor(v, 0, "")?,
        Format::Actions | Format::Palette => w.actions(v, kind == Format::Palette)?,
    }
    ensure!(w.out.len() <= BUDGET, "Too large");
    Ok(w.out)
}
