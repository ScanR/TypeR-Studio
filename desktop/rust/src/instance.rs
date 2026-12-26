// The lock lives as long as the editor. Following launches send only local
// document paths and a flag for the plugin's one-shot import request.
use crate::{Message, files::openable, util::*};
use anyhow::Result;
use notify::{RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    path::{Path, PathBuf},
    thread,
};
use tao::event_loop::EventLoopProxy;

#[derive(Default, Serialize, Deserialize)]
pub struct Launch {
    pub files: Vec<PathBuf>,
    pub exchange: bool,
}
impl Launch {
    pub fn args() -> Self {
        Self::from_args(std::env::args_os().skip(1))
    }
    fn from_args(args: impl IntoIterator<Item = std::ffi::OsString>) -> Self {
        let mut launch = Self::default();
        for arg in args {
            if let Some(s) = arg.to_str() {
                if s.to_ascii_lowercase().starts_with("typer-studio:") {
                    launch.exchange = true;
                    continue;
                }
                if s.starts_with('-') {
                    continue;
                }
            }
            let path = if let Some(uri) = arg.to_str().filter(|s| s.starts_with("file:")) {
                // A desktop entry with %U can pass a percent-escaped file
                // URL. Never follow a remote authority or a network share.
                let Ok(url) = url::Url::parse(uri) else {
                    continue;
                };
                if url.host_str().is_some() || url.query().is_some() || url.fragment().is_some() {
                    continue;
                }
                let Ok(path) = url.to_file_path() else {
                    continue;
                };
                path
            } else {
                PathBuf::from(arg)
            };
            if openable(&path)
                && path.is_file()
                && let Ok(path) = path.canonicalize()
            {
                launch.files.push(path);
            }
        }
        launch
    }
}
#[derive(Serialize, Deserialize)]
struct Request {
    sent: u64,
    launch: Launch,
}

pub struct Instance {
    lock: File,
    directory: PathBuf,
}
impl Instance {
    pub fn claim(profile: &Path, args: &Launch) -> Result<Option<Self>> {
        let directory = profile.join("launches");
        fs::create_dir_all(&directory)?;
        let lock = File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(profile.join("instance.lock"))?;
        match lock.try_lock() {
            Ok(()) => Ok(Some(Self { lock, directory })),
            Err(fs::TryLockError::WouldBlock) => {
                write_json(
                    &directory.join(format!("{}.json", token())),
                    &serde_json::json!({"sent":now(),"launch":args}),
                )?;
                Ok(None)
            }
            Err(fs::TryLockError::Error(e)) => Err(e.into()),
        }
    }
    pub fn forward(&self, proxy: EventLoopProxy<Message>) -> Result<()> {
        let (tx, rx) = crossbeam_channel::bounded(1);
        let mut watch = notify::recommended_watcher(move |ev: notify::Result<notify::Event>| {
            if ev.is_ok_and(|e| !e.kind.is_access() && e.paths.iter().any(|p| ext(p) == "json")) {
                let _ = tx.try_send(());
            }
        })?;
        watch.watch(&self.directory, RecursiveMode::NonRecursive)?;
        let root = self.directory.clone();
        thread::spawn(move || {
            let _watch = watch;
            loop {
                for file in fs::read_dir(&root).into_iter().flatten().flatten() {
                    let path = file.path();
                    if ext(&path) != "json"
                        || !path.file_stem().and_then(|s| s.to_str()).is_some_and(|s| {
                            s.len() == 32 && s.bytes().all(|c| c.is_ascii_hexdigit())
                        })
                        || !file.file_type().is_ok_and(|t| t.is_file())
                    {
                        continue;
                    }
                    let value = if file.metadata().is_ok_and(|m| m.len() <= 1024 * 1024) {
                        read_json::<Request>(&path)
                    } else {
                        None
                    };
                    if fs::remove_file(&path).is_err() {
                        continue;
                    }
                    if let Some(request) = value
                        && request.sent.abs_diff(now()) < 60000
                        && proxy.send_event(Message::Launch(request.launch)).is_err()
                    {
                        return;
                    }
                }
                if rx.recv().is_err() {
                    return;
                }
            }
        });
        Ok(())
    }
    pub fn release(&self) {
        let _ = self.lock.unlock();
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn desktop_entry_accepts_local_urls_and_native_paths() {
        let dir = tempfile::tempdir().unwrap();
        let image = dir.path().join("Épisode 24 #1.PNG");
        fs::write(&image, []).unwrap();
        let url = url::Url::from_file_path(&image).unwrap();
        let opened = Launch::from_args([
            image.clone().into_os_string(),
            url.to_string().into(),
            "file://untrusted.invalid/share/image.png".into(),
            "https://example.invalid/page.psd".into(),
            "typer-studio://import".into(),
            "--quiet".into(),
        ]);
        assert!(opened.exchange);
        assert_eq!(opened.files, vec![image.canonicalize().unwrap(); 2]);
    }
}
