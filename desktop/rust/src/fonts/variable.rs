//! A single TTC can contain multiple variable faces, each advertised
//! under the PostScript names of its instances. Match the names to the
//! correct collection index without reading the full outline tables.
use super::Face;
use std::collections::{BTreeMap, BTreeSet};
use ttf_parser::name;

fn word(data: &[u8], p: usize) -> Option<usize> {
    Some(u16::from_be_bytes(data.get(p..p + 2)?.try_into().ok()?) as usize)
}
pub(super) fn variants(base: &Face, names: &[u8], data: &[u8]) -> Option<Vec<Face>> {
    if word(data, 0)? != 1 {
        return None;
    }
    let offset = word(data, 4)?;
    let count = word(data, 8)?;
    let size = word(data, 10)?;
    let instances = word(data, 12)?;
    let step = word(data, 14)?;
    if offset < 16
        || !(1..=64).contains(&count)
        || size < 20
        || step < 6 + 4 * count
        || !(1..=512).contains(&instances)
    {
        return None;
    }
    let start = offset + count * size;
    let records = data.get(start..start + instances * step)?;
    let mut needed = BTreeSet::new();
    for row in records.chunks_exact(step) {
        needed.insert(word(row, 0)? as u16);
        needed.insert(word(row, 4 + 4 * count)? as u16);
    }
    let mut labels = BTreeMap::new();
    for n in name::Table::parse(names)?.names {
        if !needed.contains(&n.name_id) || n.name_id == 0xffff || n.name.len() > 2048 {
            continue;
        }
        let Some(value) = n.to_string().or_else(|| {
            n.name
                .is_ascii()
                .then(|| String::from_utf8_lossy(n.name).into_owned())
        }) else {
            continue;
        };
        if value.trim().is_empty() {
            continue;
        }
        if n.language_id == 0x409 {
            labels.insert(n.name_id, value);
        } else {
            labels.entry(n.name_id).or_insert(value);
        }
    }
    let mut faces = Vec::new();
    let mut seen = BTreeSet::from([base.postscript_name.as_str()]);
    for row in records.chunks_exact(step) {
        let Some(ps) = labels.get(&(word(row, 4 + 4 * count)? as u16)) else {
            continue;
        };
        let Some(style) = labels.get(&(word(row, 0)? as u16)) else {
            continue;
        };
        if !seen.insert(ps.as_str())
            || ps.len() > 127
            || ps
                .bytes()
                .any(|c| !(33..=126).contains(&c) || b"[](){}<>/%".contains(&c))
        {
            continue;
        }
        faces.push(Face {
            postscript_name: ps.clone(),
            style: style.clone(),
            full_name: if style == "Regular" {
                base.family.clone()
            } else {
                format!("{} {}", base.family, style)
            },
            ..base.clone()
        });
    }
    Some(faces)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn labels() -> Vec<u8> {
        let fields = [
            (6u16, "Example-Regular"),
            (1, "Example"),
            (2, "Regular"),
            (256, "Light"),
            (257, "Example-Light"),
            (258, "Bold"),
            (259, "Example-Bold"),
            (260, "Invalid/Name"),
        ];
        let mut table = vec![0u8, 0];
        let mut text = Vec::new();
        table.extend_from_slice(&(fields.len() as u16).to_be_bytes());
        table.extend_from_slice(&((6 + 12 * fields.len()) as u16).to_be_bytes());
        for (key, s) in fields {
            for n in [3u16, 1, 0x409, key, (s.len() * 2) as u16, text.len() as u16] {
                table.extend_from_slice(&n.to_be_bytes());
            }
            for c in s.encode_utf16() {
                text.extend_from_slice(&c.to_be_bytes());
            }
        }
        table.extend_from_slice(&text);
        table
    }
    fn named() -> Vec<u8> {
        let mut raw = Vec::new();
        for n in [1u16, 0, 16, 2, 2, 20, 7, 14] {
            raw.extend_from_slice(&n.to_be_bytes());
        }
        raw.resize(56, 0);
        for (style, ps) in [
            (256u16, 257u16),
            (258, 259),
            (2, 6),
            (256, 257),
            (256, 65535),
            (256, 260),
            (5000, 5098),
        ] {
            raw.extend_from_slice(&style.to_be_bytes());
            raw.extend_from_slice(&[0; 10]);
            raw.extend_from_slice(&ps.to_be_bytes());
        }
        raw
    }
    #[test]
    fn named_weights_keep_the_right_collection_index() {
        let names = labels();
        let base = super::super::labels(&names, "family", "part", 17).unwrap();
        let rows = variants(&base, &names, &named()).unwrap();
        assert_eq!(rows.len(), 2);
        for (index, style) in ["Light", "Bold"].into_iter().enumerate() {
            let row = &rows[index];
            assert_eq!(row.style, style);
            assert_eq!(row.postscript_name, format!("Example-{style}"));
            assert_eq!(row.full_name, format!("Example {style}"));
            assert_eq!(row.index, 17);
            assert_eq!(row.revision, "part");
        }
    }
    #[test]
    fn optional_and_malformed_instance_headers_do_not_hide_the_base() {
        let names = labels();
        let base = super::super::labels(&names, "file", "revision", 0).unwrap();
        let mut data = named();
        for n in 0..data.len() {
            assert!(variants(&base, &names, &data[..n]).is_none());
        }
        for (offset, code) in [
            (4, 1u16),
            (8, 0),
            (8, u16::MAX),
            (10, 1),
            (12, u16::MAX),
            (14, 12),
        ] {
            let copy = data.clone();
            data[offset..offset + 2].copy_from_slice(&code.to_be_bytes());
            assert!(variants(&base, &names, &data).is_none());
            data = copy;
        }
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn skia_is_read_as_a_single_resource() {
        let path = std::path::Path::new("/System/Library/Fonts/Supplemental/Skia.ttf");
        if !path.is_file() {
            return;
        }
        let names = super::super::enumerate(path, "skia", "current").unwrap();
        assert!(!names.is_empty());
        assert!(names.iter().all(|f| f.id == "skia" && f.index == 0));
    }
}
