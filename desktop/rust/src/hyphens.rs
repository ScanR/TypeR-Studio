//! Convert the existing, signed language files into a compact trie for
//! the paragraph engine. Only JSON is read. No dictionary code is run.
use crate::assets::Assets;
use anyhow::{Context, Result, bail, ensure};
use serde_json::Value;

#[derive(Clone, Copy, Default)]
struct Key {
    unit: u16,
    start: u16,
    count: u16,
    weight: u16,
}
fn expand(root: &Value, table: &mut Vec<Key>, weights: usize, level: usize) -> Result<(u16, u16)> {
    ensure!(level < 32, "Patterns too deep");
    let children = root.as_object().context("Not a language trie")?;
    let count = u16::try_from(children.len())?;
    if count == 0 {
        return Ok((0, 0));
    }
    let start = u16::try_from(table.len())?;
    ensure!(children.len() + table.len() < 65536, "Too many patterns");
    table.resize(table.len() + children.len(), Key::default());
    let mut previous = 0;
    for (i, (k, value)) in children.iter().enumerate() {
        let mut units = k.encode_utf16();
        let unit = units.next().context("Missing letter")?;
        ensure!(
            unit > previous && units.next().is_none(),
            "Expected sorted, single letters"
        );
        previous = unit;
        let (below, idx) = match value {
            Value::Number(_) => (None, Some(value)),
            Value::Object(_) => (Some(value), None),
            Value::Array(pair) if pair.len() == 2 => (Some(&pair[0]), Some(&pair[1])),
            _ => bail!("Unrecognised pattern definition"),
        };
        let weight = if let Some(index) = idx {
            let j = index.as_u64().context("Missing pattern weight")?;
            ensure!(j < weights as u64, "Unknown pattern");
            u16::try_from(j + 1)?
        } else {
            0
        };
        let (first, len) = if let Some(obj) = below {
            expand(obj, table, weights, level + 1)?
        } else {
            (0, 0)
        };
        table[usize::from(start) + i] = Key {
            unit,
            start: first,
            count: len,
            weight,
        };
    }
    Ok((start, count))
}
fn encode(raw: &[u8]) -> Result<Vec<u8>> {
    ensure!(raw.len() <= 1024 * 1024, "Unexpected dictionary size");
    let text = std::str::from_utf8(raw)?
        .split_once("export default ")
        .context("Unknown dictionary format")?
        .1
        .trim()
        .trim_end_matches(';');
    let (weights, trie, exceptions): (
        Vec<Vec<u8>>,
        Value,
        std::collections::BTreeMap<String, Vec<u16>>,
    ) = serde_json::from_str(text)?;
    let mut table = vec![Key::default()];
    let (start, count) = expand(&trie, &mut table, weights.len(), 0)?;
    table[0].start = start;
    table[0].count = count;
    let mut bytes = Vec::with_capacity(table.len() * 8 + weights.len() * 8);
    let mut word = |v: u16| bytes.extend_from_slice(&v.to_le_bytes());
    word(u16::try_from(table.len())?);
    word(u16::try_from(weights.len())?);
    word(u16::try_from(exceptions.len())?);
    for entry in table {
        word(entry.unit);
        word(entry.start);
        word(entry.count);
        word(entry.weight);
    }
    for scores in weights {
        ensure!(scores.len() <= 64, "Bad weight record");
        bytes.push(scores.len() as u8);
        bytes.extend(scores);
    }
    for (text, positions) in exceptions {
        let units: Vec<_> = text.encode_utf16().collect();
        ensure!(
            units.len() < 256 && positions.len() <= units.len(),
            "Invalid exception"
        );
        bytes.push(units.len() as u8);
        bytes.push(positions.len() as u8);
        for unit in units.into_iter().chain(positions) {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
    }
    Ok(bytes)
}
pub fn load(assets: &Assets, language: &str) -> Result<Vec<u8>> {
    let code = match language {
        "de" | "es" | "fr" | "it" | "pl" | "pt" | "ru" | "tr" | "uk" => language,
        "en" => "enUs",
        _ => bail!("NotSupportedError"),
    };
    let bytes = assets.read(&format!("web/vendor/hyphen/{code}Patterns.js"))?;
    encode(&bytes)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_dictionaries_are_well_formed() {
        let assets = Assets::embedded();
        for code in ["de", "en", "es", "fr", "it", "pl", "pt", "ru", "tr", "uk"] {
            let bytes = load(&assets, code).unwrap();
            assert!(bytes.len() > 1000);
        }
        assert!(load(&assets, "../other").is_err());
    }
    #[test]
    fn patterns_have_to_be_data() {
        for file in [
            "export default [[],{x:1},{}];",
            "export default [[],{\"x\":0},{}];",
            "export default [[[1]],{\"a\":0},{}];other()",
        ] {
            assert!(encode(file.as_bytes()).is_err());
        }
        assert!(encode(b"export default [[[1]],{\"a\":0},{}];").is_ok());
    }
}
