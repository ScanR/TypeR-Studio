//! Adobe's document-level text resource (Txt2). Preserve the order,
//! duplicate keys and byte strings of unknown fields. Only newly written
//! model and frame records need to own their bytes.
use anyhow::{Context, Result, bail, ensure};
use serde_json::Value;

pub(super) enum Node<'a> {
    Dict(Vec<(&'a [u8], Self)>),
    List(Vec<Self>),
    Quoted(&'a [u8]),
    Word(&'a [u8]),
    Encoded(Vec<u8>),
}

struct Parser<'a> {
    data: &'a [u8],
    at: usize,
    remaining: usize,
}

fn blank(c: u8) -> bool {
    matches!(c, 0 | b' ' | b'\r' | b'\n' | b'\t')
}
impl<'a> Parser<'a> {
    fn skip(&mut self) {
        while self.data.get(self.at).is_some_and(|&c| blank(c)) {
            self.at += 1;
        }
    }
    fn word(&mut self) -> Result<&'a [u8]> {
        let start = self.at;
        while self
            .data
            .get(self.at)
            .is_some_and(|&c| !blank(c) && c != b']' && c != b'>')
        {
            self.at += 1;
        }
        ensure!(start < self.at, "Empty text token");
        Ok(&self.data[start..self.at])
    }
    fn dict(&mut self, depth: usize) -> Result<Node<'a>> {
        let mut entries = Vec::new();
        loop {
            self.skip();
            let rest = &self.data[self.at..];
            if rest.starts_with(b">>") && depth > 0 {
                self.at += 2;
                break;
            }
            if rest.is_empty() && depth == 0 {
                break;
            }
            ensure!(rest.first() == Some(&b'/'), "Invalid text dictionary");
            self.at += 1;
            let name = self.word()?;
            ensure!(name.len() <= 1024, "Oversized text key");
            entries.push((name, self.value(depth + 1)?));
        }
        Ok(Node::Dict(entries))
    }
    fn value(&mut self, depth: usize) -> Result<Node<'a>> {
        ensure!(
            self.remaining > 0 && depth <= 96,
            "Text resource is too complex"
        );
        self.remaining -= 1;
        self.skip();
        let data = self.data;
        match data.get(self.at).context("Truncated text resource")? {
            b'<' if data.get(self.at + 1) == Some(&b'<') => {
                self.at += 2;
                self.dict(depth)
            }
            b'[' => {
                self.at += 1;
                let mut values = Vec::new();
                loop {
                    self.skip();
                    if data.get(self.at) == Some(&b']') {
                        self.at += 1;
                        break;
                    }
                    values.push(self.value(depth + 1)?);
                }
                Ok(Node::List(values))
            }
            b'(' => {
                self.at += 1;
                let start = self.at;
                while let Some(&c) = data.get(self.at) {
                    self.at += 1;
                    match c {
                        b')' => return Ok(Node::Quoted(&data[start..self.at - 1])),
                        b'\\' => self.at += 1,
                        _ => {}
                    }
                }
                bail!("Unclosed text string")
            }
            _ => Ok(Node::Word(self.word()?)),
        }
    }
}

pub(super) const MAX_BYTES: usize = 32 << 20;
pub(super) fn parse(data: &[u8]) -> Result<Node<'_>> {
    ensure!(data.len() <= MAX_BYTES, "Text resource is too large");
    Parser {
        data,
        at: 0,
        remaining: 2_000_000,
    }
    .dict(0)
}

pub(super) fn layer(data: &[u8]) -> Result<Node<'_>> {
    ensure!(data.len() <= MAX_BYTES, "Text engine data is too large");
    let mut parser = Parser {
        data,
        at: 0,
        remaining: 750_000,
    };
    let result = parser.value(1)?;
    parser.skip();
    ensure!(
        parser.at == data.len() && matches!(result, Node::Dict(_)),
        "Invalid layer text resource"
    );
    Ok(result)
}
fn key_matches(name: &[u8], i: u8) -> bool {
    if i < 10 {
        name == [b'0' + i]
    } else {
        name == [b'0' + i / 10, b'0' + i % 10]
    }
}
impl<'a> Node<'a> {
    pub fn field(&self, key: &str) -> Option<&Self> {
        if let Self::Dict(entries) = self {
            entries
                .iter()
                .rev()
                .find_map(|(name, v)| (*name == key.as_bytes()).then_some(v))
        } else {
            None
        }
    }
    pub fn path(&self, keys: &[&str]) -> Option<&Self> {
        keys.iter().try_fold(self, |node, key| node.field(key))
    }
    pub fn list(&self) -> Option<&[Self]> {
        if let Self::List(values) = self {
            Some(values)
        } else {
            None
        }
    }
    pub fn at(&self, path: &[u8]) -> Option<&Self> {
        path.iter().try_fold(self, |node, &i| match node {
            Self::Dict(entries) => entries
                .iter()
                .find_map(|(name, v)| key_matches(name, i).then_some(v)),
            Self::List(values) => values.get(i as usize),
            _ => None,
        })
    }
    pub fn items(&self, path: &[u8]) -> &[Self] {
        if let Some(Self::List(list)) = self.at(path) {
            list
        } else {
            &[]
        }
    }
    pub fn list_mut(&mut self, path: &[u8]) -> Result<&mut Vec<Self>> {
        let item = path.iter().try_fold(self, |node, &i| match node {
            Self::Dict(entries) => entries
                .iter_mut()
                .find_map(|(name, v)| key_matches(name, i).then_some(v)),
            Self::List(values) => values.get_mut(i as usize),
            _ => None,
        });
        if let Some(Self::List(list)) = item {
            Ok(list)
        } else {
            bail!("Missing text table")
        }
    }
    fn token(&self) -> Option<&str> {
        if let Self::Word(s) = self {
            std::str::from_utf8(s).ok()
        } else {
            None
        }
    }
    pub fn index(&self, path: &[u8]) -> Option<usize> {
        let s = self.at(path)?.token()?;
        s.parse::<usize>().ok().or_else(|| {
            let f = s.parse::<f64>().ok()?;
            (f >= 0.0 && f.fract() == 0.0 && f <= u32::MAX as f64).then_some(f as usize)
        })
    }
    pub fn scalar(&self) -> Option<Value> {
        // A named style can be referenced by thousands of runs. The
        // scalar values we expose are short numbers or booleans.
        let s = self.token().filter(|s| s.len() <= 64)?;
        Some(match s {
            "true" => true.into(),
            "false" => false.into(),
            _ => {
                if let Ok(v) = s.parse::<i64>() {
                    v.into()
                } else if let Ok(v) = s.parse::<f64>() {
                    v.into()
                } else {
                    s.into()
                }
            }
        })
    }
    pub fn string(&self, path: &[u8]) -> String {
        let Some(Self::Quoted(raw)) = self.at(path) else {
            return String::new();
        };
        let mut src = raw.iter().copied();
        let mut bytes = std::iter::from_fn(|| match src.next()? {
            b'\\' => src.next(),
            c => Some(c),
        });
        if !raw.starts_with(&[0xfe, 0xff]) {
            return bytes.map(char::from).collect();
        }
        bytes.nth(1);
        let codes = std::iter::from_fn(|| Some(u16::from_be_bytes([bytes.next()?, bytes.next()?])));
        char::decode_utf16(codes)
            .map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER))
            .collect()
    }
    fn emit(&self, bytes: &mut Vec<u8>, root: bool) -> Result<()> {
        match self {
            Self::Dict(entries) => {
                if !root {
                    bytes.extend(b"<<");
                }
                for (key, value) in entries {
                    bytes.extend(b" /");
                    bytes.extend_from_slice(key);
                    bytes.push(b' ');
                    value.emit(bytes, false)?;
                }
                if !root {
                    bytes.extend(b" >>");
                }
            }
            Self::List(values) => {
                bytes.push(b'[');
                for value in values {
                    bytes.push(b' ');
                    value.emit(bytes, false)?;
                }
                bytes.extend(b" ]");
            }
            Self::Quoted(s) => {
                bytes.push(b'(');
                bytes.extend_from_slice(s);
                bytes.push(b')');
            }
            Self::Word(s) => bytes.extend_from_slice(s),
            Self::Encoded(v) => bytes.extend_from_slice(v),
        }
        ensure!(bytes.len() <= MAX_BYTES, "Oversized text resource");
        Ok(())
    }
    pub fn bytes(&self, capacity: usize) -> Result<Vec<u8>> {
        let mut out = Vec::with_capacity(capacity.min(MAX_BYTES));
        self.emit(&mut out, true)?;
        Ok(out)
    }
}
pub(super) fn quote(out: &mut Vec<u8>, name: &str) {
    out.extend([b'(', 0xfe, 0xff]);
    for byte in name.encode_utf16().flat_map(u16::to_be_bytes) {
        if matches!(byte, b'(' | b')' | b'\\') {
            out.push(b'\\');
        }
        out.push(byte);
    }
    out.push(b')');
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retain_duplicates_strings_and_unknown_types() {
        let src = b" /2 << /0 [ true .025 /abc ] /0 3 /1 (\\)\\(ab\\x) >> /9 -3";
        let tree = parse(src).unwrap();
        assert_eq!(tree.bytes(0).unwrap(), src);
        assert_eq!(tree.string(&[2, 1]), ")(abx");
        assert_eq!(
            tree.at(&[2, 0, 0]).unwrap().scalar(),
            Some(Value::Bool(true))
        );
    }
    #[test]
    fn escape_at_the_byte_level_including_the_high_byte() {
        let text = "斜(\\)\r☞👏⠁⤃\\\u{5c08}\u{feff}";
        let mut bytes = b"/1 ".to_vec();
        quote(&mut bytes, text);
        let tree = parse(&bytes).unwrap();
        assert_eq!(tree.string(&[1]), text);
        assert_eq!(tree.bytes(0).unwrap()[1..], bytes);
    }
    #[test]
    fn reject_invalid_structures_without_recursing_unboundedly() {
        for data in [
            "/0 << /1 ",
            "/1 ]",
            "/1 (abc\\",
            "/2 [ [ ]",
            " /1 << /1 1 >",
            "/2 /3 /4",
        ] {
            assert!(parse(data.as_bytes()).is_err());
        }
        assert!(parse(format!("/0 {}1{}", "[".repeat(9000), "]".repeat(9000)).as_bytes()).is_err());
    }
}
