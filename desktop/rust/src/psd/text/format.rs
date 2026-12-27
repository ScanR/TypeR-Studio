//! Number spelling and document style keys used by Photoshop's text
//! engine. The file spells a decimal with at least one fractional digit
//! and stores colour channels in the interval 0..1.
use serde_json::Value;
use std::fmt::Write as _;

pub(super) fn real(v: f64) -> String {
    let f = if v.is_finite() { v as f32 } else { 0. };
    let x = f64::from(f);
    if x.abs() >= 1.0e21 {
        let mut s = format!("{x:e}");
        if let Some(i) = s.find('e') {
            s.insert(i + 1, '+');
        }
        return s;
    }
    if x.abs() >= 1.0e10 {
        return format!("{x:.0}.0");
    }
    // f32 -> f64 followed by an exact integer scale retains all the
    // significand bits. Match toFixed's ties away from zero.
    let scaled = (x.abs() * 100_000.).round() as u64;
    if scaled == 0 {
        return "0.0".to_owned();
    }
    let mut out = String::with_capacity(16);
    if x < 0. {
        out.push('-');
    }
    if scaled >= 100_000 {
        write!(out, "{}", scaled / 100_000).unwrap();
    }
    write!(out, ".{:05}", scaled % 100_000).unwrap();
    while out.ends_with('0') {
        out.pop();
    }
    if out.ends_with('.') {
        out.push('0');
    }
    out
}
pub(super) fn whole(v: f64) -> String {
    if v.fract() != 0. {
        return real(v);
    }
    if v == 0. {
        return "0".into();
    }
    if v.abs() >= 1.0e21 {
        return format!("{v:e}").replace('e', "e+");
    }
    v.to_string()
}
fn paint(c: &Value) -> Option<String> {
    if c.get("a").is_some() {
        return None;
    }
    let channel = |key: &str| c[key].as_f64().map(|x| real(x / 255.));
    Some(format!(
        "<< /99 /SimplePaint /0 << /0 1 /1 [ 1.0 {} {} {} ] >> >>",
        channel("r")?,
        channel("g")?,
        channel("b")?
    ))
}

enum Format {
    Real,
    Value,
    Flag,
    Color,
}
use Format::{Color, Flag, Real, Value as Plain};

const STYLE: [(&str, u8, Format); 21] = [
    ("fontSize", 1, Real),
    ("fauxBold", 2, Plain),
    ("fauxItalic", 3, Plain),
    ("autoLeading", 4, Plain),
    ("leading", 5, Real),
    ("horizontalScale", 6, Real),
    ("verticalScale", 7, Real),
    ("tracking", 8, Plain),
    ("baselineShift", 9, Real),
    ("fontCaps", 12, Plain),
    ("fontBaseline", 13, Plain),
    ("strikethrough", 15, Flag),
    ("underline", 16, Flag),
    ("ligatures", 18, Plain),
    ("dLigatures", 19, Plain),
    ("baselineDirection", 35, Plain),
    ("fillColor", 53, Color),
    ("strokeColor", 54, Color),
    ("strokeFlag", 57, Plain),
    ("fillFirst", 58, Plain),
    ("outlineWidth", 63, Real),
];

pub(super) struct Style {
    pub font: String,
    pub auto: bool,
    pub kern: f64,
    sections: [String; 5],
}
impl Style {
    pub fn from(v: &Value) -> Option<Self> {
        if v.as_object()?.keys().any(|key| {
            !matches!(
                key.as_str(),
                "font" | "autoKerning" | "kerning" | "language"
            ) && !STYLE.iter().any(|(name, _, _)| name == key)
        }) {
            return None;
        }
        let mut sections: [String; 5] = std::array::from_fn(|_| String::new());
        for (name, key, how) in STYLE.iter() {
            let Some(field) = v.get(*name) else {
                continue;
            };
            let text = match how {
                Real => real(field.as_f64()?),
                Flag => u8::from(
                    field
                        .as_bool()
                        .or_else(|| field.as_f64().map(|f| f != 0.))?,
                )
                .to_string(),
                Color => paint(field)?,
                Plain => {
                    if let Some(b) = field.as_bool() {
                        b.to_string()
                    } else {
                        whole(field.as_f64()?)
                    }
                }
            };
            let index = match key {
                0..=10 => 0,
                11..=13 => 1,
                14..=19 => 2,
                20..=37 => 3,
                _ => 4,
            };
            write!(sections[index], " /{key} {text}").unwrap();
        }
        let font = v["font"]["name"].as_str()?;
        if font.is_empty() || font.len() > 4096 {
            return None;
        }
        Some(Self {
            font: font.to_owned(),
            auto: v["autoKerning"] != false,
            kern: v["kerning"].as_f64().unwrap_or(0.),
            sections,
        })
    }
    pub fn sheet(&self, font: usize, pair: u8, contextual: bool, language: Option<u32>) -> String {
        let [first, second, third, baseline, drawing] = &self.sections;
        let lang = language.map_or_else(|| "0.0".to_owned(), |v| v.to_string());
        format!(
            "<< /0 {font}{first} /11 {pair}{second} /14 0{third} /20 {contextual}{baseline} /38 {lang}{drawing} /92 0.0 >>"
        )
    }
}

pub(super) fn paragraph(p: &Value, direction: Option<u32>) -> Option<String> {
    let keys = [
        "firstLineIndent",
        "startIndent",
        "endIndent",
        "spaceBefore",
        "spaceAfter",
        "autoLeading",
        "leadingType",
        "autoHyphenate",
        "hyphenatedWordSize",
        "preHyphen",
        "postHyphen",
        "consecutiveHyphens",
        "zone",
        "hanging",
        "justification",
    ];
    if !p.is_null() && p.as_object()?.keys().any(|k| !keys.contains(&k.as_str())) {
        return None;
    }
    let justify = match p.get("justification").map_or(Some("left"), Value::as_str)? {
        "left" => 0,
        "right" => 1,
        "center" => 2,
        "justify-left" => 3,
        "justify-right" => 4,
        "justify-center" => 5,
        "justify-all" => 6,
        _ => return None,
    };
    let number = |i: usize, default: f64| p[keys[i]].as_f64().unwrap_or(default);
    let flag = |i: usize, default: bool| p[keys[i]].as_bool().unwrap_or(default);
    let mut properties = format!("<< /0 {justify}");
    for i in 0..5 {
        write!(properties, " /{} {}", i + 1, real(number(i, 0.))).unwrap();
    }
    write!(
        properties,
        " /7 {} /8 {} /9 {}",
        real(number(5, 1.2)),
        whole(number(6, 0.)),
        flag(7, true)
    )
    .unwrap();
    for (i, d) in [6., 2., 2., 8.].into_iter().enumerate() {
        write!(properties, " /{} {}", i + 10, whole(number(i + 8, d))).unwrap();
    }
    write!(properties," /14 {} /17 [ .8 1.0 1.33 ] /18 [ 0.0 0.0 0.0 ] /19 [ 1.0 1.0 1.0 ] /21 {} /23 true /24 0 /25 0 /29 false",real(number(12,36.)),flag(13,false)).unwrap();
    if let Some(way @ (0 | 1)) = direction {
        write!(properties, " /33 {way}").unwrap();
    }
    properties.push_str(" >>");
    Some(properties)
}

pub(super) fn frame(text: &Value, fresh: bool) -> Option<String> {
    let last = if fresh { " /22 .025" } else { "" };
    let way = if text["orientation"] == "vertical" {
        " /1 2"
    } else {
        ""
    };
    if text["shapeType"] == "point" {
        return Some(format!(
            "<< /0 << /2 <<{way} /6 [ -1.0 -1.0 ] /11 << /4 -1 /18 -1.0{last} >> >> >> >>"
        ));
    }
    if text["shapeType"] != "box" {
        return None;
    }
    let p = &text["boxBounds"];
    if !p.is_null() && p.as_array()?.len() != 4 {
        return None;
    }
    let [l, t, r, b] = [0usize, 1, 2, 3].map(|i| real(p[i].as_f64().unwrap_or(0.)));
    let corners = [(&l, &t), (&r, &t), (&r, &b), (&l, &b), (&l, &t)];
    let mut path = String::new();
    for segment in corners.windows(2) {
        for (x, y) in segment {
            write!(path, " {x} {y} {x} {y}").unwrap();
        }
    }
    Some(format!(
        "<< /0 << /1 << /0 [{path} ] >> /2 << /0 1{way} /6 [ -2.0 -2.0 ] /10 << /0 2 /1 0.0 >> /11 << /4 -2 /18 -2.0{last} >> >> >> >>"
    ))
}

#[cfg(test)]
mod tests {
    #[test]
    fn text_number_spelling() {
        for (v, result) in [
            (0.015625, ".01563"),
            (-0.015625, "-.01563"),
            (0.5, ".5"),
            (-1e-8, "0.0"),
            (12., "12.0"),
            (166.6666667, "166.66667"),
            (-2.01, "-2.01"),
            (1.0 / 3.0, ".33333"),
        ] {
            assert_eq!(super::real(v), result);
        }
        assert_eq!(super::whole(-0.), "0");
    }
}
