use super::*;
pub(super) struct Page {
    pub(super) paths: Vec<Drawing>,
    pub(super) styles: BTreeMap<u32, pen::Style>,
}
struct Packet<'a>(&'a [u8]);
impl<'a> Packet<'a> {
    fn word(&mut self) -> Option<u32> {
        let (bytes, rest) = self.0.split_at_checked(4)?;
        self.0 = rest;
        Some(u32::from_le_bytes(bytes.try_into().ok()?))
    }
    fn blob(&mut self) -> Option<&'a [u8]> {
        let len = self.word()? as usize;
        let (bytes, rest) = self.0.split_at_checked(len)?;
        self.0 = rest;
        Some(bytes)
    }
}
pub(super) fn word(data: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(data.get(at..at + 4)?.try_into().ok()?))
}
pub(super) fn number(data: &[u8], at: usize) -> Option<f64> {
    let f = f64::from_be_bytes(data.get(at..at + 8)?.try_into().ok()?);
    (f.is_finite() && f.abs() < 1e9).then_some(f)
}
pub(super) fn fraction(data: &[u8], at: usize) -> Option<f64> {
    let value = f32::from_bits(word(data, at)?);
    value.is_finite().then_some(f64::from(value))
}
pub(super) fn point(data: &[u8], at: usize) -> Option<Point> {
    Some([number(data, at)?, number(data, at + 8)?])
}
fn color(data: &[u8], at: usize) -> u8 {
    (0.299 * f64::from(data[at])
        + 0.587 * f64::from(data[at + 4])
        + 0.114 * f64::from(data[at + 8]))
    .round() as u8
}
fn vertex(data: &[u8]) -> Option<Knob> {
    Some(Knob {
        p: point(data, 0)?,
        corner: word(data, 32)? & 3 != 0,
        pressure: fraction(data, 36)?,
        taper: fraction(data, 52)?,
        c1: if data.len() >= 104 {
            Some(point(data, 88)?)
        } else {
            None
        },
        c2: if data.len() >= 120 {
            Some(point(data, 104)?)
        } else {
            None
        },
    })
}
fn object_list(
    mut data: &[u8],
    kind: Kind,
    paths: &mut Vec<Drawing>,
    vertices: &mut usize,
) -> Option<()> {
    if data.is_empty() {
        return Some(());
    }
    if word(data, 0)? == 0 {
        data = data.get(8..)?;
    }
    let mut prior = None;
    while data.len() >= 72 {
        let size = word(data, 0)? as usize;
        let stride = word(data, 8)? as usize;
        let n = word(data, 16)? as usize;
        if !(72..=256).contains(&size)
            || !(88..=256).contains(&stride)
            || n > MAX_VERTICES
            || paths.len() >= MAX_OBJECTS
        {
            return None;
        }
        let (header, bytes) = data.split_at_checked(size)?;
        let (rows, next) = bytes.split_at_checked(n.checked_mul(stride)?)?;
        data = next;
        if n < if kind == Kind::Stroke { 1 } else { 3 } {
            continue;
        }
        let flags = word(header, 20)?;
        let opacity = number(header, 64)?;
        let ink = color(header, 40);
        let fill = if kind == Kind::Balloon {
            color(header, 52)
        } else {
            ink
        };
        let (style, radius) = if matches!(size, 88 | 92 | 96) {
            let mut id = word(header, size - 16)?;
            if size > 88 && id == 0 {
                id = word(header, size - 20)?;
            }
            (id, number(header, size - 12)?)
        } else {
            (0, 0.)
        };
        if !(0.0..=6000.0).contains(&radius) {
            return None;
        }
        let mut pen = Pen { ink, radius, style };
        if kind == Kind::Balloon {
            if size == 96 && matches!(word(header, 72)?, 0x111 | 0x311) {
                pen = prior.unwrap_or(pen);
            } else {
                prior = Some(pen);
            }
        }
        let points = rows
            .chunks_exact(stride)
            .map(vertex)
            .collect::<Option<Vec<_>>>()?;
        let closed = kind != Kind::Stroke || flags & 0x1000 != 0;
        let curved = flags & 0x80 != 0 || (size == 88 && flags & 0x70 == 0);
        let line = outline::line(&points, closed, curved, flags, vertices)?;
        paths.push(Drawing {
            line,
            kind,
            pen,
            fill,
            opacity,
        });
    }
    Some(())
}
pub(super) fn page(bytes: &[u8]) -> Option<Page> {
    let mut raw = Packet(bytes);
    let mut paths = Vec::new();
    let mut vertices = MAX_VERTICES;
    for kind in [Kind::Fill, Kind::Balloon, Kind::Stroke] {
        object_list(raw.blob()?, kind, &mut paths, &mut vertices)?;
    }
    if paths.is_empty() {
        return None;
    }
    let mut saved = Vec::new();
    let n = raw.word()? as usize;
    if n > MAX_OBJECTS {
        return None;
    }
    for _ in 0..n {
        saved.push((raw.word()?, raw.word()? != 0, raw.blob()?));
    }
    let mut graphs = BTreeMap::new();
    let count = raw.word()? as usize;
    if count > MAX_OBJECTS {
        return None;
    }
    for _ in 0..count {
        let key = raw.word()?;
        let length = raw.word()? as usize;
        let buffer = raw.blob()?;
        if length > 4096 {
            return None;
        }
        let end = length.min(buffer.len() / 16);
        let graph = (0..end)
            .map(|i| point(buffer, i * 16))
            .collect::<Option<Vec<_>>>()?;
        graphs.insert(key, std::rc::Rc::new(graph));
    }
    if !raw.0.is_empty() {
        return None;
    }
    let mut styles = BTreeMap::new();
    for (id, soft, style) in saved {
        styles.insert(id, pen::Style::parse(soft, style, &graphs)?);
    }
    Some(Page { paths, styles })
}
