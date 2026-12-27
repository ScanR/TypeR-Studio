//! XML escaping and scalar formats shared by IDML frames and stories.
use super::{Context, Result, Value, ensure};

#[derive(Clone, Copy, PartialEq, Eq, Hash, Default)]
pub(super) struct Color {
    pub red: u8,
    pub green: u8,
    pub blue: u8,
}
impl Color {
    pub fn from(v: &Value) -> Result<Self> {
        if v.is_null() {
            return Ok(Self::default());
        }
        let channel = |key: &str, short: &str| {
            v.get(key)
                .or_else(|| v.get(short))
                .and_then(Value::as_f64)
                .filter(|v| v.fract() == 0. && (0.0..=255.0).contains(v))
                .map(|n| n as u8)
                .context("Invalid color channel")
        };
        Ok(Self {
            red: channel("red", "r")?,
            green: channel("green", "g")?,
            blue: channel("blue", "b")?,
        })
    }
}
pub(super) fn quote(text: &str, attribute: bool) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '\0'..='\u{8}' | '\u{b}' | '\u{c}' | '\u{e}'..='\u{1f}' | '\u{fffe}' | '\u{ffff}' => {}
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' if attribute => out.push_str("&quot;"),
            '\r' if attribute => out.push_str("&#13;"),
            '\t' if attribute => out.push_str("&#9;"),
            '\n' if attribute => out.push_str("&#10;"),
            _ => out.push(c),
        }
    }
    out
}
pub(super) fn attr(text: &str) -> String {
    quote(text, true)
}
pub(super) fn number(value: f64) -> String {
    let v = value * 10_000.;
    let n = if v - v.floor() >= 0.5 {
        v.floor() + 1.
    } else {
        v.floor()
    };
    if n == 0. {
        "0".into()
    } else {
        (n / 10_000.).to_string()
    }
}
pub(super) fn entry(d: &Value, key: &str) -> f64 {
    d.get(key)
        .and_then(|v| {
            v.as_f64()
                .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
        })
        .filter(|v| v.is_finite())
        .unwrap_or_default()
}
pub(super) fn nonzero(n: f64, f: f64) -> f64 {
    if n != 0. { n } else { f }
}
pub(super) fn finite(v: f64) -> Result<f64> {
    ensure!(
        v.is_finite() && v.abs() < 1e12,
        "IDML coordinate outside range"
    );
    Ok(v)
}
pub(super) fn id(counter: &mut usize) -> String {
    let name = format!("u{:x}", *counter);
    *counter += 1;
    name
}
