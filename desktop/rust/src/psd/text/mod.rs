//! Document text models are addressed by index. Retain the indices of
//! untouched layers, including hidden layers in groups and entries with
//! an unknown style. A shared path must never be edited in place.
mod format;
mod layer;
mod model;
mod read;
pub mod scan;
mod tree;

use anyhow::{Context, Result, ensure};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io::Write;
use tree::{MAX_BYTES, Node};

pub(super) fn decoded(v: &Value) -> Result<Vec<u8>> {
    let s = v.as_str().context("Missing text resource")?;
    ensure!(s.len() <= MAX_BYTES * 4 / 3 + 4, "Oversized text resource");
    STANDARD.decode(s).context("Invalid text resource")
}
pub fn read(args: &Value) -> Result<Value> {
    read::styles(&decoded(&args["block"])?)
}

fn fonts(root: &Node<'_>) -> HashMap<String, usize> {
    let mut names = HashMap::new();
    for (i, font) in root.items(&[0, 1, 0]).iter().enumerate() {
        if font.at(&[0, 0, 3]).is_none() {
            names.entry(font.string(&[0, 0, 0])).or_insert(i);
        }
    }
    names
}
fn add_face(bytes: &mut Vec<u8>, name: &str) {
    bytes.extend(b"<< /0 << /99 /CoolTypeFont /0 << /0 ");
    tree::quote(bytes, name);
    bytes.extend(b" /2 0 >> >> >>");
}
#[derive(Deserialize)]
struct Untouched(Option<usize>, String);

pub fn write(args: &Value) -> Result<Value> {
    let data = decoded(&args["block"])?;
    let had = args["existing"] == true;
    let edits = args["edits"].as_array().context("Missing text edits")?;
    let untouched = args["kept"].as_array().context("Missing retained layers")?;
    ensure!(
        edits.len() + untouched.len() <= 65_536,
        "Too many text layers"
    );
    let mut root = tree::parse(&data)?;
    let version = root.index(&[98, 0]).unwrap_or(0);
    let mut names = fonts(&root);
    let mut length = root.items(&[0, 1, 0]).len();
    let mut new_fonts = Vec::new();
    let mut font_at = |name: &str| {
        if let Some(&id) = names.get(name) {
            return id;
        }
        let id = length;
        length += 1;
        names.insert(name.to_owned(), id);
        let mut bytes = Vec::with_capacity(name.len() * 2 + 55);
        add_face(&mut bytes, name);
        new_fonts.push(Node::Encoded(bytes));
        id
    };
    let models = root.items(&[1, 1]);
    let mut kept = HashSet::with_capacity(untouched.len());
    let mut valid = Vec::with_capacity(untouched.len());
    let mut checked: HashMap<usize, String> = HashMap::new();
    for item in untouched {
        let Untouched(index, text) = Untouched::deserialize(item)?;
        let own = had
            && index.is_some_and(|id| {
                let Some(entry) = models.get(id) else {
                    return false;
                };
                let original = checked.entry(id).or_insert_with(|| entry.string(&[0, 0]));
                let text = text.replace("\r\n", "\r").replace('\n', "\r");
                if original == &text || original.strip_suffix('\r') == Some(&text) {
                    kept.insert(id);
                    true
                } else {
                    false
                }
            });
        valid.push(own);
    }
    let mut counts = HashMap::<usize, usize>::new();
    let mut own = Vec::with_capacity(models.len());
    for model in models {
        let refs = model.items(&[1, 0]);
        for item in refs {
            if let Some(id) = item.index(&[0]) {
                *counts.entry(id).or_default() += 1;
            }
        }
        own.push(if refs.len() == 1 {
            refs[0].index(&[0])
        } else {
            None
        });
    }
    let mut frames = std::mem::take(root.list_mut(&[0, 8, 0])?);
    let models = root.list_mut(&[1, 1])?;
    let mut indices = Vec::with_capacity(edits.len());
    let mut budget = MAX_BYTES;
    let mut encoded = false;
    for item in edits {
        let edit = model::Edit::deserialize(&item["attributes"])?;
        let Some(mut updated) = model::model(&edit, &item["text"], version >= 14, &mut font_at)?
        else {
            indices.push(-1);
            continue;
        };
        let index = edit
            .prior
            .filter(|&id| had && id < models.len() && !kept.contains(&id))
            .unwrap_or(models.len());
        let slot = own
            .get(index)
            .copied()
            .flatten()
            .filter(|&id| id < frames.len() && counts.get(&id) == Some(&1))
            .unwrap_or(frames.len());
        kept.insert(index);
        let amount = updated.frame.len() + updated.model.len();
        ensure!(amount <= budget, "Too many text resources");
        budget -= amount;
        let mut bytes = Vec::with_capacity(updated.model.len() + 48);
        bytes.extend(b"<< /0 ");
        bytes.append(&mut updated.model);
        write!(bytes, " /1 << /0 [ << /0 {slot} >> ] >> >>")?;
        replace(models, index, bytes);
        replace(&mut frames, slot, updated.frame);
        indices.push(index as i64);
        encoded = true;
    }
    let block = if encoded {
        *root.list_mut(&[0, 8, 0])? = frames;
        root.list_mut(&[0, 1, 0])?.append(&mut new_fonts);
        Value::String(STANDARD.encode(root.bytes(data.len())?))
    } else if had {
        args["block"].clone()
    } else {
        Value::Null
    };
    Ok(json!({"block":block,"valid":valid,"indices":indices}))
}
fn replace(nodes: &mut Vec<Node<'_>>, index: usize, data: Vec<u8>) {
    let node = Node::Encoded(data);
    if index == nodes.len() {
        nodes.push(node);
    } else {
        nodes[index] = node;
    }
}
