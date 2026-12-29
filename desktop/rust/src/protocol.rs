mod spans;

use crate::{
    Message,
    assets::{Assets, Reply, empty},
    files::{self, Files, Key},
    util::*,
};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{
    io,
    path::{Path, PathBuf},
    sync::Arc,
    thread,
};
use tao::{event_loop::EventLoopProxy, window::Window};
use wry::{
    RequestAsyncResponder,
    http::{Request, Response},
};

pub struct Studio {
    pub profile: PathBuf,
    pub assets: Assets,
    pub startup: crate::assets::Startup,
    pub upscale: crate::upscale::Upscale,
    pub local_ai: crate::local_ai::LocalAi,
    pub discord: crate::presence::Discord,
    pub photoshop: crate::photoshop::Photoshop,
    pub updates: crate::updates::Updates,
    pub files: Files,
    pub fonts: Arc<crate::fonts::Fonts>,
    uploads: crate::archive::Uploads,
    pages: Arc<crate::picture::Bands>,
    psd_sources: crate::psd::snapshot::Book,
    recovery: crate::recovery::Store,
    quick: crate::engine::QuickSelection,
    align: crate::engine::Aligner,
    pub credential: String,
    pub menu_key: String,
    pub proxy: EventLoopProxy<Message>,
    pub testing: bool,
}
impl Studio {
    // When WebKit terminates a renderer, none of its JS finalizers or
    // stream abort callbacks run. Drop those leases before restoring tabs.
    pub fn discard_page(&self) {
        self.startup.reset();
        self.files.cancel_all();
        self.uploads.clear();
        self.psd_sources.clear();
        self.recovery.reset();
        self.quick.clear();
        self.align.clear();
    }
    pub fn new(
        profile: PathBuf,
        proxy: EventLoopProxy<Message>,
        testing: bool,
    ) -> Result<Arc<Self>> {
        let files = Files::new(&profile);
        let updates = crate::updates::Updates::new(&profile, testing)?;
        let (assets, startup) = updates.choose();
        Ok(Arc::new(Self {
            startup,
            uploads: Default::default(),
            pages: Default::default(),
            psd_sources: Default::default(),
            recovery: crate::recovery::Store::new(&profile),
            quick: Default::default(),
            align: Default::default(),
            upscale: crate::upscale::Upscale::new(&profile),
            local_ai: crate::local_ai::LocalAi::new(&profile, testing),
            discord: crate::presence::Discord::new(&profile, testing),
            photoshop: crate::photoshop::Photoshop::new(&profile, testing),
            fonts: crate::fonts::Fonts::new(&profile, testing),
            profile,
            files,
            assets,
            updates,
            credential: token(),
            menu_key: token(),
            proxy,
            testing,
        }))
    }

    pub fn pick(&self, args: &Value) -> Result<Vec<PathBuf>> {
        let (send, recv) = crossbeam_channel::bounded(1);
        self.proxy
            .send_event(Message::Pick(args.clone(), send))
            .map_err(|_| anyhow::anyhow!("AbortError"))?;
        let paths = recv.recv()?;
        ensure!(!paths.is_empty(), "AbortError");
        Ok(paths)
    }

    fn call(&self, method: &str, args: &Value, bytes: Vec<u8>) -> Result<Output> {
        let body = bytes.as_slice();
        // A short body can leave the file size unchanged on an overwrite.
        // Reject it before changing the temporary file or recovery store.
        if matches!(
            method,
            "fs/write"
                | "zip/save"
                | "zip/append"
                | "recovery/put"
                | "recovery/commit"
                | "recovery/commit-many"
        ) {
            ensure!(
                args["length"].as_u64() == Some(body.len() as u64),
                "DataError"
            );
        }
        let result = match method {
            #[cfg(not(windows))]
            "sample" => json!(crate::sampler::pick(&self.proxy)?),
            #[cfg(not(windows))]
            name if name.starts_with("clipboard/") => {
                let op = crate::clipboard::Operation::parse(&name[10..], args, bytes)?;
                let (tx, rx) = crossbeam_channel::bounded(1);
                self.proxy
                    .send_event(Message::Clipboard(op, tx))
                    .map_err(|_| anyhow::anyhow!("AbortError"))?;
                return rx
                    .recv_timeout(std::time::Duration::from_secs(30))
                    .context("NotReadableError")?;
            }
            name if name.starts_with("preset/") => {
                return crate::presets::request(&self.files, &name[7..], args, body);
            }
            name if name.starts_with("recovery/") => {
                return self.recovery.request(&name[9..], args, body);
            }
            "dictionary" => {
                return Ok(Output::Bytes(crate::hyphens::load(
                    &self.assets,
                    args["language"].as_str().unwrap_or_default(),
                )?));
            }
            "layout" => {
                return Ok(Output::Bytes(crate::assets::unpack(include_bytes!(
                    concat!(env!("OUT_DIR"), "/layout.br")
                ))?));
            }
            "raster" => return Ok(Output::Bytes(raster(args["scalar"] == true)?)),
            // Transport alone, for the benchmarks.
            #[cfg(feature = "automation")]
            "test/bytes" => {
                let size = args["size"].as_u64().context("size")? as usize;
                return Ok(Output::Bytes(vec![7; size.min(1 << 28)]));
            }
            #[cfg(feature = "automation")]
            "test/sink" => json!(body.len()),
            "flow" => return crate::flow::inspect(&self.files, args),
            "decode/text-block" => crate::psd::text::read(args)?,
            "encode/text-block" => crate::psd::text::write(args)?,
            "decode/psd-text" => {
                let bytes = crate::psd::metadata::read(&self.files, args)?;
                if args["typed"] == true {
                    let tree = crate::psd::text::scan::parse(&bytes);
                    #[cfg(feature = "automation")]
                    if args["strict"] == true {
                        return Ok(Output::Json(tree?));
                    }
                    if let Ok(value) = tree {
                        return Ok(Output::Json(value));
                    }
                }
                return Ok(Output::Bytes(bytes));
            }
            "decode/psd" => {
                return Ok(Output::Bytes(crate::psd::decode(
                    &self.files,
                    &self.psd_sources,
                    args,
                )?));
            }
            "decode/page" => {
                return Ok(Output::Bytes(self.pages.request(
                    &self.files,
                    args,
                    bytes,
                )?));
            }
            "decode/picture" => {
                return Ok(Output::Bytes(crate::picture::read(
                    &self.files,
                    args,
                    body,
                )?));
            }
            "decode/psd-pin" => Value::String(self.psd_sources.pin(&self.files, args)?),
            "encode/psd-pin" => {
                let id = args["id"].as_str().context("InvalidStateError")?;
                let spans = self.psd_sources.spans(args)?;
                Value::from(self.files.pin_psd(id, spans)?)
            }
            "encode/psd-file" => {
                let id = args["id"].as_str().context("InvalidStateError")?;
                Value::from(self.files.assemble_psd(id, bytes)?)
            }
            "decode/psd-merged" => return Ok(Output::Bytes(self.psd_sources.merged(args)?)),
            "decode/psd-member" => {
                // Check the archive stamp, limits and member CRC before
                // granting access to the snapshot. Never pin the archive.
                let mut page = crate::archive::read(&self.files, args)?;
                let size = page.len();
                return Ok(match self.psd_sources.member(&mut page) {
                    Ok(bytes) => Output::Described(json!({"indexed":true,"size":size}), bytes),
                    Err(_) => Output::Bytes(page),
                });
            }
            "decode/psd-index" => {
                return Ok(Output::Bytes(self.psd_sources.begin(&self.files, args)?));
            }
            "decode/psd-range" => return Ok(Output::Bytes(self.psd_sources.range(args)?)),
            "decode/psd-release" => {
                self.psd_sources.release(args);
                Value::Null
            }
            "fs/open" => {
                let key = serde_json::from_value(args["key"].clone())?;
                let (info, bytes) = self.files.open(&key, args["known"].as_str())?;
                return Ok(Output::Described(info, bytes));
            }
            "fs/read" => {
                let key = serde_json::from_value(args["key"].clone())?;
                return Ok(Output::Bytes(self.files.read(
                    &key,
                    args["stamp"].as_str().context("NotReadableError")?,
                    args["offset"].as_u64().context("Invalid offset")?,
                    args["length"].as_u64().context("Invalid length")? as usize,
                )?));
            }
            op if op.starts_with("fs/") => self.files.request(&op[3..], args, body)?,
            "pick" => {
                let mode = args["mode"].as_str().context("TypeMismatchError")?;
                ensure!(
                    matches!(mode, "save" | "directory" | "open"),
                    "NotAllowedError"
                );
                let paths = self.pick(args)?;
                let handles = self.files.grant(
                    &paths,
                    mode != "directory" || args["write"] == true,
                    mode == "save",
                )?;
                if let Some(id) = args["id"].as_str().filter(|s| {
                    s.len() <= 64
                        && s.chars()
                            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
                }) {
                    let _ = write_json(
                        &self.profile.join("pickers").join(format!("{id}.json")),
                        &handles[0]["key"],
                    );
                }
                Value::Array(handles)
            }
            "read-image" => {
                if let Some(bytes) = args["file"]
                    .as_str()
                    .and_then(|path| files::read_image(Path::new(path)))
                {
                    return Ok(Output::Bytes(bytes));
                }
                Value::Null
            }
            op if op.starts_with("photoshop/") => self.photoshop.call(self, &op[10..], args)?,
            "discord/available" => json!(self.discord.available()),
            "updates/get" => json!(self.updates.automatic()),
            "updates/set" => json!(self.updates.set(self, args["on"] == true)?),
            "updates/check" => json!(self.updates.check(self)),
            name if name.starts_with("fonts/fixer/") => {
                return Ok(Output::Bytes(crate::fonts::fixer::run(&name[12..], body)?));
            }
            #[cfg(target_os = "macos")]
            "fonts/system" => {
                let name = args["name"].as_str().context("Missing font")?;
                return Ok(match crate::fonts::fixer::system::program(name) {
                    Ok(bytes) => Output::Bytes(bytes),
                    Err(_) => Output::Json(Value::Null),
                });
            }
            #[cfg(target_os = "macos")]
            "fonts/preview" => {
                use base64::{Engine as _, engine::general_purpose::STANDARD};
                if let Some(value) = args["slot"].as_u64() {
                    let glyphs = args["glyphs"]
                        .as_array()
                        .filter(|v| v.len() <= 512)
                        .context("Invalid glyphs")?;
                    let ids = glyphs
                        .iter()
                        .map(|n| n.as_u64().and_then(|v| u16::try_from(v).ok()))
                        .collect::<Option<Vec<_>>>()
                        .context("Invalid glyph")?;
                    return Ok(Output::Json(Value::String(STANDARD.encode(
                        crate::fonts::fixer::system::shapes(value as usize, &ids)?,
                    ))));
                }
                let name = args["name"].as_str().context("Missing fallback")?;
                // The first paste may precede the asynchronous catalogue read.
                // Keep one small layout program, even for an entire collection.
                if args.get("text").is_some()
                    && name.starts_with("PingFang")
                    && let Ok(program) = crate::fonts::fixer::system::program(name)
                {
                    return Ok(Output::Json(Value::String(STANDARD.encode(program))));
                }
                let bytes = match args.get("text") {
                    Some(text) => crate::fonts::fixer::preview::make(
                        name,
                        text.as_str().context("Missing characters")?,
                    )?,
                    None => crate::fonts::substitute(name)?,
                };
                Value::String(STANDARD.encode(&bytes))
            }
            "fonts/list" | "fonts/windows" | "fonts/recent" => {
                self.fonts.list(&method[6..], args["full"] == true)
            }
            "fonts/read" => {
                return Ok(match self.fonts.read(args) {
                    Ok(bytes) => Output::Bytes(bytes),
                    Err(_) => Output::Json(Value::Null),
                });
            }
            #[cfg(not(windows))]
            "fonts/glyphs" => {
                if !self.assets.bundled_fonts() {
                    return Ok(Output::Json(Value::Null));
                }
                use std::io::Read;
                let pack = include_bytes!(concat!(env!("OUT_DIR"), "/glyphs.br"));
                let mut out = Vec::with_capacity(1024 * 1024);
                brotli_decompressor::Decompressor::new(pack.as_slice(), 32 * 1024)
                    .take(4 * 1024 * 1024)
                    .read_to_end(&mut out)?;
                crate::fonts::append_accents(&mut out);
                return Ok(Output::Bytes(out));
            }
            "fonts/instance" => {
                return Ok(Output::Bytes(crate::fonts::instance(body, &args["axes"])?));
            }
            "fonts/install" => match self.fonts.install(body) {
                Ok(count) => {
                    let _ = self
                        .proxy
                        .send_event(Message::Emit("fonts-changed", Value::Null));
                    json!({"ok":true,"count":count})
                }
                Err(error) => json!({"ok":false,"message":error.to_string()}),
            },
            op if op.starts_with("upscale/") => {
                return self.upscale.call(self, &op[8..], args, bytes);
            }
            op if op.starts_with("local/") => {
                return self.local_ai.call(self, &op[6..], args, body);
            }
            op if op.starts_with("quick/") => return self.quick.call(&op[6..], args, bytes),
            op if op.starts_with("align/") => {
                return self.align.call(&op[6..], args, body, |percent| {
                    let _ = self.proxy.send_event(Message::Emit(
                        "align-progress",
                        json!({"job":args["job"],"percent":percent}),
                    ));
                });
            }
            "engine/patch" | "engine/inpaint" => {
                let (kernel, event) = if method == "engine/inpaint" {
                    (
                        crate::engine::inpaint as crate::engine::Kernel,
                        "inpaint-progress",
                    )
                } else {
                    (
                        crate::engine::patch as crate::engine::Kernel,
                        "patch-progress",
                    )
                };
                let id = args["id"].as_u64().context("id")?;
                let mut last = None;
                let output = kernel(args, body, &mut |progress| {
                    let now = std::time::Instant::now();
                    if last.is_none_or(|t| now.duration_since(t).as_millis() >= 80) {
                        last = Some(now);
                        let _ = self
                            .proxy
                            .send_event(Message::Emit(event, json!({"id":id,"progress":progress})));
                    }
                })?;
                return Ok(output.map_or(Output::Json(Value::Null), Output::Bytes));
            }
            "engine/copy-tone" => {
                let (w, h) = (
                    args["width"].as_u64().unwrap_or_default() as usize,
                    args["height"].as_u64().unwrap_or_default() as usize,
                );
                let left = args["left"].as_f64().unwrap_or_default();
                let top = args["top"].as_f64().unwrap_or_default();
                match typer_engine::inpaint::copy_tone(w, h, left, top, body) {
                    Some(t) => json!({"u":t.u,"v":t.v,"profile":t.profile,"pitch":t.pitch}),
                    None => Value::Null,
                }
            }
            "engine/filter" => return Ok(Output::Bytes(crate::engine::filter(args, bytes)?)),
            "tiff" => return Ok(Output::Bytes(crate::tiff::decode(&self.files, args, body)?)),
            "zip/package" => return crate::archive::package::request(&self.files, args, body),
            "zip/index" => crate::archive::index(&self.files, args)?,
            "zip/layout" => crate::archive::layout(&self.files, args)?,
            "zip/read" => return Ok(Output::Bytes(crate::archive::read(&self.files, args)?)),
            "zip/save" => crate::archive::save(&self.files, args, body)?,
            name if name.starts_with("zip/") => {
                self.uploads.handle(&self.files, &name[4..], args, body)?
            }
            "engine/ground" => {
                let sizes = serde_json::from_value(args["sizes"].clone())?;
                match typer_engine::align::ground::fit(body, sizes) {
                    Some(transform) => json!({"transform": transform}),
                    None => bail!("DataError"),
                }
            }
            "engine/tones" => {
                let (w, h) = (
                    args["width"].as_u64().unwrap_or_default() as usize,
                    args["height"].as_u64().unwrap_or_default() as usize,
                );
                let adjust = args["histogram"] == true;
                let stride = if adjust { 4 } else { 3 };
                if !bytes.len().is_multiple_of(stride) {
                    bail!("DataError");
                }
                let len = bytes.len() / stride;
                let mut input = bytes;
                let (picture, rest) = input.split_at_mut(len);
                let (page, tail) = rest.split_at(len);
                let (mask, hole) = tail.split_at(len);
                if adjust && !typer_engine::histogram::correct(picture, page, hole) {
                    bail!("DataError");
                }
                return Ok(
                    match typer_engine::tones::apply(
                        picture,
                        page,
                        mask,
                        w,
                        h,
                        args["tones"] == true,
                        args["gray"] == true,
                    ) {
                        Some(mut out) => {
                            if args["detail"] == true {
                                typer_engine::detail::restore(&mut out, page, mask, w, h);
                            }
                            Output::Bytes(out)
                        }
                        None => Output::Json(Value::Null),
                    },
                );
            }
            "encode/psd" => {
                use typer_engine::packbits::{Settings, Target, encode_owned};
                let target = match args["target"].as_str() {
                    Some("composite") => Target::Composite,
                    Some("layer") => Target::Layer,
                    Some("background") => Target::Background,
                    _ => bail!("DataError"),
                };
                let (w, h) = (
                    args["width"].as_u64().unwrap_or_default(),
                    args["height"].as_u64().unwrap_or_default(),
                );
                let settings = Settings {
                    large: args["large"] == true,
                    target,
                    gray: args["gray"] == true,
                    trim: args["trim"] == true,
                };
                let (w, h) = (w as usize, h as usize);
                let result = if args["channels"] == 1 {
                    typer_engine::packbits::opaque_gray(
                        w,
                        h,
                        &bytes,
                        settings,
                        args["shared"] == true,
                    )
                } else {
                    encode_owned(w, h, bytes, settings)
                };
                let data = result.context("DataError")?;
                let packet = if let Some(id) = args["writer"].as_str() {
                    self.files.hold_psd(id, data)?
                } else {
                    data
                };
                return Ok(Output::Bytes(packet));
            }
            "encode/png" => {
                return Ok(match crate::export::png(body) {
                    Some(bytes)
                        if bytes.len() < body.len()
                            || (self.testing && args["inspect"] == true) =>
                    {
                        Output::Bytes(bytes)
                    }
                    _ => Output::Json(Value::Null),
                });
            }
            "encode/canvas" => {
                let width = args["width"].as_u64().context("width")? as usize;
                let height = args["height"].as_u64().context("height")? as usize;
                let quality = args["quality"].as_u64().unwrap_or(92).clamp(1, 100) as u8;
                let out = if let Some(channels) = args["channels"].as_u64() {
                    ensure!(args["jpeg"] != true, "Unexpected JPEG components");
                    crate::export::from_planes(bytes, width, height, channels as usize)
                } else {
                    crate::export::from_canvas(bytes, width, height, args["jpeg"] == true, quality)
                };
                return Ok(out.map_or(Output::Json(Value::Null), Output::Bytes));
            }
            "encode/webp" => {
                let width = args["width"].as_u64().unwrap_or_default();
                let height = args["height"].as_u64().unwrap_or_default();
                ensure!(
                    (1..=16383).contains(&width)
                        && (1..=16383).contains(&height)
                        && width * height * 4 == body.len() as u64,
                    "Invalid image size"
                );
                let quality =
                    (args["quality"].as_f64().unwrap_or(0.92).clamp(0., 1.) * 100.) as f32;
                return crate::export::webp(body, width as u32, height as u32, quality)
                    .map(Output::Bytes);
            }
            "crashes" => {
                let path = self.profile.join("crashes.json");
                let crashes = read_json(&path).unwrap_or_else(|| json!([]));
                let _ = std::fs::remove_file(path);
                crashes
            }
            _ => bail!("NotSupportedError"),
        };
        Ok(Output::Json(result))
    }

    fn handle(&self, request: Request<Vec<u8>>) -> Reply {
        if !matches!(request.uri().host(), Some("app" | "typer.app")) {
            return empty(403);
        }
        let Some(method) = request.uri().path().strip_prefix("/__studio/") else {
            #[cfg(feature = "automation")]
            if self.testing
                && let Some(response) =
                    crate::automation::route(&self.profile, request.uri().path())
            {
                return response;
            }
            return self.assets.serve(&request, &self.startup);
        };
        if request.method() != "POST"
            || request
                .headers()
                .get("x-typer-session")
                .and_then(|v| v.to_str().ok())
                != Some(self.credential.as_str())
        {
            return empty(403);
        }
        let args: Result<Value, _> = match request.headers().get("x-typer-meta") {
            Some(header) => serde_json::from_slice(
                &percent_encoding::percent_decode(header.as_bytes()).collect::<Vec<_>>(),
            ),
            None => serde_json::from_slice(request.body()),
        };
        let Ok(args) = args else { return empty(400) };
        // Large responses are especially expensive to assemble in WebKitGTK.
        // Old bridges and the other platforms keep their raw byte contract.
        let compact = cfg!(target_os = "linux")
            && matches!(method, "fs/open" | "fs/read" | "zip/read")
            && request
                .headers()
                .get("x-typer-spans")
                .is_some_and(|v| v == "1");
        let response = Response::builder()
            .header("Cache-Control", "no-store")
            .header("X-Content-Type-Options", "nosniff");
        let method = method.to_owned();
        let mut about = None;
        let (status, mime, mut body) = match self.call(&method, &args, request.into_body()) {
            Ok(Output::Bytes(bytes)) => (200, "application/octet-stream", bytes),
            Ok(Output::Described(value, bytes)) => {
                about = Some(value.to_string());
                (200, "application/octet-stream", bytes)
            }
            Ok(Output::Json(value)) => {
                (200, "application/json", serde_json::to_vec(&value).unwrap())
            }
            Err(e) => {
                let message = e.to_string();
                let name = match e.downcast_ref::<io::Error>().map(|v| v.kind()) {
                    Some(io::ErrorKind::NotFound) => "NotFoundError",
                    Some(io::ErrorKind::PermissionDenied) => "NotAllowedError",
                    Some(io::ErrorKind::AlreadyExists) => "InvalidModificationError",
                    Some(io::ErrorKind::StorageFull) => "QuotaExceededError",
                    _ if message.ends_with("Error")
                        && message.chars().all(|c| c.is_ascii_alphabetic()) =>
                    {
                        &message
                    }
                    _ => "UnknownError",
                };
                if !matches!(name, "NotFoundError" | "AbortError") {
                    log(&self.profile, format!("{method}: {e:#}"));
                }
                (
                    400,
                    "application/json",
                    json!({"name":name,"message":message})
                        .to_string()
                        .into_bytes(),
                )
            }
        };
        let mime = if compact && mime == "application/octet-stream" && spans::pack(&mut body) {
            "application/x-typer-spans"
        } else {
            mime
        };
        // Any name of a file fits in ASCII once escaped.
        let response = match &about {
            Some(value) => response.header(
                "X-TypeR-About",
                percent_encoding::utf8_percent_encode(value, percent_encoding::NON_ALPHANUMERIC)
                    .to_string(),
            ),
            None => response,
        };
        response
            .status(status)
            .header("Content-Type", mime)
            .header("Content-Length", body.len())
            .body(body.into())
            .unwrap()
    }

    pub fn protocol(
        self: &Arc<Self>,
    ) -> impl Fn(&str, Request<Vec<u8>>, RequestAsyncResponder) + Send + Sync + 'static {
        // Keep disk access and decompression off the window queue. Bound the
        // backlog so a burst of large images cannot exhaust the machine.
        let (tx, rx) = crossbeam_channel::bounded::<(Request<Vec<u8>>, RequestAsyncResponder)>(256);
        let heavy = Arc::new(std::sync::atomic::AtomicBool::new(false));
        for i in 0..thread::available_parallelism().map_or(4, |c| c.get().clamp(2, 6)) {
            let state = self.clone();
            let rx = rx.clone();
            let heavy = heavy.clone();
            thread::Builder::new()
                .name(format!("studio-io-{i}"))
                .spawn(move || {
                    use crossbeam_channel::RecvTimeoutError::Timeout;
                    urgent();
                    use std::sync::atomic::Ordering::Relaxed;
                    // Overlap the first editor block with the webview's
                    // process launch. Later page loads use the same path
                    // on the first resource request after a reset.
                    if i == 0 {
                        state.startup.prepare(&state.assets);
                    }
                    let mut busy = false;
                    loop {
                        let next = if busy {
                            rx.recv_timeout(std::time::Duration::from_secs(2))
                        } else {
                            rx.recv().map_err(Into::into)
                        };
                        match next {
                            Ok((request, reply)) => {
                                let sent = request.body().len();
                                drained(|| {
                                    let answer = state.handle(request);
                                    // Compact replies can still own the allocation of an entire page.
                                    let allocation = match answer.body() {
                                        std::borrow::Cow::Owned(bytes) => bytes.capacity(),
                                        std::borrow::Cow::Borrowed(bytes) => bytes.len(),
                                    };
                                    if sent.max(allocation) >= 1024 * 1024 {
                                        heavy.store(true, Relaxed);
                                    }
                                    reply.respond(answer);
                                });
                                busy = true;
                            }
                            // Pages have been read or saved, and nothing
                            // else came. Keep none of their memory.
                            Err(Timeout) => {
                                busy = false;
                                if heavy.swap(false, Relaxed) {
                                    settle();
                                }
                            }
                            Err(_) => break,
                        }
                    }
                })
                .expect("I/O pool");
        }
        // A provisional outline is requested synchronously during a paste.
        // Never queue it behind a native picker or a slow document read.
        // Keep the worker lazy so other users pay no start-up cost.
        #[cfg(target_os = "macos")]
        let (fast, host) = (std::sync::OnceLock::new(), self.clone());
        move |_, request, reply| {
            #[cfg(target_os = "macos")]
            if request.uri().path() == "/__studio/fonts/preview" {
                let queue = fast.get_or_init(|| {
                    let (tx, rx) =
                        crossbeam_channel::bounded::<(Request<Vec<u8>>, RequestAsyncResponder)>(1);
                    let host = host.clone();
                    let _ = thread::Builder::new()
                        .name("studio-substitute".into())
                        .spawn(move || {
                            for (request, reply) in rx {
                                drained(|| reply.respond(host.handle(request)));
                            }
                        });
                    tx
                });
                if let Err(error) = queue.try_send((request, reply)) {
                    error.into_inner().1.respond(empty(503));
                }
                return;
            }
            if let Err(error) = tx.try_send((request, reply)) {
                error.into_inner().1.respond(empty(503));
            }
        }
    }

    pub fn dialog(&self, args: &Value, window: &Window, strings: &Value) -> Vec<PathBuf> {
        let mut dialog = rfd::FileDialog::new().set_parent(window);
        if args["photoshop"] == true {
            dialog = dialog.set_title(
                strings["locatePhotoshop"]
                    .as_str()
                    .unwrap_or("Locate Photoshop"),
            );
            #[cfg(target_os = "macos")]
            {
                dialog = dialog.set_directory("/Applications");
            }
            #[cfg(windows)]
            if let Some(path) = std::env::var_os("ProgramFiles") {
                dialog = dialog.set_directory(path);
            }
        }
        let previous = || {
            let id = args["id"].as_str()?;
            if !id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
            {
                return None;
            }
            read_json::<Key>(&self.profile.join("pickers").join(format!("{id}.json")))
        };
        let start = serde_json::from_value::<Key>(args["startIn"].clone())
            .ok()
            .or_else(previous)
            .as_ref()
            .and_then(|k| self.files.start_in(k))
            .or_else(|| match args["startIn"].as_str()? {
                "downloads" => dirs::download_dir(),
                "documents" => dirs::document_dir(),
                "desktop" => dirs::desktop_dir(),
                "pictures" => dirs::picture_dir(),
                _ => None,
            });
        if let Some(start) = start {
            dialog = dialog.set_directory(start);
        }
        if let Some(name) = args["suggestedName"].as_str().and_then(|s| leaf(s).ok()) {
            dialog = dialog.set_file_name(name);
        }
        if args["mode"] == "save" || args["excludeAcceptAllOption"] == true {
            for group in args["types"].as_array().into_iter().flatten() {
                let extensions: Vec<_> = group["accept"]
                    .as_object()
                    .into_iter()
                    .flat_map(|m| m.values())
                    .flat_map(|list| list.as_array().into_iter().flatten())
                    .filter_map(Value::as_str)
                    .map(|s| s.trim_start_matches('.'))
                    .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric()))
                    .collect();
                if !extensions.is_empty() {
                    dialog = dialog.add_filter(
                        group["description"].as_str().unwrap_or("TypeR Studio"),
                        &extensions,
                    );
                }
            }
        }
        match args["mode"].as_str() {
            Some("directory") => dialog.pick_folder().into_iter().collect(),
            Some("save") => dialog.save_file().into_iter().collect(),
            _ if args["multiple"] == true => dialog.pick_files().unwrap_or_default(),
            _ => dialog.pick_file().into_iter().collect(),
        }
    }
}

pub enum Output {
    Json(Value),
    Bytes(Vec<u8>),
    /// Bytes with their description, in a header.
    Described(Value, Vec<u8>),
}
fn raster(scalar: bool) -> Result<Vec<u8>> {
    use std::io::Read;
    #[cfg(feature = "automation")]
    if let Some(file) = std::env::var_os("TYPER_TEST_RASTER").filter(|_| !scalar) {
        return Ok(std::fs::read(file)?);
    }
    let pack = include_bytes!(concat!(env!("OUT_DIR"), "/kernels.br"));
    let first = u32::from_le_bytes(pack[..4].try_into()?) as usize;
    let second = u32::from_le_bytes(pack[4..8].try_into()?) as usize;
    let mut stream = brotli_decompressor::Decompressor::new(&pack[8..], 32 * 1024);
    if scalar {
        ensure!(
            std::io::copy(
                &mut stream.by_ref().take(first as u64),
                &mut std::io::sink()
            )? == first as u64,
            "Incomplete SIMD module"
        );
    }
    let mut code = vec![0; if scalar { second } else { first }];
    stream.read_exact(&mut code)?;
    Ok(code)
}

#[test]
fn raster_variants_round_trip() {
    let fast = raster(false).unwrap();
    let scalar = raster(true).unwrap();
    assert_eq!(
        fast,
        include_bytes!(concat!(env!("OUT_DIR"), "/raster.wasm")).as_slice()
    );
    assert_eq!(
        scalar,
        include_bytes!(concat!(env!("OUT_DIR"), "/raster-scalar.wasm")).as_slice()
    );
    assert_ne!(fast.len(), scalar.len());
}
