// A signed manifest describes one immutable revision. Keep a sparse overlay:
// resources identical to the embedded release need no duplicate on disk.
use crate::{
    Message,
    assets::{Asset, Assets, Manifest, Startup, check_bytes, valid_path},
    net,
    protocol::Studio,
    util::*,
};
use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signature, VerifyingKey, pkcs8::DecodePublicKey};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    thread,
    time::Duration,
};

const KEY: &str = include_str!("../../src/update-key.pub.pem");
const SITE: &str = "https://typer.hayasaku.fr";
const SIGNED: &str = "manifest.json";
const MAX_MANIFEST: usize = 4 * 1024 * 1024;
const INTERVAL: Duration = Duration::from_secs(6 * 3600);

#[derive(Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct State {
    id: Option<String>,
    previous: Option<String>,
    confirmed: bool,
    tries: usize,
    refused: Vec<String>,
    // Scoped to this process. A newer shell can support another reader.
    #[serde(skip)]
    unsupported_reader: Option<String>,
}

impl State {
    fn fallback(&mut self, refuse: bool) {
        let failed = self.id.take();
        self.id = self
            .previous
            .take()
            .filter(|id| Some(id) != failed.as_ref() && !self.refused.contains(id));
        if refuse
            && let Some(id) = failed
            && !self.refused.contains(&id)
        {
            self.refused.push(id);
        }
        self.confirmed = true;
        self.tries = 0;
    }
}

#[derive(Deserialize)]
struct Envelope {
    payload: String,
    signature: String,
}
fn valid_id(id: &str) -> bool {
    id.len() == 16 && id.bytes().all(|c| c.is_ascii_hexdigit())
}

pub fn verified<T: serde::de::DeserializeOwned>(key: &VerifyingKey, bytes: &[u8]) -> Result<T> {
    let signed: Envelope = serde_json::from_slice(bytes)?;
    let signature = Signature::from_slice(&STANDARD.decode(signed.signature)?)?;
    key.verify_strict(signed.payload.as_bytes(), &signature)?;
    Ok(serde_json::from_str(&signed.payload)?)
}
fn check_manifest(key: &VerifyingKey, bytes: &[u8]) -> Result<Manifest> {
    let data: Manifest = verified(key, bytes)?;
    ensure!(
        valid_id(&data.id)
            && data.files.len() <= 10_000
            && data.files.contains_key("web/index.html"),
        "Invalid release"
    );
    let mut total = 0usize;
    for (name, file) in &data.files {
        ensure!(
            valid_path(name)
                && !name.contains(['%', '?', '#'])
                && file.sha256.len() == 64
                && file.sha256.bytes().all(|c| c.is_ascii_hexdigit()),
            "Invalid path or hash"
        );
        ensure!(file.size <= 256 * 1024 * 1024, "Asset too large");
        total += file.size;
    }
    ensure!(total <= 1024 * 1024 * 1024, "Release too large");
    Ok(data)
}
fn supports(version: &str) -> bool {
    fn parse(s: &str) -> Option<[u32; 3]> {
        let mut result = [0; 3];
        for (i, p) in s.split('.').enumerate() {
            *result.get_mut(i)? = p.parse().ok()?;
        }
        Some(result)
    }
    parse(version).is_some_and(|minimum| parse(env!("CARGO_PKG_VERSION")).unwrap() >= minimum)
}

// A custom mirror must still supply releases signed with the pinned key.
fn site(value: Option<&str>) -> String {
    value
        .and_then(|s| url::Url::parse(s).ok())
        .filter(|u| {
            u.host_str().is_some()
                && u.username().is_empty()
                && u.password().is_none()
                && u.query().is_none()
                && u.fragment().is_none()
                && (u.scheme() == "https"
                    || (u.scheme() == "http"
                        && matches!(u.host_str(), Some("127.0.0.1" | "[::1]" | "localhost"))))
        })
        .map(|u| u.as_str().trim_end_matches('/').to_owned())
        .unwrap_or_else(|| SITE.to_owned())
}

pub struct Updates {
    pub native: crate::release::Native,
    root: PathBuf,
    key: VerifyingKey,
    base: String,
    automatic: AtomicBool,
    background: bool,
    running: Mutex<Option<&'static str>>,
    done: Condvar,
    state: Mutex<State>,
}
impl Updates {
    pub fn new(profile: &Path, testing: bool) -> Result<Self> {
        let root = profile.join("content");
        let key = VerifyingKey::from_public_key_pem(KEY)?;
        let base = site(std::env::var("TYPER_UPDATE_SITE").ok().as_deref());
        #[cfg(feature = "automation")]
        let (key, base) = if testing {
            let key = match std::env::var("TYPER_TEST_PUBLIC_KEY") {
                Ok(k) => VerifyingKey::from_public_key_pem(&k)?,
                _ => key,
            };
            let site =
                std::env::var("TYPER_UPDATE_SITE").unwrap_or_else(|_| "http://127.0.0.1:9".into());
            ensure!(
                url::Url::parse(&site)?.host_str() == Some("127.0.0.1"),
                "Use a local test fixture"
            );
            (key, site)
        } else {
            (key, base)
        };
        let automatic =
            read_json::<Value>(&profile.join("updates.json")).is_none_or(|v| v["auto"] != false);
        let background =
            !testing && std::env::var_os("TYPER_NO_UPDATE").as_deref() != Some("1".as_ref());
        let state = Mutex::new(read_json(&root.join("state.json")).unwrap_or_default());
        Ok(Self {
            root,
            key,
            base,
            native: crate::release::Native::new(profile, testing)?,
            automatic: AtomicBool::new(automatic),
            background,
            running: Mutex::new(Some("none")),
            done: Condvar::new(),
            state,
        })
    }
    fn saved(&self, id: &str) -> Result<Assets> {
        ensure!(valid_id(id), "Invalid id");
        let folder = self.root.join(id);
        ensure!(folder.canonicalize()? == folder, "Invalid content folder");
        let file = folder.join(SIGNED);
        ensure!(
            file.metadata()?.len() <= MAX_MANIFEST as u64,
            "Manifest too large"
        );
        let info = check_manifest(&self.key, &fs::read(file)?)?;
        ensure!(
            info.id == id && supports(&info.min_shell),
            "Incompatible version"
        );
        Ok(Assets {
            info,
            folder: Some(folder),
        })
    }

    pub fn choose(&self) -> (Assets, Startup) {
        let seed = Assets::embedded();
        let mut s = self.state.lock().unwrap();
        if s.id.is_none() {
            return (seed, Startup::default());
        }
        let mut changed = false;
        if !s.confirmed && s.tries >= 1 {
            s.fallback(true);
            changed = true;
        }
        let mut picked = None;
        while let Some(id) = &s.id {
            if let Ok(assets) = self.saved(id)
                && assets.info.built_at > seed.info.built_at
                && let Ok(startup) = assets.checked_startup()
            {
                picked = Some((assets, startup));
                break;
            }
            // An incomplete local copy is repairable. Do not blacklist
            // this release or require a network connection to start.
            s.fallback(false);
            changed = true;
        }
        if !s.confirmed {
            s.tries += 1;
            changed = true;
        }
        if changed && write_json(&self.root.join("state.json"), &*s).is_err() {
            // A full or read-only volume must not prevent opening the
            // editor. Never try an overlay without a durable attempt count.
            s.id = None;
            s.previous = None;
            s.confirmed = true;
            s.tries = 0;
            return (seed, Startup::default());
        }
        picked.unwrap_or_else(|| (seed, Startup::default()))
    }

    // An already confirmed update is otherwise eligible indefinitely.
    // Record the rollback before restarting, including on later launches.
    pub fn failed_boot(&self, id: &str) -> Result<()> {
        let mut s = self.state.lock().unwrap();
        if s.id.as_deref() == Some(id) {
            s.fallback(true);
            write_json(&self.root.join("state.json"), &*s)?;
        }
        Ok(())
    }
    pub fn confirm(&self, id: &str) -> Result<()> {
        let mut s = self.state.lock().unwrap();
        if s.confirmed || s.id.as_deref() != Some(id) {
            return Ok(());
        }
        s.confirmed = true;
        s.tries = 0;
        write_json(&self.root.join("state.json"), &*s)
    }

    fn fetch(
        &self,
        active: &Assets,
        load: impl Fn(&str, usize) -> Result<Vec<u8>> + Sync,
    ) -> Result<&'static str> {
        let signed = load(
            &format!("web/desktop-update.json?t={}", now()),
            MAX_MANIFEST,
        )?;
        let release = check_manifest(&self.key, &signed)?;
        let Some(reader) = release.files.get(Assets::SESSION) else {
            return Ok("none");
        };
        {
            let s = self.state.lock().unwrap();
            let latest =
                s.id.as_ref()
                    .and_then(|id| self.saved(id).ok())
                    .map_or(0, |v| v.info.built_at);
            if release.built_at <= latest.max(active.info.built_at)
                || s.refused.contains(&release.id)
                || !supports(&release.min_shell)
                || s.unsupported_reader.as_ref() == Some(&reader.sha256)
                || release.id == active.info.id
            {
                return Ok("none");
            }
        }
        fs::create_dir_all(&self.root)?;
        let building = tempfile::Builder::new()
            .prefix(".download-")
            .tempdir_in(&self.root)?;
        let seed = Assets::embedded();
        let candidate = Assets {
            info: release,
            folder: Some(building.path().to_owned()),
        };
        let release = &candidate.info;
        let stage = |name: &str, entry: &Asset| -> Result<()> {
            let path = building.path().join(name);
            fs::create_dir_all(path.parent().unwrap())?;
            if active.matches(name, entry)
                && let Some(root) = &active.folder
                && active.read(name).is_ok()
                && fs::hard_link(root.join(name), &path).is_ok()
            {
                return Ok(());
            }
            let data = load(&format!("{name}?v={}", release.id), entry.size)?;
            check_bytes(entry, &data)?;
            fs::write(&path, data)?;
            Ok(())
        };
        // An Electron-only site can be newer but unable to restore open
        // documents. Authenticate that file before fetching unrelated ones.
        let reader = &release.files[Assets::SESSION];
        if !seed.matches(Assets::SESSION, reader) {
            stage(Assets::SESSION, reader)?;
            if !candidate.supports_recovery()? {
                self.state.lock().unwrap().unsupported_reader = Some(reader.sha256.clone());
                return Ok("none");
            }
        }
        let entries = release
            .files
            .iter()
            .filter(|(name, entry)| name.as_str() != Assets::SESSION && !seed.matches(name, entry))
            .collect::<Vec<_>>();
        let next = AtomicUsize::new(0);
        let error = Mutex::new(None);
        // Even when one task fails, join every writer before deleting the stage.
        thread::scope(|scope| {
            for _ in 0..entries.len().min(6) {
                scope.spawn(|| {
                    while let Some(&(name, entry)) =
                        entries.get(next.fetch_add(1, Ordering::Relaxed))
                    {
                        if error.lock().unwrap().is_some() {
                            break;
                        }
                        if let Err(e) = stage(name, entry) {
                            *error.lock().unwrap() = Some(e);
                            break;
                        }
                    }
                });
            }
        });
        if let Some(e) = error.into_inner().unwrap() {
            return Err(e);
        }
        fs::write(building.path().join(SIGNED), signed)?;
        let target = self.root.join(&release.id);
        if target.try_exists()? {
            ensure!(self.saved(&release.id).is_ok(), "Invalid target");
            fs::remove_dir_all(&target)?;
        }
        fs::rename(building.path(), &target)?;
        let mut s = self.state.lock().unwrap();
        let previous = active.folder.as_ref().map(|_| active.info.id.clone());
        let updated = State {
            id: Some(release.id.clone()),
            previous,
            confirmed: false,
            tries: 0,
            refused: s.refused.clone(),
            unsupported_reader: s.unsupported_reader.clone(),
        };
        write_json(&self.root.join("state.json"), &updated)?;
        *s = updated;
        for entry in fs::read_dir(&self.root)?.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name != release.id
                && name != active.info.id
                && valid_id(&name)
                && entry.path().join(SIGNED).is_file()
            {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
        Ok("ready")
    }

    pub fn check(&self, studio: &Studio) -> &'static str {
        let mut last = self.running.lock().unwrap();
        if last.is_none() {
            return self
                .done
                .wait_while(last, |value| value.is_none())
                .unwrap()
                .unwrap_or("failed");
        }
        *last = None;
        drop(last);
        let agent = net::agent(!studio.testing, Some(Duration::from_secs(40)));
        let (page, shell) = thread::scope(|scope| {
            let native = scope.spawn(|| self.native.check(studio, &self.key));
            let page = self.fetch(&studio.assets, |path, limit| {
                net::download(&agent, &format!("{}/{path}", self.base), limit)
            });
            (
                page,
                native
                    .join()
                    .unwrap_or_else(|_| Err(anyhow::anyhow!("Native update worker failed"))),
            )
        });
        if let Err(error) = &page {
            log(&studio.profile, format!("Content update: {error:#}"));
        }
        if let Err(error) = &shell {
            log(&studio.profile, format!("Native update: {error:#}"));
        }
        let result = if matches!(page, Ok("ready")) || matches!(shell, Ok(true)) {
            let _ = studio
                .proxy
                .send_event(Message::Emit("update-ready", Value::Null));
            "ready"
        } else if page.is_err() || shell.is_err() {
            "failed"
        } else {
            "none"
        };
        *self.running.lock().unwrap() = Some(result);
        self.done.notify_all();
        result
    }

    pub fn automatic(&self) -> bool {
        self.automatic.load(Ordering::Acquire)
    }
    pub fn set(&self, studio: &Studio, on: bool) -> Result<bool> {
        write_json(&studio.profile.join("updates.json"), &json!({"auto":on}))?;
        let old = self.automatic.swap(on, Ordering::AcqRel);
        if !old && on && self.background {
            let _ = studio.proxy.send_event(Message::Update);
        }
        Ok(on)
    }
    pub fn schedule(&self, studio: &Arc<Studio>) {
        if !self.background {
            return;
        }
        let weak = Arc::downgrade(studio);
        thread::spawn(move || {
            thread::sleep(Duration::from_secs(5));
            while let Some(studio) = weak.upgrade() {
                if studio.updates.automatic() {
                    studio.updates.check(&studio);
                }
                drop(studio);
                thread::sleep(INTERVAL);
            }
        });
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fallback_cannot_reselect_a_bad_or_refused_revision() {
        let active = "0123456789abcdef".to_owned();
        let previous = "abcdef9876543210".to_owned();
        let mut state = State {
            id: Some(active.clone()),
            previous: Some(active.clone()),
            tries: 1,
            ..Default::default()
        };
        state.fallback(true);
        assert!(state.id.is_none() && state.previous.is_none());
        assert!(state.confirmed);
        assert_eq!(state.tries, 0);
        state.id = Some(previous.clone());
        state.previous = Some(active.clone());
        state.fallback(false);
        assert!(state.id.is_none());
        assert_eq!(state.refused, [active]);
    }

    #[test]
    fn timeout_does_not_discard_a_newer_pending_update_or_loop_after_a_write_error() {
        let profile = tempfile::tempdir().unwrap();
        let updates = Updates::new(profile.path(), true).unwrap();
        let current = "0123456789abcdef";
        let pending = "abcdef9876543210";
        {
            let mut s = updates.state.lock().unwrap();
            s.id = Some(pending.to_owned());
            s.previous = Some(current.to_owned());
        }
        updates.failed_boot(current).unwrap();
        assert_eq!(updates.state.lock().unwrap().id.as_deref(), Some(pending));
        fs::write(&updates.root, b"blocked").unwrap();
        assert!(updates.failed_boot(pending).is_err());
        let (assets, _) = updates.choose();
        assert!(assets.folder.is_none());
        let state = updates.state.lock().unwrap();
        assert!(state.id.is_none() && state.confirmed && state.tries == 0);
        assert!(state.refused.iter().any(|id| id == pending));
    }
    #[test]
    fn signed_mirror() {
        assert_eq!(
            site(Some("https://example.invalid/revisions/")),
            "https://example.invalid/revisions"
        );
        assert_eq!(
            site(Some("http://127.0.0.1:8080/")),
            "http://127.0.0.1:8080"
        );
        for url in [
            "file:///tmp/site",
            "http://example.invalid",
            "https://name:password@example.invalid",
            "https://example.invalid/?p=1",
        ] {
            assert_eq!(site(Some(url)), SITE);
        }
    }
}
