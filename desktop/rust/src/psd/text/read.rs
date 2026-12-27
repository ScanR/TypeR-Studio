use super::tree::{self, Node};
use anyhow::{Result, ensure};
use serde::Serialize;
use serde_json::Value;

#[derive(Serialize, Default, PartialEq, Clone)]
struct Settings {
    #[serde(skip_serializing_if = "Option::is_none")]
    kerning: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    contextual: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    language: Option<Value>,
}
#[derive(Serialize)]
struct Span {
    length: usize,
    #[serde(flatten)]
    style: Settings,
}

fn add(runs: &mut Vec<Span>, style: Settings, length: usize) {
    if length == 0 {
        return;
    }
    if let Some(last) = runs.last_mut()
        && last.style == style
    {
        last.length += length;
    } else {
        runs.push(Span { length, style });
    }
}

// Key 11 applies to the *following* code unit. Optical kerning can
// therefore change one character after a language or contextual change.
// Emit at most two spans per input run, independent of the run's length.
fn spans(model: &Node<'_>, parents: &[Option<&Node<'_>>]) -> Result<Vec<Span>> {
    let mut runs = Vec::new();
    let mut end = 0;
    let mut previous = None;
    for run in model.items(&[6, 0]) {
        let n = run.index(&[1]).unwrap_or(0);
        if n == 0 {
            continue;
        }
        ensure!(n <= tree::MAX_BYTES - end, "Invalid text length");
        let parent = run
            .index(&[0, 0, 5])
            .and_then(|i| parents.get(i).copied().flatten());
        let local = run.at(&[0, 0, 6]);
        let field = |key| {
            local
                .and_then(|table| table.at(&[key]))
                .or_else(|| parent.and_then(|table| table.at(&[key])))
                .and_then(Node::scalar)
        };
        let style = Settings {
            kerning: field(11),
            contextual: field(20),
            language: field(38),
        };
        if end != 0 && previous != style.kerning {
            let mut first = style.clone();
            first.kerning = previous;
            add(&mut runs, first, 1);
            add(&mut runs, style.clone(), n - 1);
        } else {
            add(&mut runs, style.clone(), n);
        }
        end += n;
        previous = style.kerning;
    }
    Ok(runs)
}

pub(super) fn styles(data: &[u8]) -> Result<Value> {
    let root = tree::parse(data)?;
    let named: Vec<_> = root
        .items(&[0, 5, 0])
        .iter()
        .map(|n| n.at(&[0, 6]))
        .collect();
    let models = root.items(&[1, 1]);
    ensure!(models.len() <= 65_536, "Too many text models");
    let mut out = Vec::with_capacity(models.len());
    let mut budget = 131_072usize;
    for entry in models {
        let Some(model) = entry.at(&[0]) else {
            out.push(serde_json::json!({"text":"","runs":[],"direction":null}));
            continue;
        };
        let direction = match model.index(&[5, 0, 0, 0, 0, 5, 33]) {
            Some(0) => Some("ltr"),
            Some(1) => Some("rtl"),
            _ => None,
        };
        let runs = spans(model, &named)?;
        ensure!(runs.len() <= budget, "Too many style spans");
        budget -= runs.len();
        out.push(serde_json::json!({"text":model.string(&[0]),"runs":runs,"direction":direction}));
    }
    Ok(Value::Array(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parent_styles_and_pairs_are_shifted_independently() {
        let src=b" /0 << /5 << /0 [ << /0 << /6 << /11 2 /20 false /38 31 >> >> >> ] >> >> /1 << /1 [ << /0 << /0 (abcde) /5 << /0 [ << /0 << /0 << /5 << /33 1 >> >> >> >> ] >> /6 << /0 [ << /0 << /0 << /5 0 >> >> /1 2 >> << /0 << /0 << /5 0 /6 << /11 0 /20 true >> >> >> /1 3 >> ] >> >> >> ] >>";
        assert_eq!(
            styles(src).unwrap(),
            serde_json::json!([{"text":"abcde","direction":"rtl","runs":[
           {"length":2,"kerning":2,"contextual":false,"language":31},
           {"length":1,"kerning":2,"contextual":true,"language":31},
           {"length":2,"kerning":0,"contextual":true,"language":31}]}])
        );
    }
    #[test]
    fn large_length_is_never_an_allocation_size() {
        let root = tree::parse(b"/6 << /0 [ << /1 4000000000 >> ] >>").unwrap();
        assert!(spans(&root, &[]).is_err());
        let root = tree::parse(b"/6 << /0 [ << /1 9000000 >> ] >>").unwrap();
        assert_eq!(spans(&root, &[]).unwrap().len(), 1);
    }
}
