//! Clipboard bridge for the editor on WebKit. Copying an image requires an
//! asynchronous canvas encoding step, which can outlive browser activation.
//! Menu and input gestures are checked in the private preload closure.
use crate::protocol::Output;
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
type Reply = crossbeam_channel::Sender<Result<Output>>;
pub enum Operation {
    Text,
    Picture,
    Write(String),
    Copy(Vec<u8>),
}
impl Operation {
    pub fn parse(name: &str, args: &Value, body: Vec<u8>) -> Result<Self> {
        match name {
            "text" => Ok(Self::Text),
            "image" => Ok(Self::Picture),
            "write" => {
                let text = args["text"].as_str().context("DataError")?;
                ensure!(
                    text.len() <= 16 * 1024 * 1024 && !text.contains('\0'),
                    "DataError"
                );
                Ok(Self::Write(text.into()))
            }
            "copy" => {
                ensure!(
                    body.len() >= 33
                        && body.len() <= 128 * 1024 * 1024
                        && body.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR"),
                    "DataError"
                );
                let w = u32::from_be_bytes(body[16..20].try_into()?);
                let h = u32::from_be_bytes(body[20..24].try_into()?);
                ensure!(
                    w > 0 && h > 0 && u64::from(w) * u64::from(h) <= 128 * 1024 * 1024,
                    "DataError"
                );
                Ok(Self::Copy(body))
            }
            _ => bail!("NotSupportedError"),
        }
    }
}
#[cfg(target_os = "macos")]
mod host {
    use super::*;
    use objc2::rc::Retained;
    use objc2_app_kit::{
        NSBitmapImageFileType, NSBitmapImageRep, NSPasteboard, NSPasteboardTypePNG,
        NSPasteboardTypeString, NSPasteboardTypeTIFF,
    };
    use objc2_foundation::{NSData, NSDictionary, NSString};
    pub struct Board {
        board: Retained<NSPasteboard>,
        private: bool,
    }
    impl Board {
        pub fn new(private: bool) -> Self {
            let board = if private {
                NSPasteboard::pasteboardWithUniqueName()
            } else {
                NSPasteboard::generalPasteboard()
            };
            Self { board, private }
        }
        pub fn request(&self, op: Operation, tx: Reply) {
            let _ = tx.send(self.apply(op));
        }
        fn apply(&self, op: Operation) -> Result<Output> {
            let board = &self.board;
            // AppKit provides these type identifiers for the whole process.
            // Call this on the event loop only. TIFF conversion uses the
            // original pixel dimensions, including Retina screenshots.
            let (text, png, tiff) = unsafe {
                (
                    NSPasteboardTypeString,
                    NSPasteboardTypePNG,
                    NSPasteboardTypeTIFF,
                )
            };
            match op {
                Operation::Text => {
                    return Ok(Output::Json(json!(
                        board
                            .stringForType(text)
                            .map(|s| s.to_string())
                            .unwrap_or_default()
                    )));
                }
                Operation::Picture => {
                    if let Some(data) = board.dataForType(png) {
                        ensure!(data.length() <= 128 * 1024 * 1024, "DataError");
                        return Ok(Output::Bytes(data.to_vec()));
                    }
                    if let Some(data) = board.dataForType(tiff) {
                        ensure!(data.length() <= 512 * 1024 * 1024, "DataError");
                        let image =
                            NSBitmapImageRep::imageRepWithData(&data).context("DataError")?;
                        // An empty dictionary selects AppKit's default PNG options.
                        let data = unsafe {
                            image.representationUsingType_properties(
                                NSBitmapImageFileType::PNG,
                                &NSDictionary::new(),
                            )
                        }
                        .context("DataError")?;
                        return Ok(Output::Bytes(data.to_vec()));
                    }
                }
                Operation::Write(value) => {
                    let value = NSString::from_str(&value);
                    board.clearContents();
                    ensure!(board.setString_forType(&value, text), "NotAllowedError");
                }
                Operation::Copy(bytes) => {
                    let data = NSData::with_bytes(&bytes);
                    board.clearContents();
                    ensure!(board.setData_forType(Some(&data), png), "NotAllowedError");
                }
            }
            Ok(Output::Json(Value::Null))
        }
    }
    impl Drop for Board {
        fn drop(&mut self) {
            if self.private {
                self.board.clearContents();
            }
        }
    }
}
#[cfg(target_os = "linux")]
mod host {
    use super::*;
    use gtk::{Clipboard, gdk, gdk_pixbuf::Pixbuf};
    pub struct Board {
        board: Clipboard,
        private: bool,
    }
    impl Board {
        pub fn new(private: bool) -> Self {
            let atom = if private {
                gdk::Atom::intern(&format!("TYPER_TEST_{}", std::process::id()))
            } else {
                gdk::SELECTION_CLIPBOARD
            };
            Self {
                board: Clipboard::get(&atom),
                private,
            }
        }
        pub fn request(&self, op: Operation, tx: Reply) {
            let board = &self.board;
            match op {
                Operation::Text => board.request_text(move |_, text| {
                    let _ = tx.send(Ok(Output::Json(json!(text.unwrap_or("")))));
                }),
                Operation::Picture => board.request_image(move |_, image| {
                    let reply = match image {
                        Some(image) => image
                            .save_to_bufferv("png", &[])
                            .map(Output::Bytes)
                            .map_err(Into::into),
                        None => Ok(Output::Json(Value::Null)),
                    };
                    let _ = tx.send(reply);
                }),
                Operation::Write(text) => {
                    board.set_text(&text);
                    if !self.private {
                        board.store();
                    }
                    let _ = tx.send(Ok(Output::Json(Value::Null)));
                }
                Operation::Copy(bytes) => {
                    let reply = Pixbuf::from_read(std::io::Cursor::new(bytes))
                        .map(|image| {
                            board.set_image(&image);
                            if !self.private {
                                board.store();
                            }
                            Output::Json(Value::Null)
                        })
                        .map_err(Into::into);
                    let _ = tx.send(reply);
                }
            }
        }
    }
}
pub use host::Board;
