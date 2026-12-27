//! Large pages travel in bounded chunks. A temporary file owns the compressed
//! stream until the final atomic rewrite. An error drops it without modifying
//! the chapter. Never hold the upload registry lock while doing I/O.
use super::{Files, MAX_PAGE, Page, Payload, edit_name, grant};
use anyhow::{Context, Result, bail, ensure};
use flate2::{Compression, write::DeflateEncoder};
use libdeflater::Crc;
use serde_json::Value;
use std::{collections::HashMap, fs::File, io::Write, sync::Mutex, time::Instant};

enum Sink {
    Zip(DeflateEncoder<File>),
    Rar(File),
}
struct Upload {
    meta: Value,
    target: u64,
    written: u64,
    last: Instant,
    encoder: Sink,
    crc: Crc,
}

#[derive(Default)]
pub struct Uploads(Mutex<HashMap<String, Upload>>);
impl Uploads {
    pub fn clear(&self) {
        self.0.lock().unwrap().clear();
    }
    pub fn handle(&self, files: &Files, action: &str, args: &Value, data: &[u8]) -> Result<Value> {
        if action == "begin" {
            let target = args["size"].as_u64().context("DataError")?;
            ensure!(target <= MAX_PAGE, "QuotaExceededError");
            edit_name(args)?;
            let (key, stamp) = grant(args)?;
            files.inspect(&key, Some(stamp), |_, _| Ok(()))?;
            let id = crate::util::token();
            let temp = tempfile::tempfile()?;
            let stream = Upload {
                meta: args.clone(),
                target,
                written: 0,
                last: Instant::now(),
                encoder: if args["format"] == "rar" {
                    Sink::Rar(temp)
                } else {
                    Sink::Zip(DeflateEncoder::new(temp, Compression::fast()))
                },
                crc: Crc::new(),
            };
            let mut active = self.0.lock().unwrap();
            active.retain(|_, s| s.last.elapsed().as_secs() < 30 * 60);
            ensure!(active.len() < 8, "QuotaExceededError");
            active.insert(id.clone(), stream);
            return Ok(Value::String(id));
        }
        let id = args["id"].as_str().context("DataError")?;
        let active = self.0.lock().unwrap().remove(id);
        if action == "abort" {
            return Ok(Value::Null);
        }
        let mut upload = active.context("InvalidStateError")?;
        match action {
            "append" => {
                let at = args["at"].as_u64().context("DataError")?;
                ensure!(
                    at == upload.written
                        && !data.is_empty()
                        && data.len() <= 16 * 1024 * 1024
                        && at + data.len() as u64 <= upload.target,
                    "DataError"
                );
                match &mut upload.encoder {
                    Sink::Zip(encoder) => encoder.write_all(data)?,
                    Sink::Rar(file) => file.write_all(data)?,
                }
                upload.crc.update(data);
                upload.written += data.len() as u64;
                upload.last = Instant::now();
                self.0.lock().unwrap().insert(id.to_owned(), upload);
                Ok(Value::Null)
            }
            "finish" => {
                ensure!(upload.written == upload.target, "DataError");
                let (temp, deflated) = match upload.encoder {
                    Sink::Zip(encoder) => (encoder.finish()?, true),
                    Sink::Rar(file) => (file, false),
                };
                let (key, stamp) = grant(&upload.meta)?;
                let edit = Page {
                    name: edit_name(&upload.meta)?,
                    replaces: upload.meta["replaces"].as_str(),
                    body: Payload::File(&temp),
                    length: temp.metadata()?.len(),
                    deflated,
                    size: upload.target,
                    crc: upload.crc.sum(),
                    time: upload.meta["time"].as_u64().context("DataError")? as u32,
                };
                files.rewrite(&key, stamp, |input, len, output, cloned| {
                    if deflated {
                        super::Directory::parse(input, len, true)?
                            .rewrite(input, output, &edit, cloned)
                    } else {
                        super::rar::rewrite(input, len, output, &edit, cloned)
                    }
                })
            }
            _ => bail!("NotSupportedError"),
        }
    }
}
