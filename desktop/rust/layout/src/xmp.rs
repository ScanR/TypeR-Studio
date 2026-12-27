//! Read or update the eight TypeR properties in a single XMP packet.
//! Keep all foreign tags, namespace declarations and padding verbatim.
//! An unsupported or ambiguous form goes to the existing PSD reader.
use crate::runs::white;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use std::cell::RefCell;
use std::ops::Range;

const LIMIT: usize = 32 * 1024 * 1024;
const KEYS: [&str; 8] = [
    "sfx",
    "warps",
    "surfaces",
    "offsurface",
    "across",
    "letters",
    "strokes",
    "studio",
];
const NS: &str = " xmlns:typer=\"http://typer.hayasaku.fr/ns/sfx/1.0/\"";
const TAG: &str = "<rdf:Description";
const NEW: &str = "<?xpacket begin=\"\u{feff}\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?><x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\"><rdf:Description rdf:about=\"\"/></rdf:RDF></x:xmpmeta><?xpacket end=\"w\"?>";

fn space(c: char) -> bool {
    u16::try_from(c as u32).is_ok_and(white)
}

struct Property<'a> {
    index: usize,
    data: &'a str,
    region: Range<usize>,
}

fn properties<'a>(xmp: &'a str, mut visit: impl FnMut(Property<'a>)) -> Option<()> {
    let mut prev = 0;
    for (pos, _) in xmp.match_indices("typer:") {
        if pos < prev && xmp[..pos].ends_with("</") {
            continue;
        }
        let rest = &xmp[pos + 6..];
        let Some((index, key)) = KEYS.iter().enumerate().find(|(_, s)| rest.starts_with(**s))
        else {
            continue;
        };
        let suffix = &rest[key.len()..];
        let (start, data, end) = if let Some(value) = suffix.strip_prefix("=\"") {
            let (body, next) = value.split_once('"')?;
            (pos, body, xmp.len() - next.len())
        } else if let Some(value) = suffix.strip_prefix('>') {
            if pos == 0 || xmp.as_bytes()[pos - 1] != b'<' {
                return None;
            }
            let (body, close) = value.split_once('<')?;
            let next = close
                .strip_prefix("/typer:")?
                .strip_prefix(key)?
                .strip_prefix('>')?;
            (pos - 1, body, xmp.len() - next.len())
        } else {
            continue;
        };
        if start < prev {
            return None;
        }
        let start = prev + xmp[prev..start].trim_end_matches(space).len();
        visit(Property {
            index,
            data,
            region: start..end,
        });
        prev = end;
    }
    Some(())
}
fn description(s: &str) -> Option<usize> {
    s.match_indices(TAG)
        .map(|(i, _)| i + TAG.len())
        .find(|&at| {
            !s.as_bytes()
                .get(at)
                .is_some_and(|c| c.is_ascii_alphanumeric() || *c == b'_')
        })
}

fn write(xmp: &str, lists: [&[u8]; 8], output: &mut Vec<u8>) -> Option<()> {
    let mut text = String::new();
    let mut prev = 0;
    properties(xmp, |property| {
        text.push_str(&xmp[prev..property.region.start]);
        prev = property.region.end;
    })?;
    let mut old = xmp;
    if prev != 0 {
        text.push_str(&xmp[prev..]);
        old = &text;
    }
    output.clear();
    if lists.iter().all(|list| list.is_empty()) {
        output.extend_from_slice(old.as_bytes());
        return Some(());
    }
    let from = description(old).or_else(|| {
        old = NEW;
        description(old)
    })?;
    let tag = old[from..].split_once('>')?.0;
    let attrs = tag.strip_suffix('/').unwrap_or(tag);
    let at = from + attrs.len();
    let mut size = old.len() + NS.len();
    for (key, values) in KEYS.iter().zip(&lists) {
        size += key.len() + 10 + values.len().div_ceil(3) * 4;
    }
    output.reserve(size);
    output.extend_from_slice(&old.as_bytes()[..at]);
    if !attrs.contains("xmlns:typer=") {
        output.extend_from_slice(NS.as_bytes());
    }
    for (key, values) in KEYS.iter().zip(lists) {
        if values.is_empty() {
            continue;
        }
        output.extend_from_slice(b" typer:");
        output.extend_from_slice(key.as_bytes());
        output.extend_from_slice(b"=\"");
        let pos = output.len();
        output.resize(pos + values.len().div_ceil(3) * 4, 0);
        STANDARD.encode_slice(values, &mut output[pos..]).ok()?;
        output.push(b'"');
    }
    output.extend_from_slice(&old.as_bytes()[at..]);
    Some(())
}

fn read(xmp: &str, output: &mut Vec<u8>, ends: &mut [u32; 9]) -> Option<()> {
    let mut raw = [None; 8];
    properties(xmp, |prop| {
        if raw[prop.index].is_none() {
            raw[prop.index] = Some(prop.data.trim_matches(space));
        }
    })?;
    output.clear();
    ends[0] = 0;
    for (i, payload) in raw.into_iter().enumerate() {
        if let Some(value) = payload {
            if value.is_empty() {
                return None;
            }
            if value.bytes().any(|b| b.is_ascii_whitespace()) {
                let clean = value
                    .bytes()
                    .filter(|b| !b.is_ascii_whitespace())
                    .collect::<Vec<_>>();
                STANDARD.decode_vec(clean, output).ok()?;
            } else {
                STANDARD.decode_vec(value, output).ok()?;
            }
        }
        ends[i + 1] = output.len() as u32;
    }
    Some(())
}
#[derive(Default)]
struct Packet {
    input: Vec<u8>,
    ends: [u32; 9],
    out: Vec<u8>,
}
thread_local! {static XMP: RefCell<Packet>=RefCell::default();}
#[unsafe(no_mangle)]
pub extern "C" fn xmp_input(n: usize) -> *mut u8 {
    XMP.with_borrow_mut(|ws| {
        ws.ends.fill(0);
        ws.out.clear();
        if !(1..=LIMIT).contains(&n) {
            ws.input.clear();
            return std::ptr::null_mut();
        }
        ws.input.resize(n, 0);
        ws.input.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn xmp_offsets() -> *mut u32 {
    XMP.with_borrow_mut(|ws| ws.ends.as_mut_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn xmp_values() -> *const u8 {
    XMP.with_borrow_mut(|ws| {
        let Ok(src) = str::from_utf8(&ws.input) else {
            return std::ptr::null();
        };
        if !src.is_empty() && read(src, &mut ws.out, &mut ws.ends).is_some() {
            return ws.out.as_ptr();
        }
        std::ptr::null()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn xmp_replace() -> *const u8 {
    XMP.with_borrow_mut(|ws| {
        if ws.input.is_empty() || !ws.ends.is_sorted() || ws.ends[8] as usize != ws.input.len() {
            return std::ptr::null();
        }
        let Ok(src) = str::from_utf8(&ws.input[..ws.ends[0] as usize]) else {
            return std::ptr::null();
        };
        let lists =
            std::array::from_fn(|i| &ws.input[ws.ends[i] as usize..ws.ends[i + 1] as usize]);
        if write(src, lists, &mut ws.out).is_some() {
            ws.ends[0] = ws.out.len() as u32;
            return ws.out.as_ptr();
        }
        std::ptr::null()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn updated(src: &str, values: [&[u8]; 8]) -> String {
        let mut buf = vec![];
        write(src, values, &mut buf).unwrap();
        String::from_utf8(buf).unwrap()
    }
    #[test]
    fn foreign_properties_survive_an_in_place_update() {
        let lists: [&[u8]; 8] = [b"[1]", b"[20]", b"[345]", b"", b"", b"", b"", b"[5678]"];
        let old = "\u{feff}<rdf:DescriptionExtra/><rdf:Description x:label=\"講談社\" typer:sfx=\"ABCD\" a:b=\"🎧\">\n<typer:sfx>AA</typer:sfx><x:tag>é</x:tag> <typer:studio> AAAA </typer:studio></rdf:Description>  ";
        let out = updated(old, lists);
        let empty: [&[u8]; 8] = [b""; 8];
        let before = format!(
            "\u{feff}<rdf:DescriptionExtra/><rdf:Description x:label=\"講談社\" a:b=\"🎧\"{NS}><x:tag>é</x:tag></rdf:Description>  "
        );
        assert_eq!(updated(&out, empty), before);
        assert_eq!(updated(&out, lists), out);
        assert_eq!(updated("custom", lists), updated(NEW, lists));
        assert_eq!(updated("custom", empty), "custom");
        let mut buf = vec![];
        let mut ends = [0; 9];
        read(&out, &mut buf, &mut ends).unwrap();
        for (i, &list) in lists.iter().enumerate() {
            assert_eq!(list, &buf[ends[i] as usize..ends[i + 1] as usize]);
        }
    }
    #[test]
    fn element_or_attribute_and_first_wins_on_read() {
        let mut buf = vec![];
        let mut ends = [0; 9];
        read(
            "<typer:studio> Wzcs \tIDVd\n</typer:studio> typer:studio=\"WzFd\" typer:sfx=\"WzJd\"",
            &mut buf,
            &mut ends,
        )
        .unwrap();
        assert_eq!(&buf, b"[2][7, 5]");
        assert_eq!(ends, [0, 3, 3, 3, 3, 3, 3, 3, 9]);
        for bad in [
            "typer:sfx=\"-\"",
            "<typer:studio>WzFd</x>",
            "typer:studio=\"",
            "typer:letters=\"\"",
        ] {
            assert!(read(bad, &mut buf, &mut ends).is_none());
        }
    }
    #[test]
    fn checked_input_is_reusable() {
        assert!(xmp_input(0).is_null());
        assert!(xmp_input(LIMIT + 1).is_null());
        assert!(xmp_values().is_null());
        assert!(xmp_replace().is_null());
        assert!(!xmp_input(3).is_null());
        XMP.with_borrow_mut(|p| {
            p.input.copy_from_slice(b"[0]");
            p.ends[8] = 3;
            p.ends[3] = 16;
        });
        assert!(xmp_replace().is_null());
        XMP.with_borrow_mut(|p| p.ends[3] = 0);
        assert!(!xmp_replace().is_null());
        let out = XMP.with_borrow(|p| p.out.clone());
        assert!(!xmp_input(out.len()).is_null());
        XMP.with_borrow_mut(|p| p.input = out);
        assert!(!xmp_values().is_null());
        XMP.with_borrow(|p| assert_eq!(&p.out, b"[0]"));
    }
}
