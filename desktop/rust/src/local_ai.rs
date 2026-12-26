//! Local FLUX jobs. The model process lives only as long as its supervisor's
//! private stdin is open, including after an editor crash.
use crate::{
    Message,
    models::*,
    protocol::{Output, Studio},
    util::*,
};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{self, BufRead, Read},
    net::TcpListener,
    path::{Path, PathBuf},
    process::{Child, Stdio},
    sync::{Arc, Mutex, OnceLock},
    thread,
    time::{Duration, Instant},
};
use wait_timeout::ChildExt;

#[derive(Deserialize)]
struct Model {
    diffusion: String,
    llm: String,
    vae: String,
    steps: u64,
}
#[derive(Deserialize)]
struct Config {
    engines: HashMap<String, Resource>,
    models: HashMap<String, Model>,
    files: HashMap<String, Resource>,
}

fn machine() -> (bool, bool) {
    static SYSTEM: OnceLock<(bool, bool)> = OnceLock::new();
    *SYSTEM.get_or_init(|| {
        #[cfg(target_os = "macos")]
        {
            let sysctl = |key: &str| {
                std::process::Command::new("/usr/sbin/sysctl")
                    .args(["-n", key])
                    .output()
                    .ok()
                    .and_then(|v| {
                        String::from_utf8_lossy(&v.stdout)
                            .trim()
                            .split('.')
                            .next()?
                            .parse::<u64>()
                            .ok()
                    })
                    .unwrap_or_default()
            };
            (
                sysctl("hw.memsize") >= 15 << 30,
                sysctl("kern.osrelease") >= 25,
            )
        }
        #[cfg(windows)]
        {
            use windows_sys::Win32::System::SystemInformation::{
                GlobalMemoryStatusEx, MEMORYSTATUSEX,
            };
            let mut info = MEMORYSTATUSEX {
                dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
                ..Default::default()
            };
            // SAFETY: GlobalMemoryStatusEx accepts this length-tagged struct.
            (
                unsafe { GlobalMemoryStatusEx(&mut info) } != 0 && info.ullTotalPhys >= 15 << 30,
                true,
            )
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            let kb = fs::read_to_string("/proc/meminfo")
                .ok()
                .and_then(|s| s.split_whitespace().nth(1)?.parse::<u64>().ok());
            (kb.is_some_and(|k| k >= 15 << 20), false)
        }
    })
}

pub struct LocalAi {
    root: PathBuf,
    catalog: Config,
    jobs: Mutex<HashMap<String, Cancel>>,
    installing: Mutex<()>,
    drawing: Arc<Mutex<Option<Server>>>,
    #[cfg(feature = "automation")]
    fixture: Option<u16>,
}

impl LocalAi {
    pub fn new(profile: &Path, _testing: bool) -> Self {
        #[cfg(feature = "automation")]
        let fixture = if _testing {
            std::env::var("TYPER_TEST_SD_PORT")
                .ok()
                .and_then(|v| v.parse().ok())
        } else {
            None
        };
        let root = std::env::var_os("TYPER_LOCAL_AI_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| profile.join("local-ai"));
        Self {
            root,
            catalog: serde_json::from_str(include_str!("../../src/local-ai.json")).unwrap(),
            jobs: Mutex::default(),
            installing: Mutex::new(()),
            drawing: Arc::default(),
            #[cfg(feature = "automation")]
            fixture,
        }
    }
    fn engine(&self) -> Option<&Resource> {
        if !machine().1 {
            return None;
        }
        self.catalog.engines.get(PLATFORM)
    }
    fn weights(&self, model: &Model) -> [&Resource; 3] {
        [&model.diffusion, &model.llm, &model.vae].map(|key| &self.catalog.files[key])
    }
    fn path(&self, file: &Resource) -> PathBuf {
        self.root.join("models").join(&file.name)
    }
    fn engine_ready(&self) -> bool {
        let Some(engine) = self.engine() else {
            return false;
        };
        let path = self.root.join("engine").join(&engine.server);
        path.symlink_metadata().is_ok_and(|s| s.is_file()) && engine.marked(&path)
    }
    fn installed(&self, model: &Model) -> bool {
        self.engine_ready() && self.weights(model).iter().all(|f| f.checked(&self.path(f)))
    }
    fn status(&self) -> Value {
        let engine = self.engine();
        let size = engine.map_or(0, |f| f.size);
        let installed = self.engine_ready();
        let mut models = json!({});
        for (key, model) in &self.catalog.models {
            let parts = self.weights(model);
            let missing: u64 = parts
                .iter()
                .filter(|f| !f.checked(&self.path(f)))
                .map(|f| f.size)
                .sum();
            models[key] = json!({"installed":installed && missing==0,
                "download":missing+if installed{0}else{size},"size":size+parts.iter().map(|f|f.size).sum::<u64>()});
        }
        let memory = machine().0;
        json!({"available":engine.is_some() && memory,"memory":memory,"models":models})
    }
    fn install(
        &self,
        key: &str,
        cancel: &Cancel,
        report: &(impl Fn(Value) + Sync),
    ) -> Result<Value> {
        let _lock = self.installing.lock().unwrap();
        cancel.check()?;
        let engine = self
            .engine()
            .filter(|_| machine().0)
            .context("unsupported")?;
        let model = self.catalog.models.get(key).context("Unknown model")?;
        directory(&self.root)?;
        let mut parts: Vec<_> = self
            .weights(model)
            .iter()
            .map(|&f| (f, self.path(f)))
            .collect();
        if !self.engine_ready() {
            parts.insert(0, (engine, self.root.join("engine-download.zip")));
        }
        let total = parts.iter().map(|(f, _)| f.size).sum::<u64>();
        let remaining: u64 = parts
            .iter()
            .filter(|(f, t)| !f.checked(t))
            .map(|(f, t)| {
                f.size
                    .saturating_sub(suffix(t, ".part").metadata().map_or(0, |m| m.len()))
            })
            .sum();
        ensure!(fs4::available_space(&self.root)? >= remaining, "ENOSPC");
        let counters = Mutex::new((vec![0u64; parts.len()], 0u64));
        let queue = Mutex::new(parts.into_iter().enumerate());
        let error = Mutex::new(None);
        let process = || -> Result<()> {
            loop {
                let Some((index, (file, path))) = queue.lock().unwrap().next() else {
                    return Ok(());
                };
                file.download(&path, cancel, |bytes| {
                    let mut counts = counters.lock().unwrap();
                    counts.0[index] = bytes;
                    let loaded = counts.0.iter().sum::<u64>();
                    if loaded == total || loaded.abs_diff(counts.1) > total / 500 {
                        counts.1 = loaded;
                        report(json!({"phase":"download","loaded":loaded,"total":total}));
                    }
                })?;
                if !file.server.is_empty() {
                    ensure!(hash_file(&path, cancel)? == file.sha256, "Engine checksum");
                    let tmp = tempfile::tempdir_in(&self.root)?;
                    extract_zip(&path, tmp.path(), cancel)?;
                    let binary = tmp.path().join(&file.server);
                    ensure!(binary.is_file(), "Engine missing");
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        fs::set_permissions(&binary, fs::Permissions::from_mode(0o755))?;
                    }
                    file.mark(&binary)?;
                    let dest = self.root.join("engine");
                    cancel.check()?;
                    if dest.exists() {
                        fs::remove_dir_all(&dest)?;
                    }
                    fs::rename(tmp.path(), dest)?;
                    remove_files(&path)?;
                }
            }
        };
        thread::scope(|scope| {
            for _ in 0..2 {
                scope.spawn(|| {
                    if let Err(e) = process() {
                        let mut first = error.lock().unwrap();
                        first.get_or_insert(e);
                        cancel.signal();
                    }
                });
            }
        });
        if let Some(e) = error.into_inner().unwrap() {
            return Err(e);
        }
        Ok(self.status())
    }
    fn remove(&self, key: &str) -> Result<Value> {
        let _lock = self.installing.lock().unwrap();
        let mut active = self.drawing.lock().unwrap();
        let Some(model) = self.catalog.models.get(key) else {
            return Ok(self.status());
        };
        let keep: HashSet<_> = self
            .catalog
            .models
            .iter()
            .filter(|(k, m)| k.as_str() != key && self.installed(m))
            .flat_map(|(_, m)| self.weights(m))
            .map(|f| &f.name)
            .collect();
        if keep.is_empty() || active.as_ref().is_some_and(|s| s.model == key) {
            *active = None;
        }
        for file in self.weights(model) {
            if !keep.contains(&file.name) {
                remove_files(&self.path(file))?;
            }
        }
        if keep.is_empty() {
            let dest = self.root.join("engine");
            if dest.exists() {
                fs::remove_dir_all(dest)?;
            }
            remove_files(&self.root.join("engine-download.zip"))?;
        }
        Ok(self.status())
    }
    pub fn cancel(&self, id: &str) {
        if let Some(job) = self.jobs.lock().unwrap().get(id) {
            job.signal();
        }
    }
    pub fn stop(&self) {
        for job in self.jobs.lock().unwrap().values() {
            job.signal();
        }
        if let Ok(mut server) = self.drawing.try_lock() {
            *server = None;
        }
    }
    pub fn call(&self, studio: &Studio, method: &str, args: &Value, body: &[u8]) -> Result<Output> {
        let key = args["model"].as_str().unwrap_or_default();
        match method {
            "status" => return Ok(Output::Json(self.status())),
            "remove" => return Ok(Output::Json(self.remove(key)?)),
            "install" | "generate" => {}
            _ => bail!("NotSupportedError"),
        }
        let id = args["id"]
            .as_str()
            .filter(|v| !v.is_empty() && v.len() <= 128)
            .context("Invalid id")?;
        let cancel = Cancel::default();
        {
            let mut jobs = self.jobs.lock().unwrap();
            ensure!(!jobs.contains_key(id), "Duplicate id");
            jobs.insert(id.to_string(), cancel.clone());
        }
        let report = |mut progress: Value| {
            progress["id"] = json!(id);
            let _ = studio
                .proxy
                .send_event(Message::Emit("local-ai-progress", progress));
        };
        let res = if method == "install" {
            self.install(key, &cancel, &report)
                .map(|value| Output::Json(json!({"ok":true,"value":value})))
        } else {
            self.generate(key, args, body, &cancel, report)
                .map(Output::Bytes)
        };
        self.jobs.lock().unwrap().remove(id);
        Ok(res.unwrap_or_else(|e|{
            let message=e.to_string();
            let kind=match message.as_str(){
                "notinstalled"|"unsupported"=>&message,
                "AbortError"|"cancelled"=>"cancelled",
                _ if method=="install"=>"download",
                _=>"local",
            };
            Output::Json(json!({"ok":false,"kind":kind,"message":message.chars().take(500).collect::<String>()}))
        }))
    }
    fn generate(
        &self,
        key: &str,
        args: &Value,
        data: &[u8],
        cancel: &Cancel,
        report: impl Fn(Value),
    ) -> Result<Vec<u8>> {
        let get_size = |key: &str| -> Result<u64> {
            let v = args[key]
                .as_f64()
                .filter(|x| *x > 0. && *x <= 2048.)
                .context("Bad dimensions")?;
            Ok(((v / 16.).round() as u64 * 16).max(64))
        };
        let (w, h) = (get_size("width")?, get_size("height")?);
        let len = args["length"].as_u64().context("Missing image")? as usize;
        ensure!(
            len > 0 && len < data.len() && data.len() <= 64 * 1024 * 1024,
            "Invalid image and mask"
        );
        let model = self.catalog.models.get(key).context("notinstalled")?;
        let mut active = self.drawing.lock().unwrap();
        cancel.check()?;
        #[cfg(feature = "automation")]
        let fixture = self.fixture;
        #[cfg(not(feature = "automation"))]
        let fixture: Option<u16> = None;
        ensure!(fixture.is_some() || self.installed(model), "notinstalled");
        report(json!({"phase":"start"}));
        if !active
            .as_mut()
            .is_some_and(|s| s.model == key && s.running())
        {
            *active = None;
            *active = Some(Server::start(key, fixture, cancel)?);
        }
        let server = active.as_mut().unwrap();
        let image = STANDARD.encode(&data[..len]);
        let request = json!({
            "prompt":args["prompt"].as_str().unwrap_or_default().chars().take(4000).collect::<String>(),
            "width":w,"height":h,"strength":1,"seed":-1,"init_image":image,"mask_image":STANDARD.encode(&data[len..]),
            "ref_images":[image],"sample_params":{"sample_method":"euler","sample_steps":model.steps,"guidance":{"txt_cfg":1,"img_cfg":1}},
            "preview":"proj","preview_interval":1,"output_format":"png"
        });
        let mut route = String::new();
        let mut finished = false;
        let result = (|| -> Result<Vec<u8>> {
            cancel.check()?;
            let job = server.ask("img_gen", Some(request))?;
            let id = job["id"]
                .as_str()
                .map(str::to_owned)
                .or_else(|| job["id"].as_u64().map(|v| v.to_string()))
                .context("Missing job id")?;
            ensure!(
                !id.is_empty()
                    && id
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_')),
                "Invalid job id"
            );
            route = format!("jobs/{id}");
            let mut last = Instant::now();
            let mut step = 0;
            loop {
                wait(cancel, 500)?;
                ensure!(
                    last.elapsed() < Duration::from_secs(600),
                    "The engine stopped making progress."
                );
                let current = server.ask(&route, None)?;
                let progress = &current["preview"];
                if let Some(now) = progress["step"]
                    .as_u64()
                    .filter(|&v| v > step && v <= model.steps)
                {
                    step = now;
                    last = Instant::now();
                    report(
                        json!({"phase":"step","step":step,"total":progress["total_steps"].as_u64().unwrap_or(model.steps)}),
                    );
                }
                finished = terminal(&current);
                cancel.check()?;
                match current["status"].as_str() {
                    Some("completed") => {
                        return Ok(STANDARD.decode(
                            current["result"]["images"][0]["b64_json"]
                                .as_str()
                                .context("No image")?,
                        )?);
                    }
                    Some("cancelled") => bail!("cancelled"),
                    Some("failed") => bail!(
                        "{}",
                        current["error"]["message"]
                            .as_str()
                            .unwrap_or("The engine failed.")
                    ),
                    _ => {}
                }
            }
        })();
        if !finished && !(cancel.cancelled() && !route.is_empty() && server.abort(&route)) {
            *active = None;
        } else {
            server.last = Instant::now();
            let state = Arc::downgrade(&self.drawing);
            thread::spawn(move || {
                thread::sleep(Duration::from_secs(300));
                if let Some(state) = state.upgrade() {
                    let mut current = state.lock().unwrap();
                    if current
                        .as_ref()
                        .is_some_and(|s| s.last.elapsed() >= Duration::from_secs(300))
                    {
                        *current = None;
                    }
                }
            });
        }
        if cancel.cancelled() {
            bail!("cancelled");
        }
        result
    }
    fn supervise(&self, model: &str, port: u16, profile: &Path) -> Result<()> {
        let config = self.catalog.models.get(model).context("Unknown model")?;
        ensure!(self.installed(config), "Model not installed");
        let [diffusion, llm, vae] = self.weights(config).map(|p| self.path(p));
        let dir = self.root.join("engine");
        let mut child = hidden(&dir.join(&self.engine().unwrap().server))
            .current_dir(dir)
            .arg("--diffusion-model")
            .arg(diffusion)
            .arg("--llm")
            .arg(llm)
            .arg("--vae")
            .arg(vae)
            .args([
                "--listen-ip",
                "127.0.0.1",
                "--listen-port",
                &port.to_string(),
                "--verbose",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        trace_devices(child.stdout.take().unwrap(), profile.to_owned());
        trace_devices(child.stderr.take().unwrap(), profile.to_owned());
        let (tx, rx) = crossbeam_channel::bounded(1);
        thread::spawn(move || {
            let _ = io::stdin().read(&mut [0u8]);
            let _ = tx.send(());
        });
        loop {
            if child.try_wait()?.is_some() {
                break;
            }
            if rx.recv_timeout(Duration::from_millis(200)).is_ok() {
                let _ = child.kill();
                let _ = child.wait();
                break;
            }
        }
        Ok(())
    }
}

fn trace_devices(pipe: impl Read + Send + 'static, profile: PathBuf) {
    thread::spawn(move || {
        let mut count = 0;
        for line in io::BufReader::new(pipe).lines().map_while(Result::ok) {
            if count < 40
                && [
                    "ggml_vulkan:",
                    "GPU name",
                    "backend devices",
                    "CPU backend",
                    "Initializing backend",
                    "SD_VK_DEVICE",
                    "No devices found",
                    "max-vram",
                    "total params memory size",
                ]
                .iter()
                .any(|needle| line.contains(needle))
            {
                count += 1;
                log(
                    &profile,
                    format!("FLUX {}", line.chars().take(400).collect::<String>()),
                );
            }
        }
    });
}

pub fn supervisor() -> Result<()> {
    let mut args = std::env::args_os().skip(2);
    let model = args.next().context("Missing model")?;
    let port = args
        .next()
        .context("Missing port")?
        .to_string_lossy()
        .parse::<u16>()?;
    let path = profile()?;
    LocalAi::new(&path, false).supervise(&model.to_string_lossy(), port, &path)
}

fn terminal(v: &Value) -> bool {
    matches!(
        v["status"].as_str(),
        Some("cancelled" | "failed" | "completed")
    )
}

struct Server {
    child: Option<Child>,
    port: u16,
    model: String,
    last: Instant,
    agent: ureq::Agent,
}
impl Server {
    fn running(&mut self) -> bool {
        self.child
            .as_mut()
            .is_none_or(|c| matches!(c.try_wait(), Ok(None)))
    }
    fn start(key: &str, fixture: Option<u16>, cancel: &Cancel) -> Result<Self> {
        let (port, child) = if let Some(port) = fixture {
            (port, None)
        } else {
            let port = TcpListener::bind("127.0.0.1:0")?.local_addr()?.port();
            let child = hidden(&std::env::current_exe()?)
                .args(["--local-engine", key, &port.to_string()])
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()?;
            (port, Some(child))
        };
        // Model traffic stays on loopback, independent of system proxies.
        let agent = ureq::Agent::config_builder()
            .proxy(None)
            .max_redirects(0)
            .timeout_global(Some(Duration::from_secs(8)))
            .timeout_connect(Some(Duration::from_secs(1)))
            .build()
            .into();
        let mut s = Self {
            port,
            child,
            model: key.into(),
            last: Instant::now(),
            agent,
        };
        loop {
            cancel.check()?;
            ensure!(s.running(), "The engine stopped.");
            ensure!(
                s.last.elapsed() < Duration::from_secs(180),
                "The engine did not start."
            );
            if s.ask("capabilities", None).is_ok() {
                return Ok(s);
            }
            wait(cancel, 300)?;
        }
    }
    fn ask(&self, route: &str, payload: Option<Value>) -> Result<Value> {
        let url = format!("http://127.0.0.1:{}/sdcpp/v1/{route}", self.port);
        let mut reply = if let Some(payload) = payload {
            self.agent.post(&url).send_json(payload)?
        } else {
            self.agent.get(&url).call()?
        };
        ensure!(
            reply.status().is_success(),
            "Local engine HTTP {}",
            reply.status()
        );
        Ok(reply
            .body_mut()
            .with_config()
            .limit(64 * 1024 * 1024)
            .read_json()?)
    }
    fn abort(&self, route: &str) -> bool {
        let start = Instant::now();
        if self
            .ask(&format!("{route}/cancel"), Some(json!({})))
            .is_err()
        {
            return false;
        }
        while start.elapsed() < Duration::from_secs(3) {
            match self.ask(route, None) {
                Ok(status) if terminal(&status) => return true,
                Ok(_) => thread::sleep(Duration::from_millis(150)),
                Err(_) => return false,
            }
        }
        false
    }
}
impl Drop for Server {
    fn drop(&mut self) {
        if let Some(child) = &mut self.child {
            drop(child.stdin.take());
            if !matches!(child.wait_timeout(Duration::from_secs(3)), Ok(Some(_))) {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}
