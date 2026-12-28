use anyhow::{Context, Result, bail, ensure};
use serde_json::Value;
use typer_engine::{Filter, Image, Transform};

pub fn filter(meta: &Value, mut body: Vec<u8>) -> Result<Vec<u8>> {
    let w = meta["width"].as_u64().context("width")? as usize;
    let h = meta["height"].as_u64().context("height")? as usize;
    let len = w
        .checked_mul(h)
        .and_then(|n| n.checked_mul(4))
        .context("Invalid dimensions")?;
    let (pixels, rest) = body.split_at_checked(len).context("Incomplete image")?;
    let (mask, tail) = if meta["mask"] == true {
        let (rgba, rest) = rest.split_at_checked(len).context("Incomplete mask")?;
        (Some(rgba), rest)
    } else {
        (None, rest)
    };
    let v = &meta["v"];
    let number = |key: &str| {
        v[key]
            .as_f64()
            .or_else(|| v[key].as_str()?.parse().ok())
            .filter(|v| v.is_finite())
            .context("Invalid filter parameter")
    };
    let map;
    let mode = meta["mode"].as_str().context("Missing filter")?;
    ensure!(
        tail.is_empty() || mode == "deform" && v["cols"].is_number(),
        "Unexpected payload"
    );
    let filter = match mode {
        "median" | "dust" => Filter::Median {
            radius: number("radius")? as usize,
            threshold: if mode == "dust" {
                number("threshold")? as u8
            } else {
                0
            },
        },
        "sharp" => Filter::Unsharp {
            radius: number("radius")?,
            threshold: number("threshold")?,
            strength: number("strength")?,
        },
        "noise" => Filter::Noise {
            strength: number("strength")?,
            mono: v["gray"] == true,
            seed: getrandom::u64()?,
        },
        "channel" => Filter::Channel {
            component: if v["channel"] == "rgb" {
                None
            } else {
                Some(number("channel")? as usize)
            },
            inverse: v["inverse"] == true,
        },
        "subject" => Filter::Subject {
            tolerance: number("tolerance")?,
        },
        "deform" if v["cols"].is_number() => {
            let (cols, rows) = (number("cols")? as usize, number("rows")? as usize);
            ensure!(
                (1..=512).contains(&cols)
                    && (1..=512).contains(&rows)
                    && tail.len() == 8 * (cols + 1) * (rows + 1),
                "Invalid displacement map"
            );
            map = tail
                .as_chunks::<4>()
                .0
                .iter()
                .copied()
                .map(f32::from_le_bytes)
                .collect::<Vec<_>>();
            let (dx, dy) = map.split_at(map.len() / 2);
            Filter::Deform(Transform::Displacement { cols, rows, dx, dy })
        }
        "deform" => Filter::Deform(Transform::Perspective(serde_json::from_value(
            v["matrix"].clone(),
        )?)),
        _ => bail!("Unknown filter"),
    };
    if let Some(mask) = mask {
        Image::new(w, h, pixels, Some(mask))
            .and_then(|image| image.apply(filter))
            .map_err(anyhow::Error::msg)
    } else {
        body.truncate(len);
        filter.apply_owned(w, h, body).map_err(anyhow::Error::msg)
    }
}
use crate::protocol::Output;
use serde_json::json;
use std::sync::Mutex;
use typer_engine::selection::Page;

#[derive(Default)]
pub struct QuickSelection(Mutex<Option<(String, Page)>>);
impl QuickSelection {
    pub fn clear(&self) {
        self.0.lock().unwrap().take();
    }
    pub fn call(&self, method: &str, args: &Value, bytes: Vec<u8>) -> Result<Output> {
        let mut cache = self.0.lock().unwrap();
        let key = args["key"].as_str().context("Missing page key")?;
        match method {
            "clear" => {
                if cache.as_ref().is_some_and(|(stored, _)| stored == key) {
                    *cache = None;
                }
                Ok(Output::Json(json!(true)))
            }
            "page" => {
                let w = args["width"].as_u64().context("width")?;
                let h = args["height"].as_u64().context("height")?;
                *cache = None;
                let page = Page::prepare(w as usize, h as usize, bytes)
                    .context("Invalid selection source")?;
                *cache = Some((key.to_owned(), page));
                Ok(Output::Json(json!(true)))
            }
            "select" => {
                let Some((stored, page)) = cache.as_ref().filter(|(k, _)| k == key) else {
                    return Ok(Output::Json(json!({"stale":true})));
                };
                debug_assert_eq!(stored, key);
                let size = args["size"].as_f64().context("size")?;
                ensure!(
                    bytes.len().is_multiple_of(8) && bytes.len() <= 8_000_000,
                    "Invalid stroke"
                );
                let points: Vec<[f32; 2]> = bytes
                    .as_chunks::<8>()
                    .0
                    .iter()
                    .map(|p| {
                        [
                            f32::from_le_bytes(p[..4].try_into().unwrap()),
                            f32::from_le_bytes(p[4..].try_into().unwrap()),
                        ]
                    })
                    .collect();
                let Some(result) = page.select(
                    &points,
                    size,
                    args["final"] == true,
                    args["enhance"] == true,
                ) else {
                    return Ok(Output::Json(Value::Null));
                };
                let mut out = Vec::with_capacity(result.mask.len() + 20);
                for n in [
                    result.left,
                    result.top,
                    result.width,
                    result.height,
                    result.rough as usize,
                ] {
                    out.extend_from_slice(&(n as u32).to_le_bytes());
                }
                out.extend_from_slice(&result.mask);
                Ok(Output::Bytes(out))
            }
            _ => bail!("Unknown selection request"),
        }
    }
}
pub fn patch(meta: &Value, body: &[u8], progress: &mut dyn FnMut(f64)) -> Result<Option<Vec<u8>>> {
    let w = meta["width"].as_u64().context("width")? as usize;
    let h = meta["height"].as_u64().context("height")? as usize;
    let n = w.checked_mul(h).context("dimensions")?;
    ensure!(n.checked_mul(9) == Some(body.len()), "Patch dimensions");
    let (target, rest) = body.split_at(n * 4);
    let (source, mask) = rest.split_at(n * 4);
    let patch = typer_engine::patch::Patch {
        width: w,
        height: h,
        target,
        source,
        mask,
        transparent: meta["mode"] == "transparent",
        diffusion: meta["diffusion"].as_u64().unwrap_or(5) as usize,
    };
    Ok(patch.blend(progress))
}
pub type Kernel = fn(&Value, &[u8], &mut dyn FnMut(f64)) -> Result<Option<Vec<u8>>>;
pub fn inpaint(
    meta: &Value,
    body: &[u8],
    progress: &mut dyn FnMut(f64),
) -> Result<Option<Vec<u8>>> {
    use typer_engine::inpaint::{Settings, fill};
    let w = meta["width"].as_u64().context("width")? as usize;
    let h = meta["height"].as_u64().context("height")? as usize;
    let n = w.checked_mul(h).context("dimensions")?;
    let heal = meta["heal"] == true;
    ensure!(
        n.checked_mul(if heal { 5 } else { 6 }) == Some(body.len()),
        "Fill dimensions"
    );
    let (rgba, rest) = body.split_at(n * 4);
    let (mask, source) = rest.split_at(n);
    let chosen;
    let source = if heal {
        let Some(nearby) = typer_engine::inpaint::healing_source(w, h, rgba, mask) else {
            return Ok(None);
        };
        chosen = nearby;
        chosen.as_slice()
    } else {
        source
    };
    let settings = Settings {
        mirror: meta["mirror"] == true,
        adapt: meta["adapt"] != false,
        tone: meta["tone"] != false,
    };
    Ok(fill(w, h, rgba, mask, source, settings, progress))
}
#[derive(Default)]
pub struct Aligner(Mutex<std::collections::HashSet<String>>);
impl Aligner {
    pub fn clear(&self) {
        self.0.lock().unwrap().clear();
    }
    pub fn call(
        &self,
        method: &str,
        args: &Value,
        body: &[u8],
        send: impl Fn(u8),
    ) -> Result<Output> {
        use typer_engine::align::{Layer, Movement, analyse, warp};
        if method == "warp" {
            let width = args["width"].as_u64().context("width")? as usize;
            let height = args["height"].as_u64().context("height")? as usize;
            let matrix = serde_json::from_value(args["matrix"].clone())?;
            let fill = serde_json::from_value(args["fill"].clone())?;
            let x = args["x"].as_f64().context("x")?;
            let y = args["y"].as_f64().context("y")?;
            let Some(mut out) = warp(body, width, height, x, y, matrix, fill) else {
                return Ok(Output::Json(Value::Null));
            };
            for n in [out.left, out.top, out.width as i32, out.height as i32] {
                out.data.extend_from_slice(&n.to_le_bytes());
            }
            return Ok(Output::Bytes(out.data));
        }
        let job = args["job"]
            .as_str()
            .filter(|s| s.len() <= 64)
            .context("job")?;
        if method == "cancel" {
            return Ok(Output::Json(json!(self.0.lock().unwrap().remove(job))));
        }
        ensure!(method == "analyse", "Bad command");
        let meta = args["layers"].as_array().context("layers")?;
        ensure!((2..=64).contains(&meta.len()), "Bad layer count");
        let mut rest = body;
        let mut layers = Vec::new();
        for l in meta {
            let width = l["width"].as_u64().context("width")? as usize;
            let height = l["height"].as_u64().context("height")? as usize;
            let len = width
                .checked_mul(height)
                .and_then(|n| n.checked_mul(4))
                .context("dimensions")?;
            let (data, tail) = rest.split_at_checked(len).context("Missing data")?;
            rest = tail;
            layers.push(Layer {
                width,
                height,
                data,
                fixed: l["fixed"] == true,
                x: l["x"].as_f64().context("x")?,
                y: l["y"].as_f64().context("y")?,
            });
        }
        ensure!(rest.is_empty(), "Unexpected data");
        ensure!(self.0.lock().unwrap().insert(job.into()), "Duplicate job");
        // The protocol response and UI events use separate queues. Include
        // progress in the reply so a fast result can finish the event stream.
        let mut steps = Vec::new();
        let result = analyse(
            &layers,
            args["projection"].as_str().unwrap_or("auto"),
            |percent| {
                if !self.0.lock().unwrap().contains(job) {
                    return false;
                }
                steps.push(percent);
                send(percent);
                true
            },
        );
        ensure!(self.0.lock().unwrap().remove(job), "AbortError");
        let Some(result) = result else {
            return Ok(Output::Json(Value::Null));
        };
        let id = |i: usize| &meta[i]["id"];
        let mut moves = Vec::new();
        let mut failed = Vec::new();
        for (i, m) in result.moves.iter().enumerate() {
            match m {
                Movement::Failed => failed.push(id(i)),
                Movement::Shift(offset) => moves.push(json!({"id":id(i),"shift":offset})),
                Movement::Matrix(m) => moves.push(json!({"id":id(i),"matrix":m})),
                Movement::Unchanged => {}
            }
        }
        Ok(Output::Json(
            json!({"steps":steps,"moves":moves,"failed":failed,"reference":id(result.reference),
            "resized":result.resized.into_iter().map(id).collect::<Vec<_>>()}),
        ))
    }
}
