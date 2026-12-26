//! Image resolution is used for text size and print export, independent
//! of the number of decoded pixels. A nontrivial orientation, profile
//! or unknown XMP representation is delegated to the browser.
fn sane(v: f64) -> f64 {
    if !(1.0..=10000.).contains(&v) {
        0.
    } else if (v - v.round()).abs() < 0.05 {
        v.round()
    } else {
        (v * 100.).round() / 100.
    }
}
fn word(data: &[u8], at: usize) -> Option<usize> {
    Some(u16::from_be_bytes(data.get(at..at + 2)?.try_into().ok()?) as usize)
}
fn number(data: &[u8], at: usize) -> Option<usize> {
    Some(u32::from_be_bytes(data.get(at..at + 4)?.try_into().ok()?) as usize)
}
pub(super) fn exif(mut bytes: &[u8]) -> Option<f64> {
    if let Some(tiff) = bytes.strip_prefix(b"Exif\0\0") {
        bytes = tiff;
    }
    let little = match bytes.get(..4)? {
        b"II*\0" => true,
        b"MM\0*" => false,
        _ => return None,
    };
    let short = |at| -> Option<u16> {
        let v = bytes.get(at..at + 2)?.try_into().ok()?;
        Some(if little {
            u16::from_le_bytes(v)
        } else {
            u16::from_be_bytes(v)
        })
    };
    let long = |at| -> Option<u32> {
        let v = bytes.get(at..at + 4)?.try_into().ok()?;
        Some(if little {
            u32::from_le_bytes(v)
        } else {
            u32::from_be_bytes(v)
        })
    };
    let ifd = long(4)? as usize;
    let mut dpi = 0.;
    let mut units = 2;
    for i in 0..short(ifd)? as usize {
        let at = ifd + 2 + 12 * i;
        match short(at)? {
            0x112 if short(at + 8)? != 1 => return None,
            0x11a => {
                let x = long(at + 8)? as usize;
                dpi = f64::from(long(x)?) / f64::from(long(x + 4)?);
            }
            0x128 => units = short(at + 8)?,
            _ => (),
        }
    }
    Some(sane(match units {
        1 => 0.,
        3 => dpi * 2.54,
        _ => dpi,
    }))
}
fn photoshop(data: &[u8]) -> Option<f64> {
    let mut at = 14;
    let mut dpi = 0.;
    while at + 12 <= data.len() && data.get(at..at + 4)? == b"8BIM" {
        let id = word(data, at + 4)?;
        let off = at + 6 + ((usize::from(data[at + 6]) + 2) & !1);
        let len = number(data, off)?;
        if id == 0x03ed && len >= 8 {
            dpi = sane(number(data, off + 4)? as f64 / 65536.);
        }
        at = off + 4 + len + (len % 2);
    }
    Some(dpi)
}
pub(super) fn jpeg(data: &[u8]) -> Option<f64> {
    let (mut photoshop_dpi, mut jfif, mut exif_dpi) = (0., 0., 0.);
    let mut at = 2;
    while at + 4 <= data.len() {
        if data[at] != 255 {
            return None;
        }
        at += 1;
        if data[at] == 255 {
            continue;
        }
        let marker = data[at];
        if matches!(marker, 0xda | 0xd9) {
            return Some(
                [photoshop_dpi, exif_dpi, jfif]
                    .into_iter()
                    .find(|&v| v > 0.)
                    .unwrap_or(0.),
            );
        }
        at += 1;
        if marker == 1 || (0xd0..=0xd8).contains(&marker) {
            continue;
        }
        let len = word(data, at)?;
        let block = data.get(at + 2..at + len)?;
        match marker {
            0xe0 if block.starts_with(b"JFIF\0") && block.len() >= 12 => {
                let density = word(block, 8)? as f64;
                jfif = sane(match block[7] {
                    1 => density,
                    2 => density * 2.54,
                    _ => 0.,
                });
            }
            0xe1 if block.starts_with(b"Exif\0") => exif_dpi = exif(block)?,
            0xe1 if block.starts_with(b"http://ns.adobe.com/xap/1.0/") => return None,
            0xe2 if block.starts_with(b"ICC_PROFILE\0") => {
                if block.get(12..14)? != [1, 1] || !super::canvas_srgb(&block[14..]) {
                    return None;
                }
            }
            0xed if block.starts_with(b"Photoshop 3.0\0") => photoshop_dpi = photoshop(block)?,
            _ => (),
        }
        at += len;
    }
    None
}
pub(super) fn png(data: &[u8]) -> Option<(f64, Option<u32>)> {
    let mut at = 8;
    let (mut gamma, mut srgb) = (None, false);
    let (mut physical, mut dpi) = (None, 0.);
    while at + 12 <= data.len() {
        let n = number(data, at)?;
        let payload = data.get(at + 8..at + 8 + n)?;
        match &data[at + 4..at + 8] {
            b"iCCP" | b"cICP" | b"acTL" => return None,
            b"sRGB" => srgb = true,
            b"gAMA" => {
                let value = number(payload, 0)?;
                if !(1..=1_000_000).contains(&value) {
                    return None;
                }
                if !(45450..=45460).contains(&value) {
                    gamma = Some(value as u32);
                }
            }
            b"cHRM" => {
                // Decode with the platform colour manager if primaries differ from sRGB.
                let standard = [31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000];
                if n != 32
                    || standard
                        .iter()
                        .enumerate()
                        .any(|(i, &v)| number(payload, i * 4) != Some(v))
                {
                    return None;
                }
            }
            b"iTXt" if payload.starts_with(b"XML:com.adobe.xmp\0") => return None,
            b"pHYs" if n == 9 && payload[8] == 1 => {
                physical = Some(sane(number(payload, 0)? as f64 * 0.0254))
            }
            b"eXIf" => dpi = exif(payload)?,
            b"IEND" => {
                return Some((
                    physical.filter(|v| *v > 0.).unwrap_or(dpi),
                    if srgb { None } else { gamma },
                ));
            }
            _ => (),
        }
        at += n + 12;
    }
    None
}
