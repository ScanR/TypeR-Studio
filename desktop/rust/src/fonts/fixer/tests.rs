use super::*;
use std::path::{Path, PathBuf};
fn font_path(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../assets/fonts")
        .join(format!("{name}.woff2"))
}
fn load(name: &str) -> Vec<u8> {
    std::fs::read(font_path(name)).unwrap()
}
fn checksum(data: &[u8]) -> u32 {
    data.as_chunks::<4>()
        .0
        .iter()
        .fold(0u32, |sum, w| sum.wrapping_add(u32::from_be_bytes(*w)))
}
#[test]
fn export_bundled_letters_and_add_a_non_bmp_shape() {
    // Private fonts are not part of a clone or an installed package.
    // Always exercise the distributed faces, plus local extras if present.
    let local = ["fight-to-the-finish-bold", "wild-words-roman"];
    let shipped = [
        "wildjess-normal",
        "wildjess-italic",
        "wildjess-bolditalic",
        "bangers-400",
        "jetbrains-mono-latin-wght-normal",
        "outfit-latin-wght-normal",
        "dela",
    ];
    for name in shipped
        .into_iter()
        .chain(local.into_iter().filter(|name| font_path(name).is_file()))
    {
        let raw = load(name);
        let source = sfnt(&raw).unwrap();
        let mut face = Face::read(&source).unwrap();
        let start = face.glyphs.len();
        let em = face.em;
        let source_width = face.glyphs[face.codes[&65] as usize].width;
        let extra = Glyph {
            width: 391,
            lsb: None,
            contours: vec![vec![
                Point {
                    x: -72,
                    y: -19,
                    on_curve: true,
                },
                Point {
                    x: 412,
                    y: 852,
                    on_curve: false,
                },
                Point {
                    x: 327,
                    y: 650,
                    on_curve: true,
                },
            ]],
        };
        face.apply(vec![(0x1f39f, extra)]).unwrap();
        let data = writer::save(&face).unwrap();
        assert_eq!(checksum(&data), 0xb1b0afba);
        let check = ttf_parser::Face::parse(&data, 0).unwrap();
        assert_eq!(check.units_per_em(), em);
        let index = check.glyph_index('\u{1f39f}').unwrap();
        assert_eq!(index.0 as usize, start);
        assert_eq!(check.glyph_hor_advance(index), Some(391));
        assert_eq!(check.glyph_hor_side_bearing(index), Some(-72));
        assert_eq!(
            check.glyph_hor_advance(check.glyph_index('A').unwrap()),
            Some(source_width)
        );
        let out = Face::read(&data).unwrap();
        assert_eq!(out.codes, face.codes);
        for (i, (a, b)) in face.glyphs.iter().zip(&out.glyphs).enumerate() {
            assert_eq!(a.width, b.width, "{name}/{i}");
            assert_eq!(a.contours, b.contours, "{name}/{i}");
        }
        for tag in [b"GSUB", b"GPOS", b"kern", b"GDEF", b"BASE"] {
            assert_eq!(out.tables.0.get(tag), face.tables.0.get(tag));
        }
    }
}
#[test]
fn preserve_shared_glyph_ids_when_only_one_code_is_edited() {
    let raw = load("bangers-400");
    let source = sfnt(&raw).unwrap();
    let mut font = Face::read(&source).unwrap();
    let id = font.codes[&65];
    font.codes.insert(0x2701, id);
    let extra = Glyph {
        width: 245,
        ..Default::default()
    };
    font.apply(vec![(65, extra)]).unwrap();
    let data = writer::save(&font).unwrap();
    let again = Face::read(&data).unwrap();
    assert_eq!(again.codes[&0x2701], id);
    assert_ne!(again.codes[&65], id);
    assert_eq!(again.glyphs[again.codes[&65] as usize].width, 245);
}
#[test]
fn malformed_names_points_and_directories_return_errors() {
    let raw = load("bangers-400");
    let source = sfnt(&raw).unwrap();
    for n in [0, 1, 3, 4, 8, 11, 12, 16, 19, 64, 1024, 4096] {
        assert!(run("read", &source[..n]).is_err());
        assert!(run("read", &raw[..n]).is_err());
    }
    let mut copy = source.to_vec();
    for i in 0..u16_at(&copy, 4).unwrap() as usize {
        let at = 20 + i * 16;
        let before = copy[at..at + 4].to_vec();
        copy[at..at + 4].fill(255);
        assert!(run("read", &copy).is_err());
        copy[at..at + 4].copy_from_slice(&before);
    }
    let t = Tables::from(&source).unwrap();
    for table in [b"glyf", b"head", b"hhea", b"loca", b"cmap", b"maxp"] {
        let base = t.table(table).unwrap().as_ptr() as usize - source.as_ptr() as usize;
        let mut corrupt = source.to_vec();
        corrupt[base..base + 16].fill(255);
        let _ = run("read", &corrupt);
    }
}
#[test]
fn cmap_ranges_independent_of_mac_aliases() {
    let mut codes = CodeMap::new();
    for i in 1..26_000 {
        codes.insert(i, ((i * 3 + 128) % 65535 + 1) as u16);
    }
    codes.insert(0x22ff7, 617);
    let wire = cmap::encode(&codes).unwrap();
    assert_eq!(cmap::decode(&wire, false).unwrap(), codes);
    for b in 128..160 {
        let c = cmap::mac_code(b);
        codes.insert(b.into(), u16::from(b));
        codes.insert(c, u16::from(b));
    }
    let wire = cmap::encode(&codes).unwrap();
    let repaired = cmap::decode(&wire, true).unwrap();
    assert!(!repaired.contains_key(&142));
    assert_eq!(repaired[&233], 142);
}
#[test]
fn webfont_1_with_compressed_and_uncompressed_tables() {
    use std::io::Write;
    let raw = load("wildjess-normal");
    let source = sfnt(&raw).unwrap();
    let tables = Tables::from(&source).unwrap();
    let n = tables.0.len();
    let mut wrapped = vec![0; 44 + 20 * n];
    wrapped[..4].copy_from_slice(b"wOFF");
    wrapped[4..8].copy_from_slice(&source[..4]);
    wrapped[12..14].copy_from_slice(&(n as u16).to_be_bytes());
    wrapped[16..20].copy_from_slice(&(source.len() as u32).to_be_bytes());
    let mut plain = 0;
    for (i, (tag, original)) in tables.0.iter().enumerate() {
        let mut compressor =
            flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
        compressor.write_all(original).unwrap();
        let data = compressor.finish().unwrap();
        let data = if data.len() >= original.len() {
            plain += 1;
            *original
        } else {
            &data
        };
        let at = 44 + i * 20;
        let offset = wrapped.len() as u32;
        wrapped[at..at + 4].copy_from_slice(tag);
        wrapped[at + 4..at + 8].copy_from_slice(&offset.to_be_bytes());
        wrapped[at + 8..at + 12].copy_from_slice(&(data.len() as u32).to_be_bytes());
        wrapped[at + 12..at + 16].copy_from_slice(&(original.len() as u32).to_be_bytes());
        wrapped[at + 16..at + 20].copy_from_slice(&source[16 + 16 * i..20 + 16 * i]);
        wrapped.extend_from_slice(data);
        wrapped.resize(wrapped.len().next_multiple_of(4), 0);
    }
    let size = wrapped.len() as u32;
    wrapped[8..12].copy_from_slice(&size.to_be_bytes());
    assert!(plain > 0 && plain < n);
    assert_eq!(
        run("read", &wrapped).unwrap(),
        run("read", &source).unwrap()
    );
    assert!(run("read", &wrapped[..wrapped.len() / 2]).is_err());
}
#[test]
fn mac_roman_only_and_unicode_alias_resolution() {
    let mut bytes = vec![0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 12, 0, 0, 1, 6, 0, 0];
    bytes.resize(274, 0);
    bytes[18 + 142] = 3;
    bytes[18 + 65] = 7;
    let codes = cmap::decode(&bytes, false).unwrap();
    assert_eq!(codes[&233], 3);
    assert!(!codes.contains_key(&142));
    let out = cmap::encode(&codes).unwrap();
    let pos = u32_at(&out, 8).unwrap() as usize;
    assert_eq!(out[pos + 6 + 142], 3);
    assert_eq!(cmap::decode(&out, false).unwrap(), codes);
}
