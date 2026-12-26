use super::{Reader, cmap::mac_code, u16_at};
use anyhow::{Context, Result, ensure};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
type Names = BTreeMap<u16, String>;
const FIELDS: [(u16, &str); 8] = [
    (1, "fontFamily"),
    (2, "fontSubFamily"),
    (6, "postScriptName"),
    (5, "version"),
    (9, "designer"),
    (8, "manufacturer"),
    (10, "description"),
    (0, "copyright"),
];

pub(super) fn parse(data: &[u8]) -> Result<Names> {
    let n = u16_at(data, 2)? as usize;
    let base = u16_at(data, 4)? as usize;
    let mut r = Reader(&data[6..]);
    let mut names = BTreeMap::new();
    let mut ranks = BTreeMap::new();
    let mut budget = 2 * 1024 * 1024usize;
    for _ in 0..n {
        let platform = r.u16()?;
        let encoding = r.u16()?;
        let lang = r.u16()?;
        let id = r.u16()?;
        let len = r.u16()? as usize;
        let start = base + r.u16()? as usize;
        let rank = match (platform, encoding, lang) {
            (3, 1 | 10, 0x409) => 6,
            (3, 0, 0x409) => 5,
            (0, _, _) => 4,
            (3, 0 | 1 | 10, _) => 3,
            (1, 0, 0) => 2,
            (1, 0, _) => 1,
            _ => continue,
        };
        if ranks.get(&id).is_some_and(|&a| a >= rank) {
            continue;
        }
        budget = budget.checked_sub(len).context("Large name table")?;
        let bytes = data.get(start..start + len).context("Short name table")?;
        let raw = if platform == 1 {
            bytes
                .iter()
                .filter_map(|&b| char::from_u32(mac_code(b)))
                .collect::<String>()
        } else {
            ensure!(len.is_multiple_of(2), "Odd name length");
            char::decode_utf16(
                bytes
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|x| u16::from_be_bytes(*x)),
            )
            .collect::<Result<String, _>>()?
        };
        ranks.insert(id, rank);
        names.insert(id, raw.trim_end_matches('\0').to_owned());
    }
    Ok(names)
}
pub(super) fn generated(names: &Names) -> bool {
    if let (Some(ps), Some(version), Some(id)) = (names.get(&6), names.get(&5), names.get(&3)) {
        return *id == format!("{ps} {version}");
    }
    false
}
pub(super) fn metadata(names: &Names) -> Value {
    let mut value = serde_json::json!({});
    for (id, key) in FIELDS {
        if let Some(name) = names.get(&id) {
            value[key] = Value::from(name.as_str());
        }
    }
    value
}
pub(super) fn update(names: &mut Names, mut input: HashMap<String, String>) -> Result<()> {
    for (id, key) in FIELDS {
        if let Some(value) = input.remove(key) {
            ensure!(value.len() <= 4096, "Label length");
            names.insert(id, value);
        }
    }
    let family = names.get(&1).context("No family")?.clone();
    let style = names.get(&2).context("No subfamily")?.clone();
    let ps = names.get(&6).context("No PostScript name")?;
    let version = names.get(&5).map(String::as_str).unwrap_or_default();
    names.insert(3, format!("{ps} {version}"));
    names.insert(4, format!("{family} {style}"));
    names.insert(16, family);
    names.insert(17, style);
    // A compatible full name or a WWS family for the original face
    // must not take precedence over a renamed copy in platform pickers.
    for key in [18, 20, 21, 22, 25] {
        names.remove(&key);
    }
    Ok(())
}
pub(super) fn encode(names: &Names) -> Result<Vec<u8>> {
    let mut records = Vec::new();
    let mut storage = Vec::new();
    let mut offsets = BTreeMap::new();
    for (&id, name) in names {
        if name.is_empty() {
            continue;
        }
        let (offset, len) = if let Some(&v) = offsets.get(name) {
            v
        } else {
            let offset = storage.len();
            for c in name.encode_utf16() {
                storage.extend_from_slice(&c.to_be_bytes());
            }
            let pair = (
                u16::try_from(offset)?,
                u16::try_from(storage.len() - offset)?,
            );
            offsets.insert(name, pair);
            pair
        };
        for word in [3u16, 1, 0x409, id, len, offset] {
            records.extend_from_slice(&word.to_be_bytes());
        }
    }
    let mut body = vec![0, 0];
    body.extend_from_slice(&u16::try_from(records.len() / 12)?.to_be_bytes());
    body.extend_from_slice(&u16::try_from(records.len() + 6)?.to_be_bytes());
    body.extend(records);
    body.extend(storage);
    Ok(body)
}
