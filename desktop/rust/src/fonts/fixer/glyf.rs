//! Decompress TrueType point flags and coordinate deltas. Component
//! expansion keeps the original off-curve points for the pen tool.
use super::{Glyph, Point, Reader, Tables, i16_at, u16_at, u32_at};
use anyhow::{Context, Result, bail, ensure};

const MAX_POINTS: usize = 2_000_000;
const MAX_COMPONENTS: usize = 120_000;

fn simple(r: &mut Reader, count: usize, budget: &mut usize) -> Result<Vec<Vec<Point>>> {
    let mut ends = Vec::with_capacity(count);
    let mut n = 0usize;
    for _ in 0..count {
        let limit = r.u16()? as usize + 1;
        ensure!(limit > n, "Overlapping contours");
        n = limit;
        ends.push(limit);
    }
    *budget = budget.checked_sub(n).context("Font has too many points")?;
    let skip = r.u16()? as usize;
    r.take(skip)?;
    let mut flags = Vec::with_capacity(n);
    while flags.len() < n {
        let f = r.take(1)?[0];
        let count = if f & 8 != 0 {
            r.take(1)?[0] as usize + 1
        } else {
            1
        };
        ensure!(flags.len() + count <= n, "Invalid repeat flag");
        flags.resize(flags.len() + count, f);
    }
    let mut points = vec![Point::default(); n];
    for (axis, short, same) in [(0, 2, 16), (1, 4, 32)] {
        let mut current = 0i32;
        for (&f, p) in flags.iter().zip(&mut points) {
            current += if f & short != 0 {
                let d = i32::from(r.take(1)?[0]);
                if f & same != 0 { d } else { -d }
            } else if f & same != 0 {
                0
            } else {
                i32::from(r.i16()?)
            };
            let v = i16::try_from(current)?;
            if axis == 0 {
                p.x = v;
                p.on_curve = f & 1 != 0;
            } else {
                p.y = v;
            }
        }
    }
    let mut from = 0;
    Ok(ends
        .into_iter()
        .map(|to| {
            let ring = points[from..to].to_vec();
            from = to;
            ring
        })
        .collect())
}

struct Decoder<'a> {
    ranges: Vec<usize>,
    glyf: &'a [u8],
    remaining: usize,
    components: usize,
}
impl Decoder<'_> {
    fn contours(&mut self, idx: usize, level: usize) -> Result<Vec<Vec<Point>>> {
        ensure!(level < 32 && idx + 1 < self.ranges.len(), "Bad component");
        let range = self.ranges[idx]..self.ranges[idx + 1];
        let bytes = self.glyf.get(range).context("Invalid glyph range")?;
        if bytes.is_empty() {
            return Ok(Vec::new());
        }
        let mut r = Reader(bytes);
        let count = r.i16()?;
        r.take(8)?;
        if count == 0 {
            return Ok(Vec::new());
        }
        if count > 0 {
            return simple(&mut r, count as usize, &mut self.remaining);
        }
        let mut out: Vec<Vec<Point>> = Vec::new();
        loop {
            self.components = self
                .components
                .checked_sub(1)
                .context("Too many glyph components")?;
            let flags = r.u16()?;
            let id = r.u16()? as usize;
            let xy = flags & 2 != 0;
            let mut arg = || -> Result<i32> {
                if flags & 1 != 0 {
                    let v = r.u16()?;
                    Ok(if xy {
                        i32::from(v as i16)
                    } else {
                        i32::from(v)
                    })
                } else {
                    let v = r.take(1)?[0];
                    Ok(if xy { i32::from(v as i8) } else { i32::from(v) })
                }
            };
            let (a, b) = (arg()?, arg()?);
            let mut f = || Ok::<_, anyhow::Error>(f64::from(r.i16()?) / 16384.);
            let [xx, xy_scale, yx, yy] = match flags & (8 | 64 | 128) {
                0 => [1., 0., 0., 1.],
                8 => {
                    let s = f()?;
                    [s, 0., 0., s]
                }
                64 => [f()?, 0., 0., f()?],
                128 => [f()?, f()?, f()?, f()?],
                _ => bail!("Invalid component transform"),
            };
            let mut part = self.contours(id, level + 1)?;
            let transform = |x: f64, y: f64| [xx * x + yx * y, xy_scale * x + yy * y];
            let [dx, dy] = if xy {
                let v = [f64::from(a), f64::from(b)];
                if flags & 0x1800 == 0x800 {
                    transform(v[0], v[1])
                } else {
                    v
                }
            } else {
                let v = out
                    .iter()
                    .flatten()
                    .nth(a as usize)
                    .context("Parent point")?;
                let q = part
                    .iter()
                    .flatten()
                    .nth(b as usize)
                    .context("Component point")?;
                let [x, y] = transform(q.x.into(), q.y.into());
                [f64::from(v.x) - x, f64::from(v.y) - y]
            };
            for p in part.iter_mut().flatten() {
                let [x, y] = transform(p.x.into(), p.y.into());
                p.x = i16::try_from((x + dx + 0.5).floor() as i32)?;
                p.y = i16::try_from((y + dy + 0.5).floor() as i32)?;
            }
            out.append(&mut part);
            if flags & 32 == 0 {
                break;
            }
        }
        Ok(out)
    }
}

pub(super) fn read(t: &Tables) -> Result<Vec<Glyph>> {
    let n = u16_at(t.table(b"maxp")?, 4)? as usize;
    let long = i16_at(t.table(b"head")?, 50)?;
    ensure!(n != 0 && matches!(long, 0 | 1), "Bad loca format");
    let loca = t.table(b"loca")?;
    let glyf = t.table(b"glyf")?;
    let hmtx = t.table(b"hmtx")?;
    let nmetrics = u16_at(t.table(b"hhea")?, 34)? as usize;
    ensure!(nmetrics > 0 && nmetrics <= n, "Invalid metrics");
    let mut ranges = Vec::with_capacity(n + 1);
    for i in 0..=n {
        ranges.push(if long == 1 {
            u32_at(loca, i * 4)? as usize
        } else {
            u16_at(loca, i * 2)? as usize * 2
        });
    }
    let mut decoder = Decoder {
        ranges,
        glyf,
        remaining: MAX_POINTS,
        components: MAX_COMPONENTS,
    };
    let mut values = Vec::with_capacity(n);
    for i in 0..n {
        let width = u16_at(hmtx, i.min(nmetrics - 1) * 4)?;
        let lsb = i16_at(
            hmtx,
            if i < nmetrics {
                i * 4 + 2
            } else {
                nmetrics * 4 + (i - nmetrics) * 2
            },
        )?;
        let contours = decoder.contours(i, 0)?;
        values.push(Glyph {
            width,
            lsb: Some(lsb),
            contours,
        });
    }
    Ok(values)
}

pub(super) fn encode(out: &mut Vec<u8>, glyph: &Glyph, bounds: [i16; 4]) -> Result<()> {
    if glyph.contours.is_empty() {
        return Ok(());
    }
    let count = i16::try_from(glyph.contours.len())?;
    out.extend_from_slice(&count.to_be_bytes());
    for x in bounds {
        out.extend_from_slice(&x.to_be_bytes());
    }
    let mut limit = 0usize;
    for ring in &glyph.contours {
        ensure!(!ring.is_empty(), "Empty contour");
        limit += ring.len();
        out.extend_from_slice(&u16::try_from(limit - 1)?.to_be_bytes());
    }
    out.extend_from_slice(&0u16.to_be_bytes()); // instructions
    let mut x = Vec::new();
    let mut y = Vec::new();
    let mut prev = Point::default();
    let mut flags = 0;
    let mut repeats = 0u8;
    let axis = |data: &mut Vec<u8>, a: i16, b: i16| -> Result<u8> {
        let d = i32::from(a) - i32::from(b);
        Ok(if d == 0 {
            16
        } else if d.unsigned_abs() <= 255 {
            data.push(d.unsigned_abs() as u8);
            if d > 0 { 2 | 16 } else { 2 }
        } else {
            data.extend_from_slice(&i16::try_from(d)?.to_be_bytes());
            0
        })
    };
    let flush = |out: &mut Vec<u8>, f: u8, n: u8| {
        if n > 1 {
            out.push(f | 8);
            out.push(n - 1);
        } else if n == 1 {
            out.push(f);
        }
    };
    for &p in glyph.contours.iter().flatten() {
        let bits =
            u8::from(p.on_curve) | axis(&mut x, p.x, prev.x)? | (axis(&mut y, p.y, prev.y)? << 1);
        if flags != bits || repeats == 255 {
            flush(out, flags, repeats);
            flags = bits;
            repeats = 0;
        }
        repeats += 1;
        prev = p;
    }
    flush(out, flags, repeats);
    out.extend(x);
    out.extend(y);
    Ok(())
}
