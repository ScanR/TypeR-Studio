//! Photoshop swatches. Keep a plain colour table when the optional
//! list of names is cut short, as with early ACO writers.
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};

#[derive(Default)]
struct List {
    entries: Vec<Value>,
    skipped: usize,
}
impl List {
    fn add(&mut self, values: Option<[f64; 3]>, name: String) -> Result<()> {
        if let Some(rgb) = values {
            ensure!(rgb.iter().all(|v| v.is_finite()), "Invalid colour");
            let hex = rgb.map(|v| v.round() as u8);
            self.entries
                .push(json!({"hex":format!("#{}",super::dump(&hex)),"name":name}));
        } else {
            self.skipped += 1;
        }
        Ok(())
    }
    fn finish(self) -> Value {
        let mut out = Value::Null;
        out["swatches"] = self.entries.into();
        out["skipped"] = self.skipped.into();
        out
    }
}
fn cmyk(c: f64, m: f64, y: f64, k: f64) -> [f64; 3] {
    [c, m, y].map(|v| 255. * (1. - v) * (1. - k))
}
fn hsb(h: f64, s: f64, v: f64) -> [f64; 3] {
    [5., 3., 1.].map(|x| {
        let k = (x + h / 60.) % 6.;
        (v - v * s * k.min(4. - k).clamp(0., 1.)) * 255.
    })
}
fn lab(l: f64, a: f64, b: f64) -> [f64; 3] {
    let fy = (l + 16.) / 116.;
    let f = |v: f64| {
        if v > 6. / 29. {
            v * v * v
        } else {
            3. * (6. / 29.) * (6. / 29.) * (v - 4. / 29.)
        }
    };
    let (x, y, z) = (0.9642 * f(fy + a / 500.), f(fy), 0.8251 * f(fy - b / 200.));
    // Bradford adaptation of the D50 reference white to sRGB's D65.
    let x65 = 0.9555766 * x - 0.0230393 * y + 0.0631636 * z;
    let y65 = -0.0282895 * x + 1.0099416 * y + 0.0210077 * z;
    let z65 = 0.0122982 * x - 0.020483 * y + 1.3299098 * z;
    [
        3.2404542 * x65 - 1.5371385 * y65 - 0.4985314 * z65,
        -0.969266 * x65 + 1.8760108 * y65 + 0.041556 * z65,
        0.0556434 * x65 - 0.2040259 * y65 + 1.0572252 * z65,
    ]
    .map(|v| {
        255. * if v <= 0.0031308 {
            12.92 * v
        } else {
            1.055 * v.powf(1. / 2.4) - 0.055
        }
    })
}

struct Input<'a>(&'a [u8]);
impl<'a> Input<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        self.0.split_off(..n).context("Short swatches file")
    }
    fn u16(&mut self) -> Result<u16> {
        Ok(u16::from_be_bytes(self.take(2)?.try_into().unwrap()))
    }
    fn u32(&mut self) -> Result<u32> {
        Ok(u32::from_be_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn float(&mut self) -> Result<f64> {
        Ok(f64::from(f32::from_bits(self.u32()?)))
    }
    fn label(&mut self, n: usize) -> Result<String> {
        let bytes = self.take(n.checked_mul(2).context("Name length")?)?;
        let units = bytes
            .as_chunks::<2>()
            .0
            .iter()
            .map(|u| u16::from_be_bytes(*u))
            .filter(|&v| v != 0);
        let text = char::decode_utf16(units).collect::<Result<String, _>>()?;
        Ok(text
            .trim_matches(|c: char| c == '\u{feff}' || c.is_whitespace() && c != '\u{85}')
            .to_owned())
    }
    fn section(&mut self, version: u16) -> Result<List> {
        ensure!(self.u16()? == version, "Bad ACO header");
        let count = self.u16()? as usize;
        ensure!(count <= self.0.len() / 10, "Short colour table");
        let mut out = List::default();
        for _ in 0..count {
            let space = self.u16()?;
            let [w, x, y, z] = [self.u16()?, self.u16()?, self.u16()?, self.u16()?].map(f64::from);
            let rgb = match space {
                0 => Some([w / 257., x / 257., y / 257.]),
                1 => Some(hsb(w / 65536. * 360., x / 65535., y / 65535.)),
                2 => Some(cmyk(
                    1. - w / 65535.,
                    1. - x / 65535.,
                    1. - y / 65535.,
                    1. - z / 65535.,
                )),
                7 => Some(lab(
                    w / 100.,
                    f64::from(x as u16 as i16) / 100.,
                    f64::from(y as u16 as i16) / 100.,
                )),
                8 => Some([255. * (1. - w.min(10000.) / 10000.); 3]),
                _ => None,
            };
            let name = if version == 2 {
                let n = self.u32()? as usize;
                self.label(n)?
            } else {
                String::new()
            };
            out.add(rgb, name)?;
        }
        Ok(out)
    }
    fn exchange(&mut self) -> Result<List> {
        ensure!(self.take(4)? == b"ASEF", "Bad ASE header");
        self.take(4)?;
        let count = self.u32()?;
        let mut out = List::default();
        for _ in 0..count {
            if self.0.len() < 6 {
                break;
            }
            let kind = self.u16()?;
            let len = self.u32()? as usize;
            if len > self.0.len() {
                break;
            }
            let mut item = Input(self.take(len)?);
            if kind != 1 {
                continue;
            }
            ensure!(
                out.entries.len() + out.skipped < 250_000,
                "Too many swatches"
            );
            let n = item.u16()? as usize;
            let name = item.label(n)?;
            let rgb = match item.take(4)? {
                b"RGB " => Some([
                    item.float()? * 255.,
                    item.float()? * 255.,
                    item.float()? * 255.,
                ]),
                b"CMYK" => Some(cmyk(
                    item.float()?,
                    item.float()?,
                    item.float()?,
                    item.float()?,
                )),
                b"Gray" => Some([item.float()? * 255.; 3]),
                b"LAB " => {
                    let l = item.float()?;
                    Some(lab(
                        if l <= 1. { l * 100. } else { l },
                        item.float()?,
                        item.float()?,
                    ))
                }
                _ => None,
            };
            out.add(rgb, name)?;
        }
        Ok(out)
    }
}
pub(super) fn read(bytes: &[u8], exchange: bool) -> Result<Value> {
    let mut r = Input(bytes);
    if exchange || bytes.starts_with(b"ASEF") {
        return Ok(r.exchange()?.finish());
    }
    if bytes.starts_with(&[0, 2]) {
        return Ok(r.section(2)?.finish());
    }
    let plain = r.section(1)?;
    if r.0.starts_with(&[0, 2])
        && let Ok(named) = r.section(2)
    {
        return Ok(named.finish());
    }
    Ok(plain.finish())
}
pub(super) fn write(value: &Value) -> Result<Vec<u8>> {
    let entries = value["swatches"].as_array().context("Swatch list")?;
    let count = u16::try_from(entries.len())?;
    let mut out = Vec::with_capacity(entries.len() * 32 + 8);
    for version in [1u16, 2] {
        out.extend_from_slice(&version.to_be_bytes());
        out.extend_from_slice(&count.to_be_bytes());
        for v in entries {
            let hex = v["hex"].as_str().context("Swatch RGB")?;
            if !hex.is_ascii() || hex.len() != 7 || !hex.starts_with('#') {
                bail!("Bad swatch");
            }
            out.extend_from_slice(&[0, 0]);
            for start in [1, 3, 5] {
                let byte = u8::from_str_radix(&hex[start..start + 2], 16)?;
                out.extend_from_slice(&[byte, byte]);
            }
            out.extend_from_slice(&[0, 0]);
            if version == 2 {
                let name = v["name"].as_str().unwrap_or_default();
                out.extend_from_slice(&(name.encode_utf16().count() as u32 + 1).to_be_bytes());
                for unit in name.encode_utf16() {
                    out.extend_from_slice(&unit.to_be_bytes());
                }
                out.extend_from_slice(&[0, 0]);
            }
        }
    }
    Ok(out)
}
#[cfg(test)]
mod tests {
    #[test]
    fn truncated_names_fall_back_to_the_complete_colour_table() {
        let payload = serde_json::json!({"swatches":[{"hex":"#111213","name":"青"},{"hex":"#000000","name":"🎴"}],"skipped":0});
        let data = super::write(&payload).unwrap();
        assert_eq!(super::read(&data, false).unwrap(), payload);
        for n in 0..24 {
            assert!(super::read(&data[..n], false).is_err());
        }
        for n in 24..data.len() {
            let v = super::read(&data[..n], false).unwrap();
            assert_eq!(v["swatches"][0]["hex"], "#111213");
            assert_eq!(v["swatches"][1]["name"], "");
        }
    }
}
