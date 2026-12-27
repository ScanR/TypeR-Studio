//! Some activated system fonts provide normal OpenType layout tables
//! but only Core Text can draw their outlines. Keep their shaping data
//! and named advances once and request only the paths a page actually uses.
//! Nothing is written to disk or substituted for the original font file.
use super::{preview, writer};
use anyhow::{Context, Result, ensure};
use objc2_core_foundation::{CFRetained, CFString, CGSize};
use objc2_core_graphics::CGPath;
use objc2_core_text::{CTFont, CTFontOrientation, CTFontTableOptions};
use std::{collections::BTreeMap, ptr::NonNull};
use ttf_parser::OutlineBuilder;

const REGIONS: [&str; 4] = ["SC", "TC", "HK", "MO"];
const STYLES: [&str; 6] = [
    "Regular",
    "Semibold",
    "Light",
    "Medium",
    "Thin",
    "Ultralight",
];
const MAX: usize = 2 * 1024 * 1024;
fn slot(name: &str) -> Option<usize> {
    let (area, weight) = name.strip_prefix("PingFang")?.split_once('-')?;
    let region = REGIONS.iter().position(|&s| s == area)?;
    let style = STYLES.iter().position(|&s| s == weight)?;
    Some(region * STYLES.len() + style + 1)
}
fn named(value: usize) -> Option<String> {
    let n = value.checked_sub(1)?;
    Some(format!(
        "PingFang{}-{}",
        REGIONS.get(n / STYLES.len())?,
        STYLES[n % STYLES.len()]
    ))
}
fn font(name: &str) -> Result<CFRetained<CTFont>> {
    let key = CFString::from_str(name);
    let initial = unsafe { CTFont::with_name(&key, 16., std::ptr::null()) };
    let units = unsafe { initial.units_per_em() };
    ensure!((16..=16384).contains(&units), "Invalid type size");
    let face = unsafe { CTFont::with_name(&key, f64::from(units), std::ptr::null()) };
    ensure!(
        unsafe { face.post_script_name() }.to_string() == name
            && unsafe { face.has_table(u32::from_be_bytes(*b"hvgl")) },
        "Regular outlines available"
    );
    Ok(face)
}

pub(crate) fn program(name: &str) -> Result<Vec<u8>> {
    let slot = slot(name).context("Not an activated system typeface")?;
    let face = font(name)?;
    let count = unsafe { face.glyph_count() };
    ensure!((1..=65535).contains(&count), "Invalid glyph count");
    let mut ids: Vec<u16> = (0..count as u16).collect();
    let mut advances = vec![CGSize::default(); ids.len()];
    // Both buffers have exactly count entries. Core Text calculates
    // the advances for this named instance, including variable metrics.
    unsafe {
        face.advances_for_glyphs(
            CTFontOrientation::Horizontal,
            NonNull::from(&mut ids[0]),
            advances.as_mut_ptr(),
            count,
        );
    }
    let mut metrics = Vec::with_capacity(ids.len() * 4);
    for advance in advances {
        ensure!(
            (0.0..=65535.).contains(&advance.width),
            "Invalid glyph advance"
        );
        metrics.extend_from_slice(&(advance.width.round() as u16).to_be_bytes());
        metrics.extend_from_slice(&0u16.to_be_bytes());
    }
    let mut tables = BTreeMap::new();
    let mut total = metrics.len();
    tables.insert(*b"hmtx", metrics);
    for tag in [
        b"head", b"hhea", b"maxp", b"cmap", b"trak", b"GSUB", b"GPOS", b"GDEF", b"OS/2", b"post",
        b"name",
    ] {
        if let Some(data) =
            unsafe { face.table(u32::from_be_bytes(*tag), CTFontTableOptions::NoOptions) }
        {
            total += data.len();
            ensure!(total <= MAX, "Oversize layout table");
            tables.insert(*tag, data.to_vec());
        }
    }
    let hhea = tables.get_mut(b"hhea").context("Missing metrics")?;
    hhea.get_mut(34..36)
        .context("Short metrics")?
        .copy_from_slice(&(count as u16).to_be_bytes());
    ensure!(
        tables.get(b"head").is_some_and(|v| v.len() >= 54),
        "Missing header"
    );
    let program = writer::pack(tables)?;
    let parsed = ttf_parser::Face::parse(&program, 0).context("Invalid layout")?;
    ensure!(
        parsed.number_of_glyphs() == count as u16 && parsed.tables().cmap.is_some(),
        "Invalid glyph map"
    );
    let mut data = Vec::with_capacity(program.len() + 4);
    data.extend_from_slice(&(slot as u32).to_le_bytes());
    data.extend_from_slice(&program);
    Ok(data)
}

// Path records use little-endian f32 coordinates in the face's own
// units. Preserve the Béziers and the fractional side bearings.
#[derive(Default)]
struct Lines(Vec<u8>);
impl Lines {
    fn push(&mut self, code: u8, args: &[f32]) {
        if self.0.len() >= MAX {
            return;
        }
        self.0.push(code);
        for x in args {
            self.0.extend_from_slice(&x.to_le_bytes());
        }
    }
}
impl OutlineBuilder for Lines {
    fn move_to(&mut self, x: f32, y: f32) {
        self.push(1, &[x, y]);
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.push(2, &[x, y]);
    }
    fn quad_to(&mut self, a: f32, b: f32, x: f32, y: f32) {
        self.push(3, &[a, b, x, y]);
    }
    fn curve_to(&mut self, a: f32, b: f32, c: f32, d: f32, x: f32, y: f32) {
        self.push(4, &[a, b, c, d, x, y]);
    }
    fn close(&mut self) {
        self.push(5, &[]);
    }
}

pub(crate) fn shapes(id: usize, glyphs: &[u16]) -> Result<Vec<u8>> {
    let name = named(id).context("Unknown system typeface")?;
    ensure!((1..=512).contains(&glyphs.len()), "Invalid path request");
    let face = font(&name)?;
    let count = unsafe { face.glyph_count() };
    let mut data = Lines::default();
    for &gid in glyphs {
        ensure!(isize::try_from(gid)? < count, "Glyph out of range");
        let start = data.0.len();
        data.0.extend_from_slice(&0u32.to_le_bytes());
        if let Some(path) = unsafe { face.path_for_glyph(gid, std::ptr::null()) }
            && !CGPath::is_empty(Some(&path))
        {
            let rect = CGPath::bounding_box(Some(&path));
            for value in [
                rect.origin.x,
                rect.origin.y,
                rect.origin.x + rect.size.width,
                rect.origin.y + rect.size.height,
            ] {
                ensure!(value.abs() < 65536., "Invalid path bounds");
                data.0.extend_from_slice(&(value as f32).to_le_bytes());
            }
            preview::trace(&path, &mut data);
        }
        let length = data.0.len() - start - 4;
        ensure!(data.0.len() < MAX, "Oversize system outline");
        data.0[start..start + 4].copy_from_slice(&(length as u32).to_le_bytes());
    }
    Ok(data.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_known_instances_and_valid_glyphs() {
        for n in 1..=24 {
            assert_eq!(slot(&named(n).unwrap()), Some(n));
        }
        assert!(slot("PingFangSC-Private").is_none());
        assert!(program("Helvetica").is_err());
        assert!(shapes(0, &[1]).is_err());
        assert!(shapes(25, &[1]).is_err());
        assert!(shapes(1, &[]).is_err());
        assert!(shapes(1, &[0; 513]).is_err());
        assert!(shapes(1, &[65535]).is_err());
    }
    #[test]
    fn system_metrics_and_fluid_outlines_are_read_separately() {
        let name = "PingFangSC-Regular";
        let Ok(raw) = font(name) else {
            return;
        };
        let now = std::time::Instant::now();
        let data = program(name).unwrap();
        eprintln!("Index {} bytes in {:?}", data.len(), now.elapsed());
        let index = ttf_parser::Face::parse(&data[4..], 0).unwrap();
        assert_eq!(u32::from_le_bytes(data[..4].try_into().unwrap()), 1);
        assert!(data.len() < 2 * 1024 * 1024);
        let mut ids = Vec::new();
        for ch in ['A', '海', '門', '日', '?', 'W', '!', '河', '一', ' '] {
            let i = index
                .glyph_index(ch)
                .unwrap_or_else(|| panic!("no glyph for {ch}"));
            let a = unsafe {
                raw.advances_for_glyphs(
                    CTFontOrientation::Horizontal,
                    NonNull::from(&i.0),
                    std::ptr::null_mut(),
                    1,
                )
            };
            assert_eq!(Some(a.round() as u16), index.glyph_hor_advance(i));
            ids.push(i.0);
        }
        let now = std::time::Instant::now();
        let data = shapes(1, &ids).unwrap();
        eprintln!("Outlines {} bytes in {:?}", data.len(), now.elapsed());
        let mut reader = &data[..];
        for &id in &ids {
            let length = u32::from_le_bytes(reader[..4].try_into().unwrap()) as usize;
            reader = &reader[4 + length..];
            assert_eq!(length != 0, id != *ids.last().unwrap());
        }
        assert!(reader.is_empty());
    }
}
