// Only entries in the embedded index or an authenticated manifest are routable.
// Bytes remain compressed in the executable until a document requests them.
use crate::util::{ext, leaf};
use anyhow::{Context, Result, ensure};
use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    borrow::Cow,
    collections::BTreeMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
};
use wry::http::{Request, Response};

const PACK: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/assets.brpack"));
const INDEX: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/index.br"));
static SEED: std::sync::LazyLock<Assets> = std::sync::LazyLock::new(Assets::embedded);
const HEAD: &str = r#"<head>
  <script src="desktop.js"></script>
  <link rel="stylesheet" href="desktop.css">"#;
pub type Body = Cow<'static, [u8]>;
pub type Reply = Response<Body>;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Asset {
    pub sha256: String,
    pub size: usize,
    #[serde(default)]
    offset: usize,
    #[serde(default)]
    stored: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    skip: Option<usize>,
    // Embedded translations share a table of literal keys. The first
    // three fields describe its pack offset, stored and decoded bytes.
    // The fourth is the length of this file without those keys.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    splice: Option<[usize; 4]>,
}
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub id: String,
    pub built_at: u64,
    pub min_shell: String,
    pub files: BTreeMap<String, Asset>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    startup: Vec<String>,
}

pub struct Assets {
    pub info: Manifest,
    pub folder: Option<PathBuf>,
}

// Keep each URL, MIME type and validator. Only the first request needs
// the prepared copy. After ready the map stays empty until a page reload.
#[derive(Default)]
pub struct Startup {
    built_in: std::sync::Mutex<Option<BTreeMap<String, Vec<u8>>>>,
    checked: std::sync::Mutex<BTreeMap<String, Vec<u8>>>,
}
impl Startup {
    pub fn clear(&self) {
        self.checked.lock().unwrap().clear();
        *self.built_in.lock().unwrap() = Some(BTreeMap::new());
    }
    pub fn reset(&self) {
        self.checked.lock().unwrap().clear();
        *self.built_in.lock().unwrap() = None;
    }
    fn take(&self, assets: &Assets, file: &str) -> Option<Vec<u8>> {
        if assets.folder.is_some()
            && let Some(data) = self.checked.lock().unwrap().remove(file)
        {
            return Some(data);
        }
        let mut batch = self.built_in.lock().unwrap();
        batch
            .get_or_insert_with(|| assets.startup_files().unwrap_or_default())
            .remove(file)
    }
    pub fn prepare(&self, assets: &Assets) {
        let mut batch = self.built_in.lock().unwrap();
        batch.get_or_insert_with(|| assets.startup_files().unwrap_or_default());
    }
}

pub fn valid_path(path: &str) -> bool {
    path.split('/')
        .all(|name| leaf(name).is_ok() && !name.contains(':'))
        && (path == "i18n.js"
            || ["web/", "assets/brand/", "assets/fonts/", "images/"]
                .iter()
                .any(|base| path.starts_with(base)))
}

pub fn notices() -> std::io::Result<String> {
    let encoded = include_bytes!(concat!(env!("OUT_DIR"), "/licenses.br"));
    let mut output = String::new();
    brotli_decompressor::Decompressor::new(encoded.as_slice(), 32 * 1024)
        .take(8 * 1024 * 1024)
        .read_to_string(&mut output)?;
    Ok(output)
}

pub fn check_bytes(entry: &Asset, bytes: &[u8]) -> Result<()> {
    ensure!(
        bytes.len() == entry.size && format!("{:x}", Sha256::digest(bytes)) == entry.sha256,
        "Content hash mismatch"
    );
    Ok(())
}

impl Assets {
    pub fn embedded() -> Self {
        Self {
            info: serde_json::from_slice(&unpack(INDEX).expect("unpack index"))
                .expect("pack index"),
            folder: None,
        }
    }
    #[cfg(not(windows))]
    pub fn bundled_fonts(&self) -> bool {
        self.folder.is_none()
            || SEED
                .info
                .files
                .iter()
                .filter(|(k, _)| k.starts_with("assets/fonts/"))
                .all(|(k, v)| self.matches(k, v))
    }
    pub const SESSION: &str = "web/session.js";
    fn has_reader(bytes: &[u8]) -> bool {
        const CAPABILITY: &[u8] = b".recoveryV1";
        bytes
            .windows(CAPABILITY.len())
            .any(|part| part == CAPABILITY)
    }
    pub fn supports_recovery(&self) -> Result<bool> {
        let Some(entry) = self.info.files.get(Self::SESSION) else {
            return Ok(false);
        };
        if SEED.matches(Self::SESSION, entry) {
            return Ok(true);
        }
        Ok(Self::has_reader(&self.read(Self::SESSION)?))
    }

    // A confirmed overlay may have lost a script since the last launch.
    // Check changed boot resources before creating the window. Hand those
    // exact bytes to the first requests, within a bounded staging budget.
    // Everything else still goes through read() on demand.
    pub fn checked_startup(&self) -> Result<Startup> {
        let mut startup = Startup::default();
        let mut budget = 8 * 1024 * 1024;
        let mut check = |file: &str| -> Result<()> {
            let Some(entry) = self.info.files.get(file) else {
                // A newer site can retire or rename a script. Only the
                // entry point and the recovery reader must still exist.
                ensure!(
                    file != "web/index.html" && file != Self::SESSION,
                    "Missing startup resource"
                );
                return Ok(());
            };
            if SEED.matches(file, entry) {
                return Ok(());
            }
            let bytes = self.read(file)?;
            if file == Self::SESSION {
                ensure!(Self::has_reader(&bytes), "Incompatible session reader");
            }
            if bytes.len() <= budget {
                budget -= bytes.len();
                startup
                    .checked
                    .get_mut()
                    .unwrap()
                    .insert(file.to_owned(), bytes.into_owned());
            }
            Ok(())
        };
        check("web/index.html")?;
        check(Self::SESSION)?;
        for file in &SEED.info.startup {
            if file != Self::SESSION {
                check(file)?;
            }
        }
        Ok(startup)
    }
    pub fn matches(&self, file: &str, entry: &Asset) -> bool {
        self.info
            .files
            .get(file)
            .is_some_and(|meta| meta.size == entry.size && meta.sha256 == entry.sha256)
    }
    pub fn read(&self, file: &str) -> Result<Body> {
        let meta = self.info.files.get(file).context("Unknown resource")?;
        if let Some(root) = &self.folder {
            ensure!(valid_path(file), "Invalid resource");
            if SEED.matches(file, meta) {
                return SEED.read(file);
            }
            let path = root.join(file);
            ensure!(
                path.canonicalize()?.starts_with(root)
                    && path.metadata()?.len() == meta.size as u64,
                "Invalid file"
            );
            let bytes = fs::read(path)?;
            check_bytes(meta, &bytes)?;
            return Ok(Cow::Owned(bytes));
        }
        let bytes = PACK
            .get(meta.offset..meta.offset + meta.stored)
            .context("Invalid pack")?;
        let Some(skip) = meta.skip else {
            ensure!(meta.size == bytes.len(), "Invalid asset range");
            return Ok(Cow::Borrowed(bytes));
        };
        let mut stream = brotli_decompressor::Decompressor::new(bytes, 32 * 1024);
        if skip > 0 {
            let count =
                std::io::copy(&mut stream.by_ref().take(skip as u64), &mut std::io::sink())?;
            ensure!(count == skip as u64, "Truncated block");
        }
        let Some([at, stored, size, len]) = meta.splice else {
            return Ok(Cow::Owned(crate::util::read_bytes(stream, meta.size)?));
        };
        ensure!(
            len <= meta.size && size <= meta.size,
            "Invalid locale length"
        );
        let bytes = PACK
            .get(at..)
            .and_then(|b| b.get(..stored))
            .context("Invalid locale table")?;
        let keys = crate::util::read_bytes(
            brotli_decompressor::Decompressor::new(bytes, 32 * 1024),
            size,
        )?;
        let values = crate::util::read_bytes(stream, len)?;
        Ok(Cow::Owned(weave_locale(&keys, &values, meta.size)?))
    }

    fn startup_files(&self) -> Result<BTreeMap<String, Vec<u8>>> {
        let seed = if self.folder.is_some() { &*SEED } else { self };
        let mut files = BTreeMap::new();
        let mut cursor = 0;
        let mut stream = None;
        let mut range = None;
        for file in &seed.info.startup {
            let meta = seed.info.files.get(file).context("Unknown startup file")?;
            let Some(skip) = meta.skip else { continue };
            // Never serve bundled bytes for a newer signed asset.
            if !self.matches(file, meta) {
                continue;
            }
            if range != Some((meta.offset, meta.stored)) {
                let bytes = PACK
                    .get(meta.offset..meta.offset + meta.stored)
                    .context("Invalid startup block")?;
                stream = Some(brotli_decompressor::Decompressor::new(bytes, 32 * 1024));
                cursor = 0;
                range = Some((meta.offset, meta.stored));
            }
            ensure!(skip >= cursor, "Invalid startup order");
            let reader = stream.as_mut().context("Missing startup block")?;
            let gap = skip - cursor;
            if gap != 0 {
                ensure!(
                    std::io::copy(&mut reader.by_ref().take(gap as u64), &mut std::io::sink())?
                        == gap as u64,
                    "Truncated startup block"
                );
            }
            let mut out = Vec::with_capacity(meta.size);
            reader
                .by_ref()
                .take(meta.size as u64)
                .read_to_end(&mut out)?;
            ensure!(out.len() == meta.size, "Truncated startup file");
            files.insert(file.clone(), out);
            cursor = skip + meta.size;
        }
        Ok(files)
    }
    pub fn serve(&self, req: &Request<Vec<u8>>, startup: &Startup) -> Reply {
        if !matches!(req.method().as_str(), "GET" | "HEAD") {
            return empty(405);
        }
        let Ok(path) = percent_decode_str(req.uri().path()).decode_utf8() else {
            return empty(400);
        };
        let mut file = path.strip_prefix('/').unwrap_or(&path).to_string();
        if file.ends_with('/') {
            file.push_str("index.html");
        }
        if !valid_path(&file) {
            return empty(403);
        }
        if !self.info.files.contains_key(&file) {
            return empty(404);
        }
        let tag = format!("\"{}-{}\"", self.info.id, env!("CARGO_PKG_VERSION"));
        let headers = req.headers();
        let response = Response::builder()
            .header("Content-Type", mime(Path::new(&file)))
            .header("Accept-Ranges", "bytes")
            .header("Cache-Control", "no-cache")
            .header("X-Content-Type-Options", "nosniff")
            .header("ETag", &tag);
        if !headers.contains_key("range") && headers.get("if-none-match").is_some_and(|s| s == &tag)
        {
            return response.status(304).body(Vec::new().into()).unwrap();
        }
        let prepared = startup.take(self, &file);
        let Ok(mut data) = prepared.map_or_else(|| self.read(&file), |data| Ok(Cow::Owned(data)))
        else {
            return empty(404);
        };
        // An automation build can try the site's sources without relinking.
        #[cfg(feature = "automation")]
        if let Some(root) = std::env::var_os("TYPER_TEST_SITE")
            && let Ok(bytes) = fs::read(Path::new(&root).join(&file))
        {
            data = bytes.into();
        }
        if file == "web/vendor/ag-psd.js" && req.uri().query() == Some("typer-rust=1") {
            data = psd_writer(data);
        }
        // A cloned Blob has the prototype of the receiving worker.
        // Append after its own script to preserve strict mode and line numbers.
        #[cfg(not(windows))]
        if file.starts_with("web/") && file.ends_with("-worker.js") {
            data.to_mut().extend_from_slice(b"\n");
            data.to_mut()
                .extend_from_slice(include_bytes!("../bridge/large.js"));
        }
        if file == "web/index.html" {
            data = String::from_utf8_lossy(&data)
                .replacen("<head>", HEAD, 1)
                .into_bytes()
                .into();
        }
        let length = data.len();
        let response = if let Some(range) = headers.get("range") {
            let Some((start, end)) = range.to_str().ok().and_then(|r| byte_range(r, length)) else {
                return response
                    .status(416)
                    .header("Content-Range", format!("bytes */{length}"))
                    .body(Vec::new().into())
                    .unwrap();
            };
            data = match data {
                Cow::Borrowed(bytes) => Cow::Borrowed(&bytes[start..=end]),
                Cow::Owned(bytes) => Cow::Owned(bytes[start..=end].to_vec()),
            };
            response
                .status(206)
                .header("Content-Range", format!("bytes {start}-{end}/{length}"))
        } else {
            response.status(200)
        };
        response
            .header("Content-Length", data.len())
            .body(if req.method() == "HEAD" {
                Vec::new().into()
            } else {
                data
            })
            .unwrap()
    }
}

// The text before the first key can include a BOM or any file header.
// Each remaining segment starts immediately after a shared literal.
fn weave_locale(keys: &[u8], values: &[u8], size: usize) -> Result<Vec<u8>> {
    ensure!(values.len() <= size, "Invalid locale length");
    let mut parts = values.split(|&v| v == 0);
    let mut out = Vec::with_capacity(size);
    out.extend_from_slice(parts.next().unwrap_or_default());
    for key in keys.split(|&v| v == 0) {
        let text = parts.next().context("Missing locale value")?;
        ensure!(
            !key.is_empty() && key.len() + text.len() <= size - out.len(),
            "Invalid locale length"
        );
        out.extend_from_slice(key);
        out.extend_from_slice(text);
    }
    ensure!(
        parts.next().is_none() && out.len() == size,
        "Invalid locale data"
    );
    Ok(out)
}

fn byte_range(request: &str, len: usize) -> Option<(usize, usize)> {
    let (a, b) = request.trim().strip_prefix("bytes=")?.split_once('-')?;
    let last = len.checked_sub(1)?;
    let (start, end) = if a.is_empty() {
        (len.saturating_sub(b.parse().ok()?), last)
    } else {
        (
            a.parse().ok()?,
            if b.is_empty() {
                last
            } else {
                last.min(b.parse().ok()?)
            },
        )
    };
    (start <= end).then_some((start, end))
}

// The bundled reader accepts raw layer channels but its writer always
// re-encodes the composite. Allow an already packed composite for this exact
// build, only inside the PSD worker. Leave the distributed JS, the main
// thread, and any newly downloaded revision of the library untouched.
fn psd_writer(original: Body) -> Body {
    const VENDOR: &str = "10ae01caf2b4d37dd2e205940b050078477546e25e948b5e19014265981fe83b";
    if format!("{:x}", Sha256::digest(&original)) != VENDOR {
        return original;
    }
    let Ok(source) = std::str::from_utf8(&original) else {
        return original;
    };
    let mut patched=source
        .replacen("const w=!!h&&i&&(0,oe.hasAlpha)(h);","const w=I.typerComposite?.alpha??(!!h&&i&&(0,oe.hasAlpha)(h));",1)
        .replacen("f.tempBuffer=void 0,ce===3&&e===8&&(!h||fe(h))){G(f,1);",
            "f.tempBuffer=void 0,I.typerComposite){G(f,1);ve(f,I.typerComposite.data)}else if(ce===3&&e===8&&(!h||fe(h))){G(f,1);",1);
    patched.push_str("\n;self.agPsd.typerComposite=true;");
    patched.into_bytes().into()
}

pub fn empty(status: u16) -> Reply {
    Response::builder()
        .status(status)
        .body(Vec::new().into())
        .unwrap()
}

pub fn mime(name: &Path) -> &'static str {
    match ext(name).as_str() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "txt" | "properties" => "text/plain; charset=utf-8",
        "webmanifest" => "application/manifest+json",
        "wasm" => "application/wasm",
        "png" => "image/png",
        "webp" => "image/webp",
        "jpg" | "jpeg" => "image/jpeg",
        "tif" | "tiff" => "image/tiff",
        "ico" => "image/x-icon",
        "gif" => "image/gif",
        "mp4" => "video/mp4",
        "svg" => "image/svg+xml",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "ttc" | "otc" => "font/collection",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "psd" | "psb" => "image/vnd.adobe.photoshop",
        "zip" => "application/zip",
        "rar" => "application/vnd.rar",
        "idml" => "application/vnd.adobe.indesign-idml-package",
        "indd" | "indt" => "application/x-indesign",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn notices_include_native_and_webassembly_components() {
        let text = notices().unwrap();
        for name in [
            "rar-reader ",
            "harfrust ",
            "mozjpeg-sys ",
            "wry ",
            "libdeflate-sys ",
        ] {
            assert!(text.contains(name), "{name}");
        }
        assert!(text.contains("Independent JPEG Group"));
        assert!(!text.contains(env!("CARGO_MANIFEST_DIR")));
    }
    #[test]
    fn embedded_copy_is_lossless() {
        let assets = Assets::embedded();
        for (file, meta) in &assets.info.files {
            assert!(valid_path(file), "{file}");
            check_bytes(meta, &assets.read(file).unwrap()).unwrap();
        }
    }
    #[test]
    fn packed_locales_keep_their_bytes_and_can_be_reused_by_a_cached_update() {
        let mut update = Assets::embedded();
        let root = tempfile::tempdir().unwrap();
        update.folder = Some(root.path().canonicalize().unwrap());
        for file in [
            "web/strings/fr.js",
            "web/strings/ja.js",
            "web/panel/locale/messages.properties",
        ] {
            let meta = update.info.files.get_mut(file).unwrap();
            assert!(meta.splice.take().is_some(), "{file}");
            meta.offset = 0;
            meta.stored = 0;
            meta.skip = None;
            check_bytes(&update.info.files[file], &update.read(file).unwrap()).unwrap();
        }
        let path = "web/strings/fr.js";
        let changed = b"updated translation";
        let file = root.path().join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, changed).unwrap();
        let meta = update.info.files.get_mut(path).unwrap();
        meta.size = changed.len();
        meta.sha256 = format!("{:x}", Sha256::digest(changed));
        assert_eq!(&*update.read(path).unwrap(), changed);
        assert!(weave_locale(b"a\0b", b"\0a", 3).is_err());
        assert!(weave_locale(b"a", b"\0\0", 1).is_err());
        assert!(weave_locale(b"a", b"\0extra", 1).is_err());
    }
    #[test]
    fn startup_serves_each_original_once_and_skips_changed_or_deleted_files() {
        let mut assets = Assets::embedded();
        let startup = Startup::default();
        let original = assets.startup_files().unwrap();
        assert!(original.contains_key("web/app.js"));
        assert!(original.contains_key("web/photoshop.js"));
        for (file, bytes) in &original {
            check_bytes(&assets.info.files[file], bytes).unwrap();
        }
        // A manifest downloaded later doesn't contain build-only offsets.
        let root = tempfile::tempdir().unwrap();
        let changed = "web/photoshop.js";
        let removed = "web/fonts.js";
        assets.folder = Some(root.path().canonicalize().unwrap());
        assets.info.startup.clear();
        assets.info.files.remove(removed).unwrap();
        let data = b"updated editor";
        let meta = assets.info.files.get_mut(changed).unwrap();
        meta.sha256 = format!("{:x}", Sha256::digest(data));
        meta.size = data.len();
        std::fs::create_dir(root.path().join("web")).unwrap();
        std::fs::write(root.path().join(changed), data).unwrap();
        startup.prepare(&assets);
        assert!(startup.take(&assets, changed).is_none());
        assert!(startup.take(&assets, removed).is_none());
        let see = |name: &str| {
            assets.serve(
                &Request::get(format!("/{name}")).body(Vec::new()).unwrap(),
                &startup,
            )
        };
        assert_eq!(see(removed).status(), 404);
        assert_eq!(see(changed).body().as_ref(), data);
        for file in original
            .keys()
            .filter(|file| file.as_str() != changed && file.as_str() != removed)
        {
            assert_eq!(startup.take(&assets, file).as_ref(), Some(&original[file]));
            assert!(startup.take(&assets, file).is_none());
        }
        // Recovery can reload a renderer after its first one has gone.
        startup.reset();
        assert_eq!(see("web/app.js").body().as_ref(), original["web/app.js"]);
        startup.clear();
        assert!(startup.take(&assets, "web/desktop.js").is_none());
        // A boot check captures the exact validated bytes for the first
        // request. Later reads cannot reuse them or accept a modified file.
        let first = assets.checked_startup().unwrap();
        std::fs::write(root.path().join(changed), b"invalid editor").unwrap();
        assert_eq!(
            first.take(&assets, changed).as_deref(),
            Some(data.as_slice())
        );
        assert!(first.take(&assets, changed).is_none());
        assert!(assets.read(changed).is_err());
        assert!(assets.checked_startup().is_err());
        std::fs::write(root.path().join(changed), data).unwrap();
        let cleared = assets.checked_startup().unwrap();
        cleared.clear();
        assert!(cleared.take(&assets, changed).is_none());
        let reset = assets.checked_startup().unwrap();
        reset.reset();
        assert!(reset.take(&assets, changed).is_none());
        assert_eq!(
            see("web/desktop.js").body().as_ref(),
            original["web/desktop.js"]
        );
    }
    #[test]
    fn embedded_demos_answer_byte_ranges_from_the_original_file() {
        let assets = Assets::embedded();
        let startup = Startup::default();
        startup.clear();
        let mut count = 0;
        for (name, meta) in &assets.info.files {
            if !name.ends_with(".mp4") {
                continue;
            }
            count += 1;
            let file = assets.read(name).unwrap();
            // The player seeks in short ranges. Avoid decoding the whole
            // video again for every read.
            assert!(matches!(file, Cow::Borrowed(_)), "{name}");
            check_bytes(meta, &file).unwrap();
            let size = file.len();
            assert!(size > 64);
            for (method, range, start, end) in [
                ("GET", "bytes=0-1", 0, 2),
                ("GET", "bytes=-43", size - 43, size),
                ("HEAD", "bytes=11-53", 11, 54),
            ] {
                let request = Request::builder()
                    .method(method)
                    .uri(format!("/{name}"))
                    .header("Range", range)
                    .body(Vec::new())
                    .unwrap();
                let reply = assets.serve(&request, &startup);
                assert_eq!(reply.status(), 206);
                assert_eq!(
                    reply.headers()["Content-Range"],
                    format!("bytes {start}-{}/{size}", end - 1)
                );
                assert_eq!(reply.headers()["Content-Length"], (end - start).to_string());
                assert_eq!(reply.headers()["Content-Type"], "video/mp4");
                if method == "HEAD" {
                    assert!(reply.body().is_empty());
                } else {
                    assert_eq!(reply.body().as_ref(), &file[start..end]);
                }
            }
        }
        assert!(count > 0);
    }
    #[test]
    fn range_and_traversal() {
        let assets = Assets::embedded();
        let startup = Startup::default();
        let send = |name: &str, range: &str| {
            assets.serve(
                &Request::get(name)
                    .header("range", range)
                    .body(Vec::new())
                    .unwrap(),
                &startup,
            )
        };
        let bytes = assets.read("web/app.js").unwrap();
        assert_eq!(
            &**send("/web/app.js", "bytes=17000-17499").body(),
            &bytes[17000..17500]
        );
        assert_eq!(
            &**send("/web/app.js", "bytes=-3").body(),
            &bytes[bytes.len() - 3..]
        );
        assert_eq!(send("/web/app.js", "bytes=9-3").status(), 416);
        assert_eq!(send("/web/app.js", "bytes=-0").status(), 416);
        assert_eq!(send("/web/%2e%2e/i18n.js", "bytes=0-").status(), 403);
        assert_eq!(send("/web/%5c..%2fi18n.js", "bytes=0-").status(), 403);
        assert_eq!(send("/web/unknown", "bytes=0-").status(), 404);
    }
}
/// Read an immutable build-time resource. The prefix is also the exact
/// allocation size, so this never grows a partial buffer during startup.
pub fn unpack(data: &[u8]) -> Result<Vec<u8>> {
    let (size, body) = data.split_at_checked(4).context("Resource is missing")?;
    let size = u32::from_le_bytes(size.try_into()?) as usize;
    ensure!(size <= 8 * 1024 * 1024, "Unexpected resource size");
    let mut output = vec![0; size];
    let mut stream = brotli_decompressor::Decompressor::new(body, 32 * 1024);
    stream.read_exact(&mut output)?;
    ensure!(stream.read(&mut [0])? == 0, "Unexpected trailing data");
    Ok(output)
}

#[test]
fn packed_resources_match_their_inputs() {
    macro_rules! same {
        ($name:literal,$original:literal) => {
            assert_eq!(
                unpack(include_bytes!(concat!(env!("OUT_DIR"), "/", $name))).unwrap(),
                include_bytes!(concat!(env!("OUT_DIR"), "/", $original)).as_slice()
            )
        };
    }
    same!(
        "layout.br",
        "wasm/wasm32-unknown-unknown/production/typer_layout.wasm"
    );
    same!("firefly.br", "firefly.js");
    same!("gemini.br", "gemini.js");
    same!("index.br", "assets.json");
    let script =
        String::from_utf8(unpack(include_bytes!(concat!(env!("OUT_DIR"), "/editor.br"))).unwrap())
            .unwrap();
    assert!(script.contains(include_str!("../bridge/runtime.js")));
    assert!(script.contains(include_str!("../bridge/fonts.js")));
    assert!(script.contains(include_str!("../bridge/photoshop.js")));
    assert_eq!(
        script.contains(include_str!("../bridge/layers.js")),
        cfg!(target_os = "macos")
    );
    assert_eq!(
        script.contains(include_str!("../bridge/layers-cpu.js")),
        cfg!(target_os = "linux")
    );
    assert_eq!(
        script.contains(include_str!("../bridge/clipboard.js")),
        cfg!(not(windows))
    );
    for inner in [
        include_str!("../bridge/automation.js"),
        include_str!("../bridge/provider.js"),
        include_str!("../bridge/panel.js"),
    ] {
        assert!(!script.contains(inner));
    }
    let valid = include_bytes!(concat!(env!("OUT_DIR"), "/layout.br"));
    for length in [0, 1, 2, 3, 4, 5, 8, 128, valid.len() / 2] {
        assert!(unpack(&valid[..length]).is_err());
    }
    for n in [0, 1, 8, 10_000_000, u32::MAX] {
        let mut malformed = valid.to_vec();
        malformed[..4].copy_from_slice(&n.to_le_bytes());
        assert!(unpack(&malformed).is_err());
    }
}
