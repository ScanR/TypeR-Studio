//! UpscaleR model library, verified downloads and exclusive PNG output.
use crate::{
    Message,
    accelerator::Accelerator,
    models::*,
    protocol::{Output, Studio},
    util::*,
};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

#[derive(Deserialize)]
struct Catalog {
    files: BTreeMap<String, Resource>,
    packs: Vec<Resource>,
}
#[derive(Serialize, Deserialize)]
struct Item {
    id: String,
    file: PathBuf,
    name: String,
    size: u64,
}
#[derive(Serialize)]
struct Disk {
    dir: PathBuf,
    size: u64,
    used: u64,
    peak: u64,
    free: u64,
    download: u64,
    ready: bool,
}
struct OutputFolder {
    id: String,
    path: PathBuf,
}
pub struct Upscale {
    profile: PathBuf,
    catalog: Catalog,
    writing: Mutex<Option<Cancel>>,
    output: Mutex<Option<OutputFolder>>,
    hardware: Accelerator,
}
impl Upscale {
    pub fn new(profile: &Path) -> Self {
        Self {
            profile: profile.into(),
            catalog: serde_json::from_str(include_str!("../../src/upscale.json")).unwrap(),
            output: Mutex::default(),
            writing: Mutex::default(),
            hardware: Accelerator::new(profile),
        }
    }
    fn dir(&self) -> PathBuf {
        read_json::<PathBuf>(&self.profile.join("upscale-folder.json"))
            .filter(|p| p.is_absolute())
            .unwrap_or_else(|| self.profile.clone())
            .join("TypeR-MangaJaNai")
    }
    fn library_path(&self) -> PathBuf {
        self.profile.join("upscale-library.json")
    }
    fn library(&self) -> Result<Vec<Item>> {
        let file = self.library_path();
        if file.exists() {
            read_json(&file).context("Corrupt model library")
        } else {
            Ok(Vec::new())
        }
    }
    fn add(&self, paths: Vec<PathBuf>, cancel: &Cancel) -> Result<Value> {
        let mut items = self.library()?;
        let mut first = Value::Null;
        for path in paths {
            let file = path.canonicalize()?;
            ensure!(
                matches!(ext(&file).as_str(), "onnx" | "safetensors" | "pth"),
                "Model"
            );
            let info = file.metadata()?;
            let size = info.len();
            ensure!(
                info.is_file() && (1..1 << 31).contains(&size),
                "Model · 2 GB"
            );
            let name = file
                .file_name()
                .context("Model")?
                .to_string_lossy()
                .to_string();
            let id = hash_file(&file, cancel)?;
            if first.is_null() {
                first = json!(id);
            }
            let next = Item {
                id,
                file,
                name,
                size,
            };
            if let Some(old) = items.iter_mut().find(|i| i.id == next.id) {
                *old = next;
            } else {
                items.push(next);
            }
        }
        cancel.check()?;
        write_json(&self.library_path(), &items)?;
        Ok(first)
    }
    fn read_custom(&self, key: &str, torch: bool) -> Result<(Vec<u8>, bool)> {
        let item = self
            .library()?
            .into_iter()
            .find(|i| i.id == key)
            .context("Model")?;
        let kind = ext(&item.file);
        ensure!(
            if torch {
                matches!(kind.as_str(), "pth" | "safetensors")
            } else {
                kind == "onnx"
            },
            "Model"
        );
        let meta = item.file.symlink_metadata()?;
        ensure!(
            meta.is_file() && meta.len() == item.size && item.size < 1 << 31,
            "Model"
        );
        let data = fs::read(item.file)?;
        ensure!(
            format!("{:x}", Sha256::digest(&data)) == item.id,
            "SHA-256 · {}",
            item.name
        );
        Ok((data, kind == "safetensors"))
    }
    fn names(&self) -> BTreeSet<&str> {
        self.catalog
            .files
            .values()
            .chain(&self.catalog.packs)
            .map(|p| p.name.as_str())
            .collect()
    }
    fn pending<'a>(&'a self, dir: &Path, only_runtime: bool) -> Vec<&'a Resource> {
        self.catalog
            .packs
            .iter()
            .filter(|pack| {
                if pack.models.is_empty() {
                    !pack.checked(&dir.join(&pack.name))
                } else {
                    !only_runtime
                        && pack.models.iter().any(|key| {
                            let f = &self.catalog.files[key];
                            !f.checked(&dir.join(&f.name))
                        })
                }
            })
            .collect()
    }
    fn disk(&self, dir: &Path, only_runtime: bool) -> Result<Disk> {
        let size = self
            .catalog
            .files
            .values()
            .filter(|f| !only_runtime || !f.name.ends_with(".onnx"))
            .map(|f| f.size)
            .sum();
        let pending = self.pending(dir, only_runtime);
        let download = pending.iter().map(|p| p.size).sum();
        let ready = pending.is_empty();
        let peak = if ready {
            0
        } else {
            size + pending
                .iter()
                .filter(|p| !p.models.is_empty())
                .map(|p| p.size)
                .max()
                .unwrap_or(0)
        };
        let used = self
            .names()
            .into_iter()
            .filter(|name| !only_runtime || name.starts_with("ort"))
            .flat_map(|name| ["", ".part", ".ok"].map(|s| dir.join(format!("{name}{s}"))))
            .filter_map(|p| p.symlink_metadata().ok().map(|s| s.len()))
            .sum();
        let free = fs4::available_space(if dir.exists() {
            dir
        } else {
            dir.parent().context("Folder")?
        })?;
        Ok(Disk {
            dir: dir.into(),
            size,
            used,
            peak,
            free,
            download,
            ready,
        })
    }
    fn describe(&self) -> Result<Value> {
        let dir = self.dir();
        let mut state = json!(self.disk(&dir, false)?);
        state["runtime"] = json!(self.disk(&dir, true)?);
        state["models"] = Value::Array(
            self.library()?
                .iter()
                .map(|i| json!({"id":i.id,"name":i.name,"size":i.size}))
                .collect(),
        );
        self.hardware.describe(&dir, &mut state)?;
        Ok(state)
    }
    fn install(
        &self,
        dir: &Path,
        only_runtime: bool,
        cancel: &Cancel,
        report: impl Fn(Value),
    ) -> Result<()> {
        let info = self.disk(dir, only_runtime)?;
        ensure!(info.peak <= info.free + info.used, "ENOSPC");
        directory(dir)?;
        for name in self.names() {
            for ext in ["", ".part", ".ok"] {
                plain_file(&suffix(&dir.join(name), ext))?;
            }
        }
        let mut done = 0;
        let mut last = 0;
        for pack in self.pending(dir, only_runtime) {
            let path = dir.join(&pack.name);
            pack.download(&path, cancel, |bytes| {
                if now().saturating_sub(last) >= 100 || bytes == pack.size {
                    last = now();
                    report(json!({"loaded":done+bytes,"total":info.download}));
                }
            })?;
            done += pack.size;
            if pack.models.is_empty() {
                continue;
            }
            report(json!({"loaded":done,"total":info.download,"extracting":true}));
            if hash_file(&path, cancel)? != pack.sha256 {
                forget(&suffix(&path, ".ok"))?;
                bail!("SHA-256 · {}", pack.name);
            }
            let models: Vec<_> = pack.models.iter().map(|k| &self.catalog.files[k]).collect();
            extract(&path, dir, &models, cancel)?;
            remove_files(&path)?;
        }
        Ok(())
    }
    pub fn stop(&self) {
        self.hardware.stop();
    }
    pub fn cancel(&self) {
        if let Some(job) = self.writing.lock().unwrap().as_ref() {
            job.signal();
        }
        self.stop();
    }
    pub fn close_output(&self, id: &str) {
        let mut output = self.output.lock().unwrap();
        if output.as_ref().is_some_and(|o| o.id == id) {
            *output = None;
        }
    }
    pub fn reset(&self) {
        self.cancel();
        *self.output.lock().unwrap() = None;
    }
    pub fn call(
        &self,
        studio: &Studio,
        action: &str,
        args: &Value,
        body: Vec<u8>,
    ) -> Result<Output> {
        if action == "status" {
            self.hardware.refresh();
            return Ok(Output::Json(self.describe()?));
        }
        let cancel = Cancel::default();
        {
            let mut active = self.writing.lock().unwrap();
            ensure!(active.is_none(), "EBUSY");
            *active = Some(cancel.clone());
        }
        let result = self.execute(studio, action, args, body, &cancel);
        *self.writing.lock().unwrap() = None;
        result
    }
    fn execute(
        &self,
        studio: &Studio,
        action: &str,
        args: &Value,
        body: Vec<u8>,
        cancel: &Cancel,
    ) -> Result<Output> {
        let dir = self.dir();
        let key = args["key"].as_str().unwrap_or_default();
        let report = |data| {
            let _ = studio
                .proxy
                .send_event(Message::Emit("upscale-progress", data));
        };
        let choose = |options: &Value| match studio.pick(options) {
            Err(e) if e.to_string() == "AbortError" => Ok(vec![]),
            other => other,
        };
        let resource = || self.catalog.files.get(key).context("Unknown model");
        match action {
            "read" => {
                let f = resource()?;
                return Ok(Output::Bytes(f.verified(&dir.join(&f.name))?));
            }
            "model-read" => return Ok(Output::Bytes(self.read_custom(key, false)?.0)),
            "output" => {
                let Some(path) = choose(&json!({"mode":"directory"}))?.pop() else {
                    return Ok(Output::Json(Value::Null));
                };
                let path = path.canonicalize()?;
                ensure!(path.is_dir(), "Not a folder");
                cancel.check()?;
                let id = token();
                let result = json!({"name":path.file_name().unwrap_or(path.as_os_str()).to_string_lossy(),"id":id});
                *self.output.lock().unwrap() = Some(OutputFolder { id, path });
                return Ok(Output::Json(result));
            }
            "save-png" | "save-canvas" => {
                let dir = self
                    .output
                    .lock()
                    .unwrap()
                    .as_ref()
                    .filter(|o| o.id == args["id"])
                    .context("No output folder")?
                    .path
                    .clone();
                let name = args["name"].as_str().context("Invalid PNG output")?;
                let png = if action == "save-canvas" {
                    let w = args["width"].as_u64().context("width")?;
                    let h = args["height"].as_u64().context("height")?;
                    cancel.check()?;
                    let channels = args["channels"].as_u64().unwrap_or(4);
                    crate::export::from_planes(body, w as usize, h as usize, channels as usize)
                        .context("Invalid PNG output")?
                } else {
                    body
                };
                return Ok(Output::Json(json!(save_png(&dir, name, &png, cancel)?)));
            }
            "cuda-tile" => return Ok(Output::Bytes(self.hardware.tile(args, &body)?)),
            "cuda-load" | "trt-load" => {
                let file = resource()?;
                ensure!(file.name.ends_with(".onnx"), "Model");
                let bytes = file.verified(&dir.join(&file.name))?;
                cancel.check()?;
                self.hardware
                    .load_cuda(&dir, bytes, action == "trt-load", studio.proxy.clone())?;
                return Ok(Output::Json(json!(true)));
            }
            _ => self.stop(),
        }
        let mut selected = None;
        match action {
            "model-add" => {
                let paths = choose(
                    &json!({"mode":"open","multiple":true,"excludeAcceptAllOption":true,"types":[{"description":"ONNX, PyTorch, SafeTensors","accept":{"application/octet-stream":[".onnx",".pth",".safetensors"]}}]}),
                )?;
                selected = Some(if paths.is_empty() {
                    Value::Null
                } else {
                    self.add(paths, cancel)?
                });
            }
            "model-remove" => {
                let mut library = self.library()?;
                library.retain(|i| i.id != key);
                write_json(&self.library_path(), &library)?;
            }
            "choose" => {
                if let Some(path) = choose(&json!({"mode":"directory"}))?.pop() {
                    ensure!(path.is_dir(), "Not a directory");
                    write_json(
                        &self.profile.join("upscale-folder.json"),
                        &path.canonicalize()?,
                    )?;
                }
            }
            "install" | "runtime" => self.install(&dir, action == "runtime", cancel, report)?,
            "remove" => {
                if dir.exists() {
                    ensure!(dir.symlink_metadata()?.is_dir(), "ELOOP");
                    for name in self.names() {
                        remove_files(&dir.join(name))?;
                    }
                }
            }
            "torch-load" | "torch-gpu-load" => {
                let (data, safe) = self.read_custom(key, true)?;
                cancel.check()?;
                return Ok(Output::Json(self.hardware.load_torch(
                    &dir,
                    data,
                    safe,
                    action == "torch-gpu-load",
                    studio.proxy.clone(),
                )?));
            }
            "torch-install" | "torch-remove" | "cuda-install" | "cuda-remove" | "trt-install"
            | "trt-remove" => {
                self.hardware
                    .manage(&dir, action, args["key"] == true, cancel, report)?;
            }
            _ => bail!("NotSupportedError"),
        }
        let mut state = self.describe()?;
        if let Some(id) = selected {
            state["selected"] = id;
        }
        Ok(Output::Json(state))
    }
}
// Extract only the expected entries into temporary files. File names from an
// archive never determine a destination, even for nested or solid 7z data.
fn extract(path: &Path, dir: &Path, models: &[&Resource], cancel: &Cancel) -> Result<()> {
    let save = |name: &str, input: &mut dyn Read| -> Result<()> {
        cancel.check()?;
        let base = name.rsplit(['/', '\\']).next().unwrap_or_default();
        let Some(file) = models.iter().find(|f| f.name == base) else {
            io::copy(input, &mut io::sink())?;
            return Ok(());
        };
        let mut output = tempfile::NamedTempFile::new_in(dir)?;
        let n = io::copy(&mut input.take(file.size + 1), &mut output)?;
        ensure!(
            n == file.size && hash_file(output.path(), cancel)? == file.sha256,
            "SHA-256 · {base}"
        );
        let target = dir.join(leaf(&file.name)?);
        output.persist(&target)?;
        file.mark(&target)
    };
    if ext(path) == "7z" {
        use sevenz_rust2::{ArchiveReader, Password};
        let mut archive = ArchiveReader::open(path, Password::empty())?;
        archive.for_each_entries(|entry, input| {
            if !entry.is_directory() {
                save(entry.name(), input).map_err(io::Error::other)?;
            }
            Ok(true)
        })?;
    } else {
        let mut archive = zip::ZipArchive::new(File::open(path)?)?;
        for i in 0..archive.len() {
            let mut item = archive.by_index(i)?;
            if item.is_file() {
                let name = item.name().to_owned();
                save(&name, &mut item)?;
            }
        }
    }
    cancel.check()?;
    ensure!(
        models.iter().all(|f| f.checked(&dir.join(&f.name))),
        "Missing model"
    );
    Ok(())
}

fn save_png(dir: &Path, name: &str, bytes: &[u8], cancel: &Cancel) -> Result<String> {
    ensure!(
        name.len() > 4
            && name.to_ascii_lowercase().ends_with(".png")
            && leaf(name).is_ok()
            && !name.chars().any(|c| c.is_control() || c == ':')
            && bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "Invalid PNG output"
    );
    ensure!(dir.canonicalize()? == dir, "Output folder changed");
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    for chunk in bytes.chunks(256 * 1024) {
        cancel.check()?;
        tmp.write_all(chunk)?;
    }
    tmp.as_file().sync_data()?;
    let mut n = 1u64;
    loop {
        cancel.check()?;
        let output = if n == 1 {
            name.to_owned()
        } else {
            format!("{} ({n}).png", &name[..name.len() - 4])
        };
        match tmp.persist_noclobber(dir.join(&output)) {
            Ok(_) => return Ok(output),
            Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => {
                tmp = e.file;
                n += 1;
            }
            Err(e) => return Err(e.error.into()),
        }
    }
}
