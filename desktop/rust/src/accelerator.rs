//! Optional private Python runtimes. Only the pinned interpreters and embedded
//! scripts may be executed. The page can supply neither a command nor a path.
use crate::{Message, models::*, util::*};
use anyhow::{Context, Result, bail, ensure};
use hmac::{Hmac, Mac};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{BufRead, BufReader, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};
use tao::event_loop::EventLoopProxy;

#[derive(Clone, Debug)]
struct Gpu {
    uuid: String,
    name: String,
    driver: String,
    rtx: bool,
}
#[derive(Deserialize)]
struct Torch {
    #[serde(rename = "macArm")]
    mac_arm: Resource,
    packages: Vec<String>,
}
#[derive(Deserialize)]
struct Bundle {
    files: Vec<Resource>,
    revision: String,
}
#[derive(Deserialize)]
struct Packages {
    cuda: Bundle,
    trt: Bundle,
}

fn compatible(text: &str, windows: bool) -> Option<Gpu> {
    let mut best = None;
    for line in text.lines() {
        let fields: Vec<_> = line.split(',').map(str::trim).collect();
        let [uuid, name, sm, driver, "Default", memory] = fields.as_slice() else {
            continue;
        };
        let Some(id) = uuid.strip_prefix("GPU-") else {
            continue;
        };
        if name.is_empty()
            || id.len() != 36
            || !id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-')
        {
            continue;
        }
        let Ok(sm) = sm.parse::<f64>() else {
            continue;
        };
        let Ok(mut version) = driver
            .split('.')
            .map(str::parse::<u32>)
            .collect::<Result<Vec<_>, _>>()
        else {
            continue;
        };
        if !(2..=3).contains(&version.len()) {
            continue;
        }
        version.resize(3, 0);
        let min = if windows { [572, 61, 0] } else { [570, 124, 6] };
        if version.as_slice() < min.as_slice()
            || !(7.5..=12.0).contains(&sm)
            || memory.parse::<u32>().unwrap_or(0) < 2048
        {
            continue;
        }
        let rtx = name
            .split_whitespace()
            .any(|word| word.eq_ignore_ascii_case("RTX"));
        let gpu = Gpu {
            uuid: uuid.to_string(),
            name: name.to_string(),
            driver: driver.to_string(),
            rtx,
        };
        if rtx {
            return Some(gpu);
        }
        best.get_or_insert(gpu);
    }
    best
}
fn system() -> PathBuf {
    PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into()))
        .join("System32")
}
fn detect() -> Option<Gpu> {
    if !cfg!(target_arch = "x86_64") {
        return None;
    }
    if cfg!(target_os = "linux") {
        let libc = run(
            hidden(Path::new("/usr/bin/getconf")).arg("GNU_LIBC_VERSION"),
            &Cancel::default(),
            5,
        )
        .ok()?;
        let v = libc
            .split_whitespace()
            .nth(1)?
            .split('.')
            .take(2)
            .map(str::parse::<u32>)
            .collect::<Result<Vec<_>, _>>()
            .ok()?;
        if v.as_slice() < [2, 28].as_slice() {
            return None;
        }
    }
    let candidates = if cfg!(windows) {
        vec![
            system().join("nvidia-smi.exe"),
            PathBuf::from(
                std::env::var_os("ProgramFiles").unwrap_or_else(|| "C:\\Program Files".into()),
            )
            .join("NVIDIA Corporation/NVSMI/nvidia-smi.exe"),
        ]
    } else {
        vec![PathBuf::from("/usr/bin/nvidia-smi")]
    };
    for path in candidates {
        if let Ok(out) = run(
            hidden(&path).args([
                "--query-gpu=uuid,name,compute_cap,driver_version,compute_mode,memory.total",
                "--format=csv,noheader,nounits",
            ]),
            &Cancel::default(),
            5,
        ) {
            return compatible(&out, cfg!(windows));
        }
    }
    None
}
fn python(root: &Path) -> PathBuf {
    root.join(if cfg!(windows) {
        "python/python.exe"
    } else {
        "python/bin/python3"
    })
}

// Use files instead of blocking on full child pipes. Only the tail of a
// failure is returned to the user. Cancellation always reaps the process.
fn run(cmd: &mut Command, cancel: &Cancel, seconds: u64) -> Result<String> {
    cancel.check()?;
    let mut out = tempfile::tempfile()?;
    let mut err = tempfile::tempfile()?;
    let mut child = cmd
        .stdout(out.try_clone()?)
        .stderr(err.try_clone()?)
        .spawn()?;
    let start = Instant::now();
    loop {
        if cancel.cancelled() || start.elapsed() >= Duration::from_secs(seconds) {
            let _ = child.kill();
            let _ = child.wait();
            cancel.check()?;
            bail!("Runtime timed out");
        }
        if let Some(result) = child.try_wait()? {
            let tail = |f: &mut File| -> Result<String> {
                f.seek(SeekFrom::Start(f.metadata()?.len().saturating_sub(8192)))?;
                let mut bytes = Vec::new();
                f.read_to_end(&mut bytes)?;
                Ok(String::from_utf8_lossy(&bytes).trim().to_owned())
            };
            if result.success() {
                return tail(&mut out);
            }
            bail!(
                "{}",
                tail(&mut err)?.lines().last().unwrap_or("Runtime failed")
            );
        }
        thread::sleep(Duration::from_millis(100));
    }
}
fn unpack(root: &Path, archive: &Path, cancel: &Cancel) -> Result<()> {
    let tar = if cfg!(windows) {
        system().join("tar.exe")
    } else {
        PathBuf::from("/usr/bin/tar")
    };
    run(
        hidden(&tar).current_dir(root).arg("-xzf").arg(archive),
        cancel,
        3600,
    )?;
    Ok(())
}

pub struct Accelerator {
    profile: PathBuf,
    torch: Torch,
    packages: Packages,
    gpu: Mutex<Option<Gpu>>,
    runtime: Mutex<Option<Arc<Runtime>>>,
}
impl Accelerator {
    pub fn new(profile: &Path) -> Self {
        Self {
            profile: profile.into(),
            torch: serde_json::from_str(include_str!("../../src/upscale-torch.json")).unwrap(),
            packages: serde_json::from_str(include_str!(concat!(env!("OUT_DIR"), "/gpu.json")))
                .unwrap(),
            gpu: Mutex::default(),
            runtime: Mutex::default(),
        }
    }
    pub fn refresh(&self) {
        if !self.packages.cuda.files.is_empty() {
            *self.gpu.lock().unwrap() = detect();
        }
    }
    fn archive(&self) -> Option<&Resource> {
        if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
            Some(&self.torch.mac_arm)
        } else if cfg!(target_arch = "x86_64") {
            self.packages.cuda.files.first()
        } else {
            None
        }
    }
    fn record(&self, dir: &Path, kind: &str) -> PathBuf {
        let hash = Sha256::digest(dir.to_string_lossy().as_bytes());
        self.profile.join(format!("upscale-{kind}-{hash:x}.json"))
    }
    fn existing(&self, dir: &Path, kind: &str) -> Result<Option<(PathBuf, Value)>> {
        let file = self.record(dir, kind);
        if !file.exists() {
            return Ok(None);
        }
        let record: Value = read_json(&file).context("Corrupt runtime record")?;
        let name = record["name"].as_str().context("Runtime folder")?;
        let prefix = if kind == "cuda" { "cuda-" } else { "torch-" };
        ensure!(
            name.strip_prefix(prefix)
                .is_some_and(|s| s.len() == 6 && s.bytes().all(|b| b.is_ascii_alphanumeric())),
            "Runtime folder"
        );
        let root = dir.join(name);
        if !root.exists() {
            return Ok(None);
        }
        ensure!(
            dir.symlink_metadata()?.is_dir() && root.symlink_metadata()?.is_dir(),
            "ELOOP"
        );
        Ok(Some((root, record)))
    }
    fn remove(&self, dir: &Path, kind: &str) -> Result<()> {
        if let Some((root, _)) = self.existing(dir, kind)? {
            fs::remove_dir_all(root)?;
        }
        forget(&self.record(dir, kind))
    }
    fn torch_status(&self, dir: &Path, gpu: bool) -> Result<Value> {
        let state = self.existing(dir, torch_id(gpu))?;
        let ready = state
            .as_ref()
            .is_some_and(|(path, _)| python(path).is_file());
        let used = state
            .and_then(|(_, s)| s["size"].as_u64())
            .unwrap_or_default();
        let (download, install) = if cfg!(target_os = "macos") {
            (120, 550)
        } else if gpu && cfg!(windows) {
            (3500, 6500)
        } else if gpu {
            (4400, 8900)
        } else {
            (240, 950)
        };
        let size = if ready { used } else { install * 1_000_000u64 };
        let download = if ready { 0 } else { download * 1_000_000u64 };
        Ok(
            json!({"available":self.archive().is_some(),"ready":ready,"used":used,"size":size,"download":download,"peak":size+download}),
        )
    }
    fn install_torch(
        &self,
        dir: &Path,
        gpu: bool,
        cancel: &Cancel,
        report: impl Fn(Value),
    ) -> Result<()> {
        let archive = self.archive().context("PyTorch unavailable")?;
        ensure!(
            !gpu || self.gpu.lock().unwrap().is_some(),
            "CUDA unavailable"
        );
        let info = self.torch_status(dir, gpu)?;
        if info["ready"] == true {
            return Ok(());
        }
        directory(dir)?;
        ensure!(
            fs4::available_space(dir)? >= info["peak"].as_u64().unwrap(),
            "ENOSPC"
        );
        let kind = torch_id(gpu);
        self.remove(dir, kind)?;
        let tmp = tempfile::Builder::new()
            .prefix("torch-")
            .rand_bytes(6)
            .tempdir_in(dir)?;
        let root = tmp.path();
        let target = root.join("python.tar.gz");
        archive.download(&target, cancel, |bytes| {
            report(json!({"torch":true,"loaded":bytes,"total":archive.size}))
        })?;
        report(json!({"torch":true,"loaded":0,"total":info["download"],"extracting":true}));
        unpack(root, &target, cancel)?;
        remove_files(&target)?;
        let mut install = hidden(&python(root));
        install
            .current_dir(root)
            .env("TEMP", root)
            .env("TMP", root)
            .env("TMPDIR", root)
            .env(
                "PIP_CONFIG_FILE",
                if cfg!(windows) { "NUL" } else { "/dev/null" },
            )
            .args([
                "-I",
                "-B",
                "-m",
                "pip",
                "--isolated",
                "--disable-pip-version-check",
                "install",
                "--only-binary=:all:",
                "--no-cache-dir",
                "--no-compile",
                "--progress-bar",
                "off",
            ]);
        let suffix = if cfg!(target_os = "macos") {
            String::new()
        } else {
            let backend = if gpu { "cu128" } else { "cpu" };
            install
                .arg("--extra-index-url")
                .arg(format!("https://download.pytorch.org/whl/{backend}"));
            format!("+{backend}")
        };
        install
            .arg(format!("torch==2.8.0{suffix}"))
            .arg(format!("torchvision==0.23.0{suffix}"))
            .args(&self.torch.packages);
        run(&mut install, cancel, 3600)?;
        let size=run(hidden(&python(root)).current_dir(root).args(["-I","-B","-c","import torch, spandrel, safetensors.torch, pathlib; print(sum(p.stat().st_size for p in pathlib.Path('python').rglob('*') if p.is_file()))"]),cancel,120)?.parse::<u64>()?;
        cancel.check()?;
        write_json(
            &self.record(dir, kind),
            &json!({"name":root.file_name().unwrap().to_string_lossy(),"size":size}),
        )?;
        let _ = tmp.keep();
        Ok(())
    }
    fn cuda_status(&self, dir: &Path, gpu: Option<&Gpu>) -> Result<Value> {
        let current = self.existing(dir, "cuda")?;
        if current.is_none() && gpu.is_none() {
            return Ok(Value::Null);
        }
        let (root, state) = current.unwrap_or_else(|| (PathBuf::new(), Value::Null));
        let present = !state.is_null() && python(&root).is_file();
        let mut result = self.packages.cuda.status(&root, &state, present);
        result["gpu"] = json!(gpu.map(|g| &g.name));
        let ready = result["ready"] == true && gpu.is_some();
        result["ready"] = json!(ready);
        let available = gpu.is_some_and(|g| g.rtx) && !self.packages.trt.files.is_empty();
        if available || state["trt"].is_object() {
            let folder = root.join("trt");
            let mut trt = self.packages.trt.status(
                &folder,
                &state["trt"],
                state["trt"].is_object() && folder.join("packages").is_dir(),
            );
            trt["available"] = json!(available);
            trt["ready"] = json!(available && ready && trt["ready"] == true);
            let mut cache = 0;
            if state["trt"].is_object()
                && let Ok(entries) = fs::read_dir(folder.join("engines"))
            {
                for e in entries.flatten().filter(|e| ext(&e.path()) == "plan") {
                    cache += e.metadata().map_or(0, |m| m.len());
                }
            }
            trt["cache"] = json!(cache);
            trt["used"] = json!(trt["used"].as_u64().unwrap_or_default() + cache);
            result["trt"] = trt;
        }
        Ok(result)
    }
    pub fn describe(&self, dir: &Path, info: &mut Value) -> Result<()> {
        info["cuda"] = self.cuda_status(dir, self.gpu.lock().unwrap().as_ref())?;
        info["torch"] = self.torch_status(dir, false)?;
        info["torchGpu"] = self.torch_status(dir, true)?;
        Ok(())
    }
    fn remove_trt(&self, dir: &Path) -> Result<()> {
        if let Some((root, mut state)) = self.existing(dir, "cuda")?
            && !state["trt"].is_null()
        {
            let folder = root.join("trt");
            if folder.exists() {
                fs::remove_dir_all(&folder)?;
            }
            state.as_object_mut().unwrap().remove("trt");
            write_json(&self.record(dir, "cuda"), &state)?;
        }
        Ok(())
    }
    fn install_cuda(
        &self,
        dir: &Path,
        tensor: bool,
        cancel: &Cancel,
        report: impl Fn(Value),
    ) -> Result<()> {
        self.refresh();
        let gpu = self
            .gpu
            .lock()
            .unwrap()
            .clone()
            .context("CUDA unavailable")?;
        directory(dir)?;
        let current = self.cuda_status(dir, Some(&gpu))?;
        let info = if tensor {
            ensure!(
                current["ready"] == true && current["trt"]["available"] == true,
                "TensorRT unavailable"
            );
            &current["trt"]
        } else {
            &current
        };
        if info["ready"] == true {
            return Ok(());
        }
        ensure!(
            info["peak"]
                .as_u64()
                .unwrap()
                .saturating_sub(info["used"].as_u64().unwrap())
                <= fs4::available_space(dir)?,
            "ENOSPC"
        );
        if let Some((root, state)) = self.existing(dir, "cuda")? {
            if state["revision"] != self.packages.cuda.revision
                || (!python(&root).is_file() && state["count"] != 0)
            {
                self.remove(dir, "cuda")?;
            } else if tensor
                && state["trt"].is_object()
                && (state["trt"]["revision"] != self.packages.trt.revision
                    || !root.join("trt/packages").is_dir())
            {
                self.remove_trt(dir)?;
            }
        }
        let (root, mut state) = if let Some(existing) = self.existing(dir, "cuda")? {
            existing
        } else {
            let tmp = tempfile::Builder::new()
                .prefix("cuda-")
                .rand_bytes(6)
                .tempdir_in(dir)?;
            let info = json!({"name":tmp.path().file_name().unwrap().to_string_lossy(),"revision":self.packages.cuda.revision,"count":0});
            write_json(&self.record(dir, "cuda"), &info)?;
            (tmp.keep(), info)
        };
        let (set, folder) = if tensor {
            if !state["trt"].is_object() {
                state["trt"] = json!({"revision":self.packages.trt.revision,"secret":format!("{}{}",token(),token()),"count":0});
            }
            (&self.packages.trt, root.join("trt"))
        } else {
            (&self.packages.cuda, root.clone())
        };
        directory(&folder)?;
        let save = |state: &mut Value, index: usize, ready: bool| -> Result<()> {
            let part = if tensor {
                &mut state["trt"]
            } else {
                &mut *state
            };
            part["count"] = json!(index);
            part["ready"] = json!(ready);
            write_json(&self.record(dir, "cuda"), state)
        };
        let start = if tensor { &state["trt"] } else { &state }["count"]
            .as_u64()
            .unwrap_or_default() as usize;
        ensure!(start <= set.files.len(), "Inconsistent installation");
        save(&mut state, start, false)?;
        let target = folder.join("download");
        let total = set.files.iter().map(|f| f.size).sum::<u64>();
        let mut done = set.files[..start].iter().map(|f| f.size).sum::<u64>();
        let mut last = 0;
        for (index, file) in set.files.iter().enumerate().skip(start) {
            cancel.check()?;
            forget(&suffix(&target, ".ok"))?;
            file.download(&target,cancel,|bytes|{
                if now().saturating_sub(last)>=120{
                    last=now();report(json!({"cuda":true,"tensor":tensor,"loaded":done+bytes,"total":total,"extracting":false}));
                }
            })?;
            done += file.size;
            report(
                json!({"cuda":true,"tensor":tensor,"loaded":done,"total":total,"extracting":true}),
            );
            if !tensor && index == 0 {
                unpack(&folder, &target, cancel)?;
            } else {
                run(
                    hidden(&python(&root)).current_dir(&folder).args([
                        "-I",
                        "-B",
                        "-S",
                        "-c",
                        "import zipfile; zipfile.ZipFile('download').extractall('packages')",
                    ]),
                    cancel,
                    3600,
                )?;
            }
            remove_files(&target)?;
            save(&mut state, index + 1, false)?;
        }
        run(cuda_process(&root, &gpu, tensor)?.arg("probe"), cancel, 90)?;
        save(&mut state, set.files.len(), true)
    }
    pub fn manage(
        &self,
        dir: &Path,
        action: &str,
        accelerated: bool,
        cancel: &Cancel,
        report: impl Fn(Value),
    ) -> Result<()> {
        match action {
            "torch-install" => self.install_torch(dir, accelerated, cancel, report),
            "torch-remove" => self.remove(dir, torch_id(accelerated)),
            "trt-install" | "cuda-install" => {
                self.install_cuda(dir, action == "trt-install", cancel, report)
            }
            "trt-remove" => self.remove_trt(dir),
            "cuda-remove" => self.remove(dir, "cuda"),
            _ => bail!("NotSupportedError"),
        }
    }
    pub fn stop(&self) {
        if let Some(session) = self.runtime.lock().unwrap().take() {
            session.kill();
        }
    }
    pub fn load_torch(
        &self,
        dir: &Path,
        bytes: Vec<u8>,
        safe: bool,
        gpu: bool,
        proxy: EventLoopProxy<Message>,
    ) -> Result<Value> {
        let (root, _) = self
            .existing(dir, torch_id(gpu))?
            .context("PyTorch unavailable")?;
        let mut command = hidden(&python(&root));
        command
            .current_dir(&root)
            .args(["-I", "-B", "-c", include_str!("../../src/upscale-torch.py")])
            .env("PYTORCH_ENABLE_MPS_FALLBACK", "1")
            .env("CUDA_VISIBLE_DEVICES", "");
        if safe {
            command.arg("safe");
        }
        if gpu {
            let card = self
                .gpu
                .lock()
                .unwrap()
                .clone()
                .context("CUDA unavailable")?;
            command.arg("cuda").env("CUDA_VISIBLE_DEVICES", card.uuid);
        }
        let handle = Arc::new(Runtime::new(command, Backend::Torch, Some(proxy))?);
        *self.runtime.lock().unwrap() = Some(handle.clone());
        let reply = handle.request(0, 0, bytes)?;
        let device = ["CPU", "MPS", "CUDA"]
            .get(reply[1] as usize)
            .context("PyTorch device")?;
        ensure!((1..=8).contains(&reply[0]), "PyTorch scale");
        *handle.scale.lock().unwrap() = reply[0] as usize;
        Ok(json!({"scale":reply[0],"device":device}))
    }
    pub fn load_cuda(
        &self,
        dir: &Path,
        bytes: Vec<u8>,
        tensor: bool,
        proxy: EventLoopProxy<Message>,
    ) -> Result<()> {
        let card = self
            .gpu
            .lock()
            .unwrap()
            .clone()
            .context("CUDA unavailable")?;
        let status = self.cuda_status(dir, Some(&card))?;
        ensure!(
            status["ready"] == true && (!tensor || status["trt"]["ready"] == true),
            "CUDA unavailable"
        );
        let backend = if tensor {
            Backend::TensorRt
        } else {
            Backend::Cuda
        };
        let active = self
            .runtime
            .lock()
            .unwrap()
            .clone()
            .filter(|r| r.kind == backend);
        let handle = if let Some(current) = active {
            current
        } else {
            self.stop();
            let (root, state) = self.existing(dir, "cuda")?.context("CUDA runtime")?;
            let mut command = cuda_process(&root, &card, tensor)?;
            if tensor {
                let key = state["trt"]["secret"]
                    .as_str()
                    .context("TensorRT plan key")?;
                let mut hmac = Hmac::<Sha256>::new_from_slice(key.as_bytes())?;
                hmac.update(
                    format!(
                        "{}:{}:{}:{}:dynamic-448-v1",
                        card.uuid,
                        card.driver,
                        self.packages.cuda.revision,
                        self.packages.trt.revision
                    )
                    .as_bytes(),
                );
                command.env(
                    "TYPER_PLAN_KEY",
                    format!("{:x}", hmac.finalize().into_bytes()),
                );
            }
            let handle = Arc::new(Runtime::new(command, backend, Some(proxy))?);
            *self.runtime.lock().unwrap() = Some(handle.clone());
            handle
        };
        ensure!(handle.request(0, 0, bytes)? == b"OK", "CUDA model");
        Ok(())
    }
    pub fn tile(&self, args: &Value, body: &[u8]) -> Result<Vec<u8>> {
        let w = args["width"].as_u64().context("CUDA tile")? as usize;
        let h = args["height"].as_u64().context("CUDA tile")? as usize;
        ensure!(
            [w, h]
                .into_iter()
                .all(|n| (64..=448).contains(&n) && n % 16 == 0)
                && body.len() == w * h * 6,
            "CUDA tile"
        );
        let session = self
            .runtime
            .lock()
            .unwrap()
            .clone()
            .context("CUDA stopped")?;
        session.request(w, h, body.to_owned())
    }
}
fn torch_id(gpu: bool) -> &'static str {
    if gpu { "torch-gpu" } else { "torch" }
}
impl Bundle {
    fn status(&self, folder: &Path, state: &Value, present: bool) -> Value {
        let current = present && state["revision"] == self.revision;
        let count = if current {
            (state["count"].as_u64().unwrap_or_default() as usize).min(self.files.len())
        } else {
            0
        };
        let (done, todo) = self.files.split_at(count);
        let size = self.files.iter().map(|f| f.installed).sum::<u64>();
        let peak = size + todo.iter().map(|f| f.size).max().unwrap_or(0);
        let partial = if state.is_object() && !todo.is_empty() {
            ["download", "download.part"]
                .map(|s| folder.join(s).metadata().map_or(0, |m| m.len()))
                .into_iter()
                .max()
                .unwrap_or(0)
                .min(todo[0].size)
        } else {
            0
        };
        let used = done.iter().map(|f| f.installed).sum::<u64>() + partial;
        let download = todo.iter().map(|f| f.size).sum::<u64>() - partial;
        json!({"present":state.is_object(),"ready":current && state["ready"]==true && todo.is_empty(),"size":size,"peak":peak,"used":used,"download":download})
    }
}

fn cuda_process(root: &Path, card: &Gpu, tensor: bool) -> Result<Command> {
    let mut command = hidden(&python(root));
    command
        .current_dir(root)
        .args([
            "-I",
            "-B",
            "-S",
            "-c",
            include_str!("../../src/upscale-cuda.py"),
        ])
        .env("CUDA_VISIBLE_DEVICES", &card.uuid)
        .env("CUDA_CACHE_DISABLE", "1");
    let mut libraries = Vec::new();
    if tensor {
        libraries.push(root.join("trt/packages/tensorrt_libs"));
        command.arg("trt");
    }
    for entry in fs::read_dir(root.join("packages/nvidia"))? {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            libraries.push(entry.path().join(if cfg!(windows) { "bin" } else { "lib" }));
        }
    }
    if cfg!(windows) {
        libraries.push(system());
        libraries.push(system().parent().unwrap().to_owned());
        command.env("PATH", std::env::join_paths(libraries)?);
    } else {
        command.env("LD_LIBRARY_PATH", std::env::join_paths(libraries)?);
    }
    Ok(command)
}

#[derive(Clone, Copy, PartialEq)]
enum Backend {
    Torch,
    Cuda,
    TensorRt,
}
struct Frame {
    width: u32,
    height: u32,
    bytes: Vec<u8>,
    expected: usize,
    reply: crossbeam_channel::Sender<Result<Vec<u8>>>,
}
struct Runtime {
    kind: Backend,
    child: Mutex<Child>,
    scale: Mutex<usize>,
    tx: crossbeam_channel::Sender<Frame>,
    last_error: Arc<Mutex<String>>,
}
impl Runtime {
    fn new(
        mut cmd: Command,
        kind: Backend,
        proxy: Option<EventLoopProxy<Message>>,
    ) -> Result<Self> {
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        let mut input = child.stdin.take().unwrap();
        let mut output = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let last_error = Arc::new(Mutex::new(String::new()));
        let log = last_error.clone();
        thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                if line == "TRT_BUILD"
                    && let Some(proxy) = &proxy
                {
                    let _ = proxy
                        .send_event(Message::Emit("upscale-progress", json!({"building":true})));
                } else {
                    *log.lock().unwrap() = line.chars().take(500).collect();
                }
            }
        });
        let (tx, rx) = crossbeam_channel::bounded::<Frame>(1);
        thread::spawn(move || {
            for frame in rx {
                let result = (|| -> Result<Vec<u8>> {
                    for n in [frame.width, frame.height, frame.bytes.len() as u32] {
                        input.write_all(&n.to_le_bytes())?;
                    }
                    input.write_all(&frame.bytes)?;
                    input.flush()?;
                    let mut data = vec![0; frame.expected];
                    output.read_exact(&mut data)?;
                    Ok(data)
                })();
                let failed = result.is_err();
                if frame.reply.send(result).is_err() || failed {
                    break;
                }
            }
        });
        Ok(Self {
            kind,
            child: Mutex::new(child),
            scale: Mutex::new(2),
            tx,
            last_error,
        })
    }
    fn request(&self, w: usize, h: usize, bytes: Vec<u8>) -> Result<Vec<u8>> {
        let (reply, rx) = crossbeam_channel::bounded(1);
        let scale = *self.scale.lock().unwrap();
        let expected = if w == 0 {
            2
        } else {
            bytes.len() * scale * scale
        };
        let timeout = if self.kind == Backend::TensorRt && w == 0 {
            900
        } else {
            90
        };
        self.tx
            .try_send(Frame {
                width: w as u32,
                height: h as u32,
                bytes,
                expected,
                reply,
            })
            .map_err(|_| anyhow::anyhow!("Runtime stopped"))?;
        match rx.recv_timeout(Duration::from_secs(timeout)) {
            Ok(Ok(response)) => Ok(response),
            result => {
                self.kill();
                let log = self.last_error.lock().unwrap();
                if !log.is_empty() {
                    bail!("{log}");
                }
                if result.is_err() {
                    bail!("Runtime timeout");
                }
                bail!("Runtime stopped")
            }
        }
    }
    fn kill(&self) {
        let mut child = self.child.lock().unwrap();
        let _ = child.kill();
        let _ = child.wait();
    }
}
impl Drop for Runtime {
    fn drop(&mut self) {
        self.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn gpu_selection() {
        let id = "GPU-12345678-9abc-1234-1234-123456789abc";
        let a = format!("{id}, NVIDIA A100, 8.0, 570.124.06, Default, 40000");
        assert!(compatible(&a, true).is_none());
        assert!(!compatible(&a, false).unwrap().rtx);
        let b = format!("{id}, NVIDIA RTX 5000, 8.9, 572.61, Default, 64000");
        assert!(compatible(&format!("{a}\n{b}"), false).unwrap().rtx);
        assert!(compatible(&b, true).is_some());
        assert!(compatible(&b.replace("64000", "1024"), true).is_none());
        assert!(compatible(&b.replace("8.9", "7.0"), false).is_none());
    }
    #[cfg(unix)]
    #[test]
    fn binary_frames() -> Result<()> {
        let mut command = hidden(Path::new("/usr/bin/python3"));
        command.args(["-I","-B","-c","import struct,sys\nf=sys.stdin.buffer\nwhile h:=f.read(12):\n w,h,n=struct.unpack('<III',h);data=f.read(n);sys.stdout.buffer.write(data*4 if w else b'OK');sys.stdout.buffer.flush()"]);
        let device = Runtime::new(command, Backend::Cuda, None)?;
        assert_eq!(device.request(0, 0, vec![1, 2, 3])?, b"OK");
        let tile = vec![126; 144 * 144 * 6];
        assert_eq!(device.request(144, 144, tile.clone())?, tile.repeat(4));
        device.kill();
        assert!(device.request(0, 0, vec![1]).is_err());
        Ok(())
    }
}
