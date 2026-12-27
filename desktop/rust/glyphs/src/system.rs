//! System fonts with non-SFNT curves still use the same Rust layout and
//! rasterizer. Import just the unscaled paths of missing glyphs, batched
//! by shaped run. The slot is assigned by the host, never by a font table.
use crate::{path, programs::Face};
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use tiny_skia_path::Path;
use ttf_parser::{GlyphId, OutlineBuilder};

#[derive(Clone, Copy)]
pub(super) struct Box {
    pub min_x: f64,
    pub max_x: f64,
    pub min_y: f64,
    pub max_y: f64,
    pub offset: f64,
}

struct Curve {
    bounds: Box,
    path: Path,
}
#[derive(Default)]
struct Cache {
    shapes: BTreeMap<(u8, u16), Option<Curve>>,
    size: usize,
    buffer: Vec<u8>,
}
thread_local! {static PATHS:RefCell<Cache>=RefCell::default();}
#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "system")]
unsafe extern "C" {
    fn outlines(slot: u32, ids: *const u16, count: usize, out: *mut u8, room: usize) -> usize;
}

fn read_u32(data: &mut &[u8]) -> Option<u32> {
    let bytes = data.split_off(..4)?;
    Some(u32::from_le_bytes(bytes.try_into().ok()?))
}
fn parse(mut record: &[u8]) -> Option<Curve> {
    let next = |reader: &mut &[u8]| {
        let n = f32::from_bits(read_u32(reader)?);
        (n.abs() <= 65536.).then_some(n)
    };
    let mut coord = || next(&mut record).map(f64::from);
    let bounds = Box {
        min_x: coord()?,
        min_y: coord()?,
        max_x: coord()?,
        max_y: coord()?,
        offset: 0.,
    };
    let mut path = path::Shape::default();
    while let Some((&cmd, rest)) = record.split_first() {
        record = rest;
        let mut read = || next(&mut record);
        match cmd {
            1 => path.move_to(read()?, read()?),
            2 => path.line_to(read()?, read()?),
            3 => path.quad_to(read()?, read()?, read()?, read()?),
            4 => path.curve_to(read()?, read()?, read()?, read()?, read()?, read()?),
            5 => path.close(),
            _ => return None,
        }
    }
    Some(Curve {
        bounds,
        path: path.path()?,
    })
}
impl Cache {
    fn fetch(&mut self, slot: u8, ids: &[u16]) -> Option<()> {
        if ids.is_empty() {
            return Some(());
        }
        self.buffer.resize(self.buffer.len().max(65536), 0);
        #[cfg(target_arch = "wasm32")]
        let request = |buf: &mut [u8]| unsafe {
            // The import reads only this id list and writes at most the
            // supplied capacity. A larger return value requests more room.
            outlines(
                slot.into(),
                ids.as_ptr(),
                ids.len(),
                buf.as_mut_ptr(),
                buf.len(),
            )
        };
        #[cfg(not(target_arch = "wasm32"))]
        let request = |_: &mut [u8]| 0usize;
        let len = request(&mut self.buffer);
        if len == 0 || len > 2 * 1024 * 1024 {
            return None;
        }
        if len > self.buffer.len() {
            self.buffer.resize(len, 0);
            if request(&mut self.buffer) != len {
                return None;
            }
        }
        let mut input = &self.buffer[..len];
        for &id in ids {
            let size = read_u32(&mut input)? as usize;
            let data = input.split_off(..size)?;
            let glyph = if size == 0 { None } else { Some(parse(data)?) };
            self.shapes.insert((slot, id), glyph);
            self.size += size + 128;
        }
        input.is_empty().then_some(())
    }
}

pub(super) fn ready(slot: u8, ids: impl Iterator<Item = u16>) -> Option<()> {
    PATHS.with_borrow_mut(|cache| {
        if cache.size > 6 * 1024 * 1024 {
            cache.shapes.clear();
            cache.size = 0;
        }
        let mut missing = BTreeSet::new();
        for id in ids {
            if id != 0 && !cache.shapes.contains_key(&(slot, id)) {
                missing.insert(id);
                if missing.len() > 2048 {
                    return None;
                }
            }
        }
        if !missing.is_empty() {
            let ids = missing.into_iter().collect::<Vec<_>>();
            for group in ids.chunks(256) {
                cache.fetch(slot, group)?;
            }
        }
        Some(())
    })
}

pub(super) fn tracking(face: &Face<'_>, px: f64) -> f64 {
    if face.system == 0 || !px.is_finite() || px <= 0. {
        return 0.;
    }
    fn delta(face: &Face<'_>, px: f64) -> Option<f64> {
        let axis = face.tables().trak?.horizontal;
        let samples = axis.tracks.get(0)?.values;
        let mut left = f64::from(axis.sizes.get(0)?.0);
        let mut previous = f64::from(samples.get(0)?);
        for i in 1..axis.sizes.len() {
            if px <= left {
                break;
            }
            let right = f64::from(axis.sizes.get(i)?.0);
            let next = f64::from(samples.get(i)?);
            if px < right {
                return Some(previous + (next - previous) * (px - left) / (right - left));
            }
            left = right;
            previous = next;
        }
        Some(previous)
    }
    delta(face, px).unwrap_or_default()
}

impl Face<'_> {
    pub fn ink_box(&self, id: GlyphId) -> Option<Box> {
        if self.system != 0 {
            return PATHS.with_borrow(|c| {
                c.shapes
                    .get(&(self.system, id.0))?
                    .as_ref()
                    .map(|g| g.bounds)
            });
        }
        let b = self.glyph_bounding_box(id)?;
        let offset =
            f64::from(self.glyph_hor_side_bearing(id).unwrap_or(b.x_min)) - f64::from(b.x_min);
        Some(Box {
            min_x: f64::from(b.x_min) + offset,
            max_x: f64::from(b.x_max) + offset,
            min_y: f64::from(b.y_min),
            max_y: f64::from(b.y_max),
            offset,
        })
    }
    pub fn path(&self, id: GlyphId) -> Option<Path> {
        if self.system != 0 {
            return PATHS.with_borrow(|c| {
                c.shapes
                    .get(&(self.system, id.0))?
                    .as_ref()
                    .map(|g| g.path.clone())
            });
        }
        let mut shape = path::Shape::default();
        self.outline_glyph(id, &mut shape)?;
        shape.path()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn path_packets_are_bounded_and_require_a_complete_contour() {
        let mut record = vec![0; 16];
        assert!(parse(&record).is_none());
        record.push(1);
        record.extend_from_slice(&[0; 8]);
        record.push(3);
        for n in [51f32, 81., 63., 145.] {
            record.extend_from_slice(&n.to_le_bytes());
        }
        assert!(parse(&record).is_some());
        assert!(parse(&record[..record.len() - 1]).is_none());
        record.push(6);
        assert!(parse(&record).is_none());
        record[0..4].copy_from_slice(&f32::NAN.to_bits().to_le_bytes());
        assert!(parse(&record[..record.len() - 1]).is_none());
    }
}
