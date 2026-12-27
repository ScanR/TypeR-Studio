//! Font FixeR. The editor owns its original file. Reading and each new
//! export are independent, with no mutable font state across documents.
mod cff;
mod cmap;
mod glyf;
mod names;
#[cfg(target_os = "macos")]
pub(crate) mod preview;
#[cfg(target_os = "macos")]
pub(crate) mod system;
#[cfg(test)]
mod tests;
mod writer;
use super::{LIMIT, face_id};
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap};
type CodeMap = BTreeMap<u32, u16>;
type Tag = [u8; 4];

#[derive(Default, Copy, Clone, Deserialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
struct Point {
    x: i16,
    y: i16,
    #[serde(default)]
    on_curve: bool,
}

#[derive(Default, Deserialize)]
struct Glyph {
    width: u16,
    #[serde(skip)]
    lsb: Option<i16>,
    contours: Vec<Vec<Point>>,
}
struct Reader<'a>(&'a [u8]);
impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        self.0.split_off(..n).context("Short font")
    }
    fn u16(&mut self) -> Result<u16> {
        Ok(u16::from_be_bytes(self.take(2)?.try_into().unwrap()))
    }
    fn u32(&mut self) -> Result<u32> {
        Ok(u32::from_be_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn i16(&mut self) -> Result<i16> {
        Ok(self.u16()? as i16)
    }
}
fn u16_at(data: &[u8], i: usize) -> Result<u16> {
    Ok(u16::from_be_bytes(
        data.get(i..i + 2)
            .context("Font bounds")?
            .try_into()
            .unwrap(),
    ))
}
fn i16_at(data: &[u8], i: usize) -> Result<i16> {
    Ok(u16_at(data, i)? as i16)
}
fn u32_at(data: &[u8], i: usize) -> Result<u32> {
    Ok(u32::from_be_bytes(
        data.get(i..i + 4)
            .context("Font bounds")?
            .try_into()
            .unwrap(),
    ))
}
struct Tables<'a>(BTreeMap<Tag, &'a [u8]>);
impl<'a> Tables<'a> {
    fn from(font: &'a [u8]) -> Result<Self> {
        ensure!(
            font.len() <= LIMIT && matches!(font.get(..4), Some(b"\0\x01\0\0" | b"true" | b"OTTO")),
            "TrueType or CFF required"
        );
        let mut r = Reader(&font[4..]);
        let n = r.u16()?;
        ensure!((1..=512).contains(&n), "Font directory size");
        r.take(6)?;
        let mut tables = BTreeMap::new();
        let mut size = 0;
        for _ in 0..n {
            let tag: Tag = r.take(4)?.try_into().unwrap();
            r.take(4)?;
            let offset = r.u32()? as usize;
            let len = r.u32()? as usize;
            size += len;
            ensure!(size <= LIMIT, "Font tables too large");
            let data = font.get(offset..offset + len).context("Short font table")?;
            ensure!(tables.insert(tag, data).is_none(), "Duplicate table");
        }
        for tag in [b"CFF2", b"COLR", b"CBDT", b"sbix", b"SVG "] {
            ensure!(!tables.contains_key(tag), "Colour font");
        }
        Ok(Self(tables))
    }
    fn table(&self, tag: &Tag) -> Result<&'a [u8]> {
        self.0.get(tag).copied().context("Missing table")
    }
}

fn sfnt(data: &[u8]) -> Result<Cow<'_, [u8]>> {
    ensure!(data.len() <= LIMIT && data.len() >= 12, "Font length");
    let bytes = match &data[..4] {
        b"wOF2" => {
            ensure!(
                u32_at(data, 16)? as usize <= LIMIT && u16_at(data, 12)? <= 512,
                "WOFF2 length"
            );
            wuff::decompress_woff2(data).ok().context("WOFF2")?
        }
        b"wOFF" => {
            let count = u16_at(data, 12)? as usize;
            ensure!(count <= 512, "WOFF tables");
            let mut size = 0;
            for k in 0..count {
                size += u32_at(data, 44 + 20 * k + 12)? as usize;
            }
            ensure!(size <= LIMIT, "WOFF length");
            wuff::decompress_woff1_with_custom_z(data, &mut |source, size| {
                let mut out = vec![0; size];
                let len = libdeflater::Decompressor::new().zlib_decompress(source, &mut out)?;
                out.truncate(len);
                Ok(out)
            })
            .ok()
            .context("WOFF")?
        }
        _ => return Ok(Cow::Borrowed(data)),
    };
    ensure!(bytes.len() <= LIMIT, "Too large");
    Ok(Cow::Owned(bytes))
}
struct Face<'a> {
    tables: Tables<'a>,
    glyphs: Vec<Glyph>,
    codes: CodeMap,
    names: BTreeMap<u16, String>,
    em: u16,
}
impl<'a> Face<'a> {
    fn read(data: &'a [u8]) -> Result<Self> {
        let tables = Tables::from(data)?;
        let names = names::parse(tables.table(b"name")?)?;
        let em = u16_at(tables.table(b"head")?, 18)?;
        ensure!((16..=16384).contains(&em), "Unsupported EM");
        let glyphs = if tables.0.contains_key(b"CFF ") {
            cff::read(data)?
        } else {
            glyf::read(&tables)?
        };
        let codes = cmap::decode(tables.table(b"cmap")?, names::generated(&names))?;
        ensure!(
            codes.values().all(|&id| usize::from(id) < glyphs.len()),
            "Missing glyph"
        );
        Ok(Self {
            tables,
            glyphs,
            codes,
            names,
            em,
        })
    }

    fn apply(&mut self, edits: Vec<(u32, Glyph)>) -> Result<()> {
        let mut users = vec![0usize; self.glyphs.len()];
        for &id in self.codes.values() {
            users[id as usize] += 1;
        }
        for (code, glyph) in edits {
            ensure!(
                char::from_u32(code).is_some() && code != 65535,
                "Invalid character"
            );
            if let Some(&id) = self.codes.get(&code) {
                let i = id as usize;
                if users[i] == 1 {
                    self.glyphs[i] = glyph;
                    continue;
                }
                users[i] -= 1;
            }
            ensure!(self.glyphs.len() < 65535, "Too many glyphs");
            self.codes.insert(code, self.glyphs.len() as u16);
            self.glyphs.push(glyph);
            users.push(1);
        }
        Ok(())
    }

    fn packet(&self, source: &[u8]) -> Result<Vec<u8>> {
        let mut characters = vec![Vec::<u32>::new(); self.glyphs.len()];
        for (&code, &id) in self.codes.range(32..) {
            characters[id as usize].push(code);
        }
        let mut out = header(
            json!({"em":self.em,"name":names::metadata(&self.names),"sourceId":face_id(source)}),
        )?;
        let start = out.len();
        for (g, codes) in self.glyphs.iter().zip(characters) {
            if codes.is_empty() {
                continue;
            }
            out.extend_from_slice(&g.width.to_le_bytes());
            out.extend_from_slice(&u16::try_from(g.contours.len())?.to_le_bytes());
            out.extend_from_slice(&(codes.len() as u32).to_le_bytes());
            for code in codes {
                out.extend_from_slice(&code.to_le_bytes());
            }
            for ring in &g.contours {
                out.extend_from_slice(&u16::try_from(ring.len())?.to_le_bytes());
                for p in ring {
                    out.extend_from_slice(&p.x.to_le_bytes());
                    out.extend_from_slice(&p.y.to_le_bytes());
                    out.push(u8::from(p.on_curve));
                }
            }
        }
        ensure!(out.len() > start, "No letters");
        Ok(out)
    }
}
fn header(value: Value) -> Result<Vec<u8>> {
    let mut out = vec![0; 4];
    serde_json::to_writer(&mut out, &value)?;
    let len = out.len() as u32 - 4;
    out[..4].copy_from_slice(&len.to_le_bytes());
    Ok(out)
}
#[derive(Deserialize)]
struct Change {
    edits: Vec<(u32, Glyph)>,
    name: HashMap<String, String>,
}

pub(crate) fn run(action: &str, body: &[u8]) -> Result<Vec<u8>> {
    match action {
        "read" => {
            let source = sfnt(body)?;
            Face::read(&source)?.packet(&source)
        }
        "write" => {
            let mut r = Reader(body);
            let n = r.u32()? as usize;
            ensure!(n < 16 * 1024 * 1024, "Edit length");
            let edit: Change = serde_json::from_slice(r.take(n)?)?;
            let source = sfnt(r.0)?;
            let mut font = Face::read(&source)?;
            font.apply(edit.edits)?;
            names::update(&mut font.names, edit.name)?;
            let output = writer::save(&font)?;
            ttf_parser::Face::parse(&output, 0)?;
            let mut out = header(json!({"sourceId":face_id(&output)}))?;
            out.extend(output);
            Ok(out)
        }
        _ => bail!("Font operation"),
    }
}
