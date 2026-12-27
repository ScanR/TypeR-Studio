//! Drawing a layer with an implicit CJK fallback for the very first time
//! can precede the font catalogue. A character or a short phrase requires
//! only a few kilobytes of paths. Never synchronously read a collection.
//! This temporary font is only used to place the first lines while the
//! regular asynchronous loader obtains the full font and its layout tables.
use super::{CodeMap, cff::Path, cmap, glyf, writer};
use anyhow::{Context, Result, ensure};
use objc2_core_foundation::CFString;
use objc2_core_graphics::{CGPath, CGPathElement, CGPathElementType as Kind};
use objc2_core_text::{CTFont, CTFontOrientation};
use std::{collections::BTreeMap, ffi::c_void, ptr::NonNull};
use ttf_parser::OutlineBuilder;
unsafe extern "C-unwind" fn point<T: OutlineBuilder>(info: *mut c_void, p: NonNull<CGPathElement>) {
    // CGPathApply invokes this callback synchronously on the calling
    // thread. The element kind fixes the count of points owned by CG.
    let path = unsafe { &mut *info.cast::<T>() };
    let el = unsafe { p.as_ref() };
    let at = |i| {
        let p = unsafe { *el.points.as_ptr().add(i) };
        (p.x as f32, p.y as f32)
    };
    match el.r#type {
        Kind::MoveToPoint => {
            let (x, y) = at(0);
            path.move_to(x, y);
        }
        Kind::AddLineToPoint => {
            let (x, y) = at(0);
            path.line_to(x, y);
        }
        Kind::AddQuadCurveToPoint => {
            let (x, y) = at(0);
            let (a, b) = at(1);
            path.quad_to(x, y, a, b);
        }
        Kind::AddCurveToPoint => {
            let (x, y) = at(0);
            let (a, b) = at(1);
            let (c, d) = at(2);
            path.curve_to(x, y, a, b, c, d);
        }
        Kind::CloseSubpath => path.close(),
        _ => {}
    }
}
pub(super) fn trace<T: OutlineBuilder>(shape: &CGPath, path: &mut T) {
    unsafe {
        CGPath::apply(
            Some(shape),
            std::ptr::from_mut(path).cast(),
            Some(point::<T>),
        );
    }
}

pub(crate) fn make(name: &str, text: &str) -> Result<Vec<u8>> {
    ensure!(
        (super::super::active::SUBSTITUTES.contains(&name)
            || matches!(
                name,
                "ArialUnicodeMS" | "AppleSymbols" | "HiraginoSansGB-W3"
            ))
            && text.len() <= 1024,
        "Unsupported fallback"
    );
    let requested = CFString::from_str(name);
    let em = unsafe { CTFont::with_name(&requested, 16., std::ptr::null()).units_per_em() };
    ensure!((16..=16384).contains(&em), "Invalid units");
    let font = unsafe { CTFont::with_name(&requested, f64::from(em), std::ptr::null()) };
    ensure!(
        unsafe { font.post_script_name() }.to_string() == name,
        "Unknown typeface"
    );
    let mut codes = CodeMap::new();
    let mut offsets = vec![0u8; 4];
    let mut hmtx = vec![0u8; 4];
    let mut body = Vec::new();
    let mut budget = 48_000usize;
    for ch in text.chars() {
        let code = u32::from(ch);
        if !matches!(code,0x2000..=0x9fff|0xac00..=0xd7af|0xf900..=0xfaff|0xfe30..=0xfe6f|0xff01..=0xffef|0x20000..=0x3ffff)
            || codes.contains_key(&code)
        {
            continue;
        }
        ensure!(codes.len() < 128, "Too many glyphs");
        let mut bytes = [0u16; 2];
        let mut ids = [0u16; 2];
        let count = ch.encode_utf16(&mut bytes).len() as isize;
        // The UTF-16 input and glyph output buffers have room for a
        // complete surrogate pair. Read one advance in the font's units.
        let (width, shape) = unsafe {
            if !font.glyphs_for_characters(
                NonNull::from(&mut bytes[0]),
                NonNull::from(&mut ids[0]),
                count,
            ) || ids[0] == 0
            {
                continue;
            }
            let width = font.advances_for_glyphs(
                CTFontOrientation::Horizontal,
                NonNull::from(&mut ids[0]),
                std::ptr::null_mut(),
                1,
            );
            (width, font.path_for_glyph(ids[0], std::ptr::null()))
        };
        let mut path = Path::default();
        // Cubic to quadratic conversion can change the control box by
        // a unit. Retain the source box for the editor's ink metrics.
        let original = shape
            .as_ref()
            .map(|shape| objc2_core_graphics::CGPath::bounding_box(Some(shape)));
        if let Some(shape) = shape {
            trace(&shape, &mut path);
            path.close();
        }
        let mut glyph = path.into_glyph(width.round() as u16, &mut budget)?;
        let bounds = original
            .filter(|b| b.size.width > 0. && b.size.height > 0.)
            .map(|b| {
                [
                    b.origin.x,
                    b.origin.y,
                    b.origin.x + b.size.width,
                    b.origin.y + b.size.height,
                ]
                .map(|n| n.round() as i16)
            })
            .or_else(|| writer::bounds(&glyph))
            .unwrap_or_default();
        // Keep control points generated by cubic subdivision inside
        // the original hull too. Some consumers recompute this box.
        for point in glyph.contours.iter_mut().flatten() {
            point.x = point.x.clamp(bounds[0], bounds[2]);
            point.y = point.y.clamp(bounds[1], bounds[3]);
        }
        codes.insert(code, (codes.len() + 1) as u16);
        hmtx.extend_from_slice(&glyph.width.to_be_bytes());
        hmtx.extend_from_slice(&bounds[0].to_be_bytes());
        offsets.extend_from_slice(&(body.len() as u32).to_be_bytes());
        glyf::encode(&mut body, &glyph, bounds)?;
        body.resize(body.len().next_multiple_of(2), 0);
    }
    ensure!(!codes.is_empty(), "No matching characters");
    offsets.extend_from_slice(&(body.len() as u32).to_be_bytes());
    let units = em as u16;
    let count = (codes.len() + 1) as u16;
    let mut head = vec![0u8; 54];
    head[0..4].copy_from_slice(&0x10000u32.to_be_bytes());
    head[12..16].copy_from_slice(&0x5f0f3cf5u32.to_be_bytes());
    head[18..20].copy_from_slice(&units.to_be_bytes());
    head[51] = 1;
    let mut hhea = vec![0u8; 36];
    hhea[1] = 1;
    hhea[4..6].copy_from_slice(&units.to_be_bytes());
    hhea[34..36].copy_from_slice(&count.to_be_bytes());
    let mut maxp = vec![0u8; 32];
    maxp[1] = 1;
    maxp[4..6].copy_from_slice(&count.to_be_bytes());
    let bytes = writer::pack(BTreeMap::from([
        (*b"cmap", cmap::encode(&codes)?),
        (*b"head", head),
        (*b"hhea", hhea),
        (*b"maxp", maxp),
        (*b"glyf", body),
        (*b"loca", offsets),
        (*b"hmtx", hmtx),
    ]))?;
    let parsed = ttf_parser::Face::parse(&bytes, 0).context("Invalid fallback")?;
    ensure!(parsed.number_of_glyphs() == count, "Incomplete font");
    Ok(bytes)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn core_text_supplies_only_requested_ideographs() {
        // A simplified Chinese UI installation may have no kana.
        let name = "HiraginoSans-W3";
        assert!(make("Other", "月").is_err());
        assert!(make(name, "A").is_err());
        assert!(make(name, &"天".repeat(513)).is_err());
        let start = std::time::Instant::now();
        let data = make(name, "今、ここに。 I 天月天").unwrap();
        eprintln!("Cold path {} bytes, {:?}", data.len(), start.elapsed());
        let face = ttf_parser::Face::parse(&data, 0).unwrap();
        assert_eq!(face.number_of_glyphs(), 8);
        assert!(face.glyph_index('I').is_none() && face.glyph_index('音').is_none());
        for ch in "今、こに。天月".chars() {
            let id = face.glyph_index(ch).unwrap();
            assert!(face.glyph_bounding_box(id).is_some());
            assert_eq!(face.glyph_hor_advance(id), Some(face.units_per_em()));
        }
    }
}
