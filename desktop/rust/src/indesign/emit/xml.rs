//! Attribute edits and non-overlapping replacements by source byte range.
//! All offsets come from the parsed XML. CDATA, metadata and unknown
//! elements outside the edits keep their original bytes and encoding.
use super::{Context, Result, ensure, format::attr};
use roxmltree::Node;
use std::ops::Range;

#[derive(Default)]
pub(super) struct Changes(Vec<(Range<usize>, String)>);
impl Changes {
    pub fn replace(&mut self, span: Range<usize>, value: impl Into<String>) {
        self.0.push((span, value.into()));
    }
    pub fn insert(&mut self, at: usize, value: impl Into<String>) {
        self.replace(at..at, value);
    }
    pub fn remove(&mut self, n: Node<'_, '_>) {
        self.replace(n.range(), "");
    }
    pub fn inside(&mut self, n: Node<'_, '_>, value: impl Into<String>) -> Result<()> {
        let text = n.document().input_text();
        let range = n.range();
        let start = range.start;
        let xml = &text[range];
        ensure!(!xml.ends_with("/>"), "Self-closing parent");
        self.insert(
            start + xml.rfind("</").context("Missing XML end tag")?,
            value,
        );
        Ok(())
    }
    pub fn attribute(&mut self, n: Node<'_, '_>, key: &str, value: &str) -> Result<()> {
        if let Some(old) = n.attribute_node(key) {
            if old.value() != value {
                self.replace(old.range(), format!(r#"{key}="{}""#, attr(value)));
            }
        } else {
            let raw = n.document().input_text();
            let at = n
                .attributes()
                .next_back()
                .map_or_else(
                    || {
                        let start = n.range().start;
                        let len = raw
                            .get(start..)?
                            .find(|c: char| c.is_ascii_whitespace() || matches!(c, '/' | '>'))?;
                        Some(start + len)
                    },
                    |old| Some(old.range().end),
                )
                .context("Incomplete element")?;
            self.insert(at, format!(r#" {key}="{}""#, attr(value)));
        }
        Ok(())
    }
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
    pub fn apply(mut self, source: &str) -> Result<String> {
        self.0.sort_by_key(|(span, _)| (span.start, span.end));
        let mut old = 0;
        let mut out = String::with_capacity(source.len());
        for (span, body) in self.0 {
            out.push_str(
                source
                    .get(old..span.start)
                    .context("Overlapping XML changes")?,
            );
            out.push_str(&body);
            old = span.end;
        }
        out.push_str(source.get(old..).context("Invalid XML range")?);
        Ok(out)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_targeted_bytes_change() {
        let src = r#"<r><a n='>'/>  <!-- > --><b v='a' data='&amp;'><c/></b></r>"#;
        let doc = roxmltree::Document::parse(src).unwrap();
        let root = doc.root_element();
        let mut plan = Changes::default();
        plan.attribute(root, "k", "A\"&B").unwrap();
        plan.attribute(root.first_element_child().unwrap(), "extra", "true")
            .unwrap();
        let b = root.last_element_child().unwrap();
        plan.attribute(b, "v", "b").unwrap();
        plan.inside(b, "<d/>").unwrap();
        let result = plan.apply(src).unwrap();
        assert_eq!(
            result,
            r#"<r k="A&quot;&amp;B"><a n='>' extra="true"/>  <!-- > --><b v="b" data='&amp;'><c/><d/></b></r>"#
        );
    }
    #[test]
    fn refuse_overlapping_instructions() {
        let mut edits = Changes::default();
        edits.replace(2..7, "Y");
        edits.insert(5, "X");
        assert!(edits.apply("abcdefgh").is_err());
    }
}
