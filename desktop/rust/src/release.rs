//! Native updates use a signed, platform-specific manifest. Neither an URL,
//! an installation path nor a command line comes from the network. A web
//! content update can never be interpreted as a native update.
use crate::{Message, protocol::Studio, updates::verified};
use anyhow::{Context, Result, ensure};
use ed25519_dalek::VerifyingKey;
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};

#[cfg(target_os = "linux")]
pub(crate) mod linux;

const FEED: &str = "https://github.com/ScanR/TypeR-Studio/releases/latest/download";
const MAX: u64 = 128 << 20;
const KIND: &str = "TypeR Studio Rust installer v1";
#[cfg(target_os = "macos")]
const APP: &str = "TypeR Studio Rust.app";

fn platform() -> String {
    let os = if cfg!(target_os = "macos") {
        "mac"
    } else if cfg!(windows) {
        "win"
    } else {
        "linux"
    };
    let cpu = if cfg!(target_arch = "aarch64") {
        "arm64"
    } else if cfg!(target_arch = "x86_64") {
        "x64"
    } else {
        std::env::consts::ARCH
    };
    format!("{os}-{cpu}")
}
fn name(extension: &str) -> String {
    format!("TypeR-Studio-Rust-{}.{extension}", platform())
}
fn file(image: bool) -> String {
    name(if image {
        "AppImage"
    } else if cfg!(target_os = "macos") {
        "zip"
    } else if cfg!(windows) {
        "exe"
    } else {
        "bin"
    })
}
fn version(text: &str) -> Result<[u32; 3]> {
    let mut parts = text.split('.');
    let mut result = [0; 3];
    for part in &mut result {
        let token = parts.next().context("Incomplete version")?;
        ensure!(token.bytes().all(|c| c.is_ascii_digit()), "Invalid version");
        *part = token.parse()?;
        ensure!(part.to_string() == token, "Noncanonical version");
    }
    ensure!(parts.next().is_none(), "Expected release version");
    Ok(result)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    kind: String,
    target: String,
    version: String,
    size: u64,
    sha256: String,
}
impl Manifest {
    fn newer(&self, image: bool) -> Result<bool> {
        let expected = if image {
            format!("{}-appimage", platform())
        } else {
            platform()
        };
        ensure!(
            self.kind == KIND && self.target == expected,
            "Wrong product or platform"
        );
        ensure!(
            (1..=MAX).contains(&self.size)
                && self.sha256.len() == 64
                && self.sha256.bytes().all(|c| c.is_ascii_hexdigit()),
            "Invalid installer metadata"
        );
        Ok(version(&self.version)? > version(env!("CARGO_PKG_VERSION"))?)
    }
}

struct Pending {
    directory: tempfile::TempDir,
    target: PathBuf,
    manifest: Manifest,
}

pub struct Native {
    installed: Option<PathBuf>,
    image: bool,
    #[cfg(target_os = "linux")]
    original: Option<fs::Metadata>,
    feed: String,
    ready: Mutex<Option<Pending>>,
    pub installer: Option<String>,
}
fn installed() -> Option<PathBuf> {
    if cfg!(debug_assertions) {
        return None;
    }
    let exe = std::env::current_exe().ok()?.canonicalize().ok()?;
    #[cfg(target_os = "macos")]
    {
        let bundle = exe.ancestors().nth(3)?;
        if bundle.file_name()? != APP || bundle.join("Contents/MacOS/typer-studio") != exe {
            return None;
        }
        Some(bundle.to_owned())
    }
    #[cfg(windows)]
    {
        // Only our per-user NSIS install (never a development executable).
        let root = dirs::data_local_dir()?.join("Programs/TypeR Studio Rust");
        (root.join("typer-studio.exe").canonicalize().ok()? == exe).then_some(exe)
    }
    #[cfg(target_os = "linux")]
    {
        // A system .deb is owned and upgraded by the package manager.
        exe.parent()?
            .join(".typer-studio-portable")
            .is_file()
            .then_some(exe)
    }
}

impl Native {
    pub fn new(_profile: &Path, testing: bool) -> Result<Self> {
        #[cfg(target_os = "linux")]
        let image_path = if testing || cfg!(debug_assertions) {
            None
        } else {
            std::env::current_exe()
                .ok()
                .and_then(|exe| linux::app_image(&exe))
        };
        #[cfg(not(target_os = "linux"))]
        let image_path: Option<PathBuf> = None;
        let image = image_path.is_some();
        let target = if testing {
            None
        } else {
            image_path.or_else(installed)
        };
        let feed = FEED.to_owned();
        #[cfg(feature = "automation")]
        let (target, feed, image) = match std::env::var("TYPER_TEST_INSTALLER_SITE") {
            Ok(url) if testing => {
                let parsed = url::Url::parse(&url)?;
                ensure!(
                    parsed.scheme() == "http" && parsed.host_str() == Some("127.0.0.1"),
                    "Use a local fixture"
                );
                let path = _profile.join("fixture-install");
                ensure!(
                    !path.try_exists()? || path.canonicalize()? == path,
                    "Expected a plain fixture"
                );
                let mock_image = cfg!(target_os = "linux")
                    && std::env::var_os("TYPER_TEST_APPIMAGE").as_deref()
                        == Some(std::ffi::OsStr::new("1"));
                (Some(path), url, mock_image)
            }
            _ => (target, feed, image),
        };
        let installer = if target.is_some() {
            Some(if cfg!(target_os = "linux") && !image {
                name("tar.gz")
            } else {
                file(image)
            })
        } else if cfg!(target_os = "linux") && !testing && !cfg!(debug_assertions) {
            Some(name("deb"))
        } else {
            None
        };
        Ok(Self {
            #[cfg(target_os = "linux")]
            original: target.as_ref().and_then(|p| fs::symlink_metadata(p).ok()),
            installed: target,
            image,
            feed,
            ready: Mutex::new(None),
            installer,
        })
    }

    pub fn restart_path(&self) -> Result<PathBuf> {
        #[cfg(target_os = "linux")]
        if let Some(target) = &self.installed {
            ensure!(
                self.original
                    .as_ref()
                    .is_some_and(|m| linux::unchanged(target, m)),
                "Installation changed"
            );
            return Ok(target.clone());
        }
        Ok(std::env::current_exe()?)
    }

    pub fn check(&self, studio: &Studio, key: &VerifyingKey) -> Result<bool> {
        let Some(target) = &self.installed else {
            return Ok(false);
        };
        if self.ready.lock().unwrap().is_some() {
            return Ok(true);
        }
        let agent = crate::net::agent(!studio.testing, Some(Duration::from_secs(180)));
        let index = format!(
            "{}/{}",
            self.feed,
            name(if self.image { "AppImage.json" } else { "json" })
        );
        let mut reply = match agent.get(&index).header("Cache-Control", "no-cache").call() {
            Ok(reply) => reply,
            Err(ureq::Error::StatusCode(404)) => return Ok(false), // No native channel for this platform yet.
            Err(e) => return Err(e.into()),
        };
        ensure!(reply.status().is_success(), "Installer check failed");
        let body = reply
            .body_mut()
            .with_config()
            .limit(16 * 1024)
            .read_to_vec()?;
        let manifest: Manifest = verified(key, &body)?;
        if !manifest.newer(self.image)? {
            return Ok(false);
        }
        let parent = target.parent().context("Missing installation directory")?;
        let directory = tempfile::Builder::new()
            .prefix(".typer-upgrade-")
            .tempdir_in(parent)?;
        let _ = studio
            .proxy
            .send_event(Message::Emit("update-downloading", Value::Null));
        let reply = agent
            .get(format!("{}/{}", self.feed, file(self.image)))
            .call()?;
        ensure!(reply.status() == 200, "Missing installer");
        let mut source = reply.into_body().into_reader().take(manifest.size + 1);
        let mut output = fs::File::create_new(directory.path().join("package"))?;
        let mut digest = Sha256::new();
        let mut buffer = vec![0u8; 128 * 1024];
        let (mut count, mut percent) = (0u64, 0);
        loop {
            let n = source.read(&mut buffer)?;
            if n == 0 {
                break;
            }
            count += n as u64;
            ensure!(count <= manifest.size, "Excess installer bytes");
            digest.update(&buffer[..n]);
            output.write_all(&buffer[..n])?;
            let next = (count * 99 / manifest.size) as u8;
            if next != percent {
                percent = next;
                let _ = studio
                    .proxy
                    .send_event(Message::Emit("update-progress", percent.into()));
            }
        }
        ensure!(
            count == manifest.size && format!("{:x}", digest.finalize()) == manifest.sha256,
            "Invalid installer"
        );
        output.sync_all()?;
        drop(output);
        let ready = Pending {
            directory,
            target: target.clone(),
            manifest,
        };
        ready.validate()?;
        *self.ready.lock().unwrap() = Some(ready);
        let _ = studio
            .proxy
            .send_event(Message::Emit("update-progress", 100.into()));
        Ok(true)
    }

    /// Called only after approval of the editor's close request. True if an
    /// external installer takes responsibility for relaunching the application.
    pub fn apply(&self, _restart: bool, testing: bool) -> Result<bool> {
        let Some(ready) = self.ready.lock().unwrap().take() else {
            return Ok(false);
        };
        let package = ready.directory.path().join("package");
        // Verify again at the hand-off after an arbitrary delay in the editor.
        let mut input = fs::File::open(&package)?;
        ensure!(
            input.metadata()?.len() == ready.manifest.size,
            "Invalid staged file"
        );
        let mut digest = Sha256::new();
        std::io::copy(&mut input, &mut digest)?;
        ensure!(
            format!("{:x}", digest.finalize()) == ready.manifest.sha256,
            "Staged file changed"
        );
        drop(input);
        #[cfg(windows)]
        {
            if testing {
                fs::rename(package, &ready.target)?;
                return Ok(false);
            }
            let setup = ready.directory.path().join("setup.exe");
            fs::rename(package, &setup)?;
            let mut install = std::process::Command::new(setup);
            install.args(["/S", "/UPDATE"]);
            if _restart {
                install.arg("/RESTART");
            }
            install.spawn()?;
            // The updater owns its temporary folder until setup has exited.
            let _ = ready.directory.keep();
            Ok(true)
        }
        #[cfg(target_os = "linux")]
        {
            let _ = testing;
            ensure!(
                self.original
                    .as_ref()
                    .is_some_and(|m| linux::unchanged(&ready.target, m)),
                "Installation changed"
            );
            fs::rename(package, &ready.target)?;
            if let Some(parent) = ready.target.parent() {
                fs::File::open(parent)?.sync_all()?;
            }
            Ok(false)
        }
        #[cfg(target_os = "macos")]
        {
            let _ = testing;
            // Atomic exchange on the same volume. An interruption leaves
            // either the old complete bundle or the new complete bundle.
            use std::{ffi::CString, os::unix::ffi::OsStrExt};
            let source = ready.directory.path().join(APP);
            ready.check_bundle(&source)?;
            let from = CString::new(source.as_os_str().as_bytes())?;
            let to = CString::new(ready.target.as_os_str().as_bytes())?;
            // SAFETY: both paths are absolute, NUL-terminated and valid for this call.
            if unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_SWAP) } != 0 {
                return Err(std::io::Error::last_os_error().into());
            }
            Ok(false)
        }
    }
}

impl Pending {
    fn validate(&self) -> Result<()> {
        #[cfg(windows)]
        {
            use std::io::{Seek, SeekFrom};
            let mut input = fs::File::open(self.directory.path().join("package"))?;
            let mut header = [0; 64];
            input.read_exact(&mut header)?;
            let offset = u32::from_le_bytes(header[60..64].try_into().unwrap());
            input.seek(SeekFrom::Start(u64::from(offset)))?;
            let mut pe = [0; 4];
            input.read_exact(&mut pe)?;
            ensure!(
                &header[..2] == b"MZ" && &pe == b"PE\0\0",
                "Wrong installer format"
            );
        }
        #[cfg(target_os = "linux")]
        {
            use std::os::unix::fs::PermissionsExt;
            let file = self.directory.path().join("package");
            linux::check_binary(&file, self.manifest.target.ends_with("-appimage"))?;
            fs::set_permissions(file, fs::Permissions::from_mode(0o755))?;
        }
        #[cfg(target_os = "macos")]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut zip =
                zip::ZipArchive::new(fs::File::open(self.directory.path().join("package"))?)?;
            let bundle = self.directory.path().join(APP);
            ensure!(zip.len() <= 256, "Excessive bundle entries");
            let mut left = MAX;
            for index in 0..zip.len() {
                let item = zip.by_index(index)?;
                let path = item.enclosed_name().context("Invalid bundle path")?;
                // ditto may add an AppleDouble record per file. It is
                // extended metadata and would break the sealed bundle if
                // unpacked as a new, unsigned file.
                if path.starts_with("__MACOSX")
                    || path
                        .file_name()
                        .is_some_and(|s| s.as_encoded_bytes().starts_with(b"._"))
                {
                    continue;
                }
                ensure!(
                    path.starts_with(APP)
                        && !item.is_symlink()
                        && path
                            .components()
                            .all(|p| matches!(p, std::path::Component::Normal(_))),
                    "Unsafe bundle path"
                );
                let dest = self.directory.path().join(path);
                if item.is_dir() {
                    fs::create_dir_all(dest)?;
                    continue;
                }
                ensure!(
                    item.is_file() && item.size() <= left,
                    "Invalid bundle entry"
                );
                fs::create_dir_all(dest.parent().unwrap())?;
                let mut out = fs::File::create_new(&dest)?;
                let size = item.size();
                ensure!(
                    std::io::copy(&mut item.take(size + 1), &mut out)? == size,
                    "Invalid file size"
                );
                left -= size;
                out.sync_all()?;
            }
            fs::set_permissions(
                bundle.join("Contents/MacOS/typer-studio"),
                fs::Permissions::from_mode(0o755),
            )?;
            self.check_bundle(&bundle)?;
        }
        Ok(())
    }

    #[cfg(target_os = "macos")]
    fn check_bundle(&self, bundle: &Path) -> Result<()> {
        use std::process::Command;
        let mut executable = fs::File::open(bundle.join("Contents/MacOS/typer-studio"))?;
        let mut hdr = [0; 8];
        executable.read_exact(&mut hdr)?;
        let cpu = if cfg!(target_arch = "aarch64") {
            0x0100000c
        } else {
            0x01000007
        };
        let magic = u32::from_be_bytes(hdr[..4].try_into().unwrap());
        let matches = if matches!(magic, 0xcafebabe | 0xcafebabf) {
            let mut found = false;
            for _ in 0..u32::from_be_bytes(hdr[4..].try_into().unwrap()).min(32) {
                let mut record = [0; 32];
                let size = if magic == 0xcafebabe { 20 } else { 32 };
                executable.read_exact(&mut record[..size])?;
                found |= u32::from_be_bytes(record[..4].try_into().unwrap()) == cpu;
            }
            found
        } else {
            magic == 0xcffaedfe && u32::from_le_bytes(hdr[4..].try_into().unwrap()) == cpu
        };
        ensure!(matches, "Wrong macOS architecture");
        let code = Command::new("/usr/bin/codesign")
            .args([
                "--verify",
                "--strict",
                "--deep",
                "-R",
                "=identifier \"fr.hayasaku.typer-studio.rust\"",
            ])
            .arg(bundle)
            .output()?;
        ensure!(
            code.status.success(),
            "TypeR bundle signature: {}",
            String::from_utf8_lossy(&code.stderr)
        );
        let plist = bundle.join("Contents/Info.plist");
        let field = |key: &str| -> Result<String> {
            let v = Command::new("/usr/bin/plutil")
                .args(["-extract", key, "raw", "-o", "-"])
                .arg(&plist)
                .output()?;
            ensure!(v.status.success(), "Missing {key}");
            Ok(String::from_utf8(v.stdout)?.trim().to_owned())
        };
        ensure!(
            field("CFBundleExecutable")? == "typer-studio"
                && field("CFBundleIdentifier")? == "fr.hayasaku.typer-studio.rust"
                && field("CFBundleShortVersionString")? == self.manifest.version,
            "Wrong bundle"
        );
        Ok(())
    }
}
