//! WordprocessingML script import. Adjacent runs with the same emphasis
//! form a single Markdown span and surrounding whitespace stays outside.
use anyhow::{Result, bail, ensure};
use roxmltree::{Document, Node, ParsingOptions};

const NS: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
fn on(node: Option<Node<'_, '_>>, name: &str) -> bool {
    node.and_then(|n| n.children().find(|e| e.has_tag_name((NS, name))))
        .is_some_and(|v| {
            !matches!(
                v.attribute((NS, "val")).unwrap_or(""),
                "0" | "false" | "off"
            )
        })
}
fn space(c: char) -> bool {
    c == '\u{feff}' || c.is_whitespace() && c != '\u{0085}'
}
fn emit(output: &mut String, run: &str, count: usize) {
    let words = run.trim_matches(space);
    if words.is_empty() || count == 0 {
        output.push_str(run);
        return;
    }
    let prefix = run.len() - run.trim_start_matches(space).len();
    let marks = &"***"[..count];
    output.push_str(&run[..prefix]);
    output.push_str(marks);
    output.push_str(words);
    output.push_str(marks);
    output.push_str(&run[prefix + words.len()..]);
}
pub(super) fn read(bytes: &[u8], markdown: bool) -> Result<String> {
    let xml = Document::parse_with_options(
        std::str::from_utf8(bytes)?,
        ParsingOptions {
            nodes_limit: 600000,
            ..Default::default()
        },
    )?;
    let mut out = String::new();
    let mut run = String::new();
    let mut part = String::new();
    for (index, p) in xml
        .descendants()
        .filter(|n| n.has_tag_name((NS, "p")))
        .enumerate()
    {
        if index > 0 {
            out.push('\n');
        }
        let mut stars = 0;
        for node in p.descendants().filter(|n| n.has_tag_name((NS, "r"))) {
            part.clear();
            let mut props = None;
            for child in node
                .children()
                .filter(|n| n.is_element() && n.tag_name().namespace() == Some(NS))
            {
                match child.tag_name().name() {
                    "rPr" if props.is_none() => props = Some(child),
                    "t" => {
                        for text in child.descendants().filter(Node::is_text) {
                            part.push_str(text.text().unwrap_or(""));
                        }
                    }
                    "tab" => part.push('\t'),
                    "br" | "cr" => part.push('\n'),
                    "noBreakHyphen" => part.push('-'),
                    _ => {}
                }
            }
            if part.is_empty() {
                continue;
            }
            let n = if markdown {
                usize::from(on(props, "b")) * 2 + usize::from(on(props, "i"))
            } else {
                0
            };
            if n != stars {
                emit(&mut out, &run, stars);
                run.clear();
                stars = n;
            }
            run.push_str(&part);
            if run.len() + out.len() > 32 * 1024 * 1024 {
                bail!("QuotaExceededError");
            }
        }
        emit(&mut out, &run, stars);
        run.clear();
    }
    ensure!(out.len() <= 32 * 1024 * 1024, "QuotaExceededError");
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn marks_whitespace_and_namespaces() {
        let xml = format!(
            r#"<d:document xmlns:d="{NS}"><d:p><d:r><d:rPr><d:b/></d:rPr><d:t> Bonjour </d:t></d:r>
            <d:r><d:rPr><d:b/><d:i d:val="off"/></d:rPr><d:t>à toi</d:t><d:tab/></d:r><d:r><d:rPr><d:i/></d:rPr>
            <d:t> 漫画 &amp; bulles</d:t><d:noBreakHyphen/><d:br/></d:r></d:p><d:p/></d:document>"#
        );
        assert_eq!(
            read(xml.as_bytes(), true).unwrap(),
            " **Bonjour à toi**\t *漫画 & bulles-*\n\n"
        );
        assert_eq!(
            read(xml.as_bytes(), false).unwrap(),
            " Bonjour à toi\t 漫画 & bulles-\n\n"
        );
        assert!(read(b"<!DOCTYPE x><x/>", true).is_err());
    }
}
