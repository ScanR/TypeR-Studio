// The plugin's storage stays read-only. Requests and scripts travel through
// the two fixed exchange files used by TypeR for Photoshop.
use crate::{
    files::{Files, openable},
    protocol::Studio,
    util::*,
};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use wait_timeout::ChildExt;

const SCRIPT_LIMIT: usize = 5 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize)]
struct Target {
    #[serde(alias = "path")]
    id: PathBuf,
    name: String,
    #[serde(default)]
    version: String,
    #[serde(default)]
    located: bool,
}

fn children(folder: &Path) -> impl Iterator<Item = PathBuf> {
    fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
}
fn filename(path: &Path) -> &str {
    path.file_name()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
}
fn timestamp(path: &Path) -> SystemTime {
    path.metadata()
        .and_then(|m| m.modified())
        .unwrap_or(UNIX_EPOCH)
}

fn setting(name: &str) -> bool {
    let s = name.to_ascii_lowercase();
    matches!(&*s, "storage" | "storage_profiles")
        || s.strip_prefix("storage_profile_").is_some_and(|id| {
            id.len() <= 80
                && id.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
                && id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
        })
}

fn read_setting(file: &Path) -> Option<String> {
    for candidate in [
        file.to_owned(),
        file.with_file_name(format!("{}.bak", filename(file))),
    ] {
        if candidate
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && (1..=50 * 1024 * 1024).contains(&m.len()))
            && let Ok(text) = fs::read_to_string(candidate)
            && serde_json::from_str::<Value>(&text).is_ok_and(|v| v.is_object())
        {
            return Some(text);
        }
    }
    None
}

fn plugin_dirs(testing: bool, profile: &Path) -> Vec<PathBuf> {
    if testing {
        return vec![profile.join("UXP"), profile.join("CEP/typertools")];
    }
    if let Some(paths) = std::env::var_os("TYPER_PHOTOSHOP_DIRS").filter(|p| !p.is_empty()) {
        return std::env::split_paths(&paths)
            .filter(|path| path.is_absolute())
            .collect();
    }
    let Some(base) = dirs::config_dir() else {
        return vec![];
    };
    #[allow(unused_mut)]
    let mut folders = vec![
        base.join("TypeR/UXP"),
        base.join("Adobe/CEP/extensions/typertools"),
    ];
    #[cfg(target_os = "macos")]
    folders.push("/Library/Application Support/Adobe/CEP/extensions/typertools".into());
    #[cfg(windows)]
    for key in ["CommonProgramFiles(x86)", "CommonProgramFiles"] {
        if let Some(dir) = std::env::var_os(key) {
            folders.push(PathBuf::from(dir).join("Adobe/CEP/extensions/typertools"));
        }
    }
    folders
}
pub fn settings(testing: bool, profile: &Path) -> Value {
    let mut best = None;
    for dir in plugin_dirs(testing, profile) {
        let names = children(&dir).filter(|path| setting(filename(path)));
        let mut files = serde_json::Map::new();
        let mut modified = 0u64;
        for path in names {
            if let Some(data) = read_setting(&path) {
                files.insert(filename(&path).to_string(), Value::String(data));
                modified = modified.max(
                    timestamp(&path)
                        .duration_since(UNIX_EPOCH)
                        .unwrap_or_default()
                        .as_millis() as u64,
                );
            }
        }
        if !files.contains_key("storage") && !files.contains_key("storage_profiles") {
            continue;
        }
        let kind = if dir.iter().any(|s| s.eq_ignore_ascii_case("cep")) {
            "cep"
        } else {
            "uxp"
        };
        if best.as_ref().is_none_or(|(t, _)| modified > *t) {
            best = Some((
                modified,
                json!({"kind":kind,"modified":modified,"files":files}),
            ));
        }
    }
    best.map(|(_, v)| v).unwrap_or_default()
}

fn run(mut command: Command, timeout: u64) -> Result<String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    // A long list of results can fill an unread pipe before the command
    // exits. An anonymous file also keeps the timeout effective if a child
    // of the tool inherits the output stream.
    use std::io::{Read, Seek};
    let mut output = tempfile::tempfile()?;
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::from(output.try_clone()?))
        .stderr(Stdio::null())
        .spawn()?;
    let Some(exit) = child.wait_timeout(Duration::from_secs(timeout))? else {
        let _ = child.kill();
        let _ = child.wait();
        bail!("Photoshop did not respond");
    };
    ensure!(
        exit.success(),
        "Photoshop closed right after starting ({exit})"
    );
    const LIMIT: u64 = 8 * 1024 * 1024;
    output.rewind()?;
    let mut bytes = Vec::new();
    output.take(LIMIT + 1).read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() <= LIMIT as usize,
        "Photoshop returned too much data"
    );
    Ok(String::from_utf8_lossy(&bytes).trim().to_owned())
}
#[cfg(target_os = "macos")]
fn target_at(path: &Path) -> Option<Target> {
    if ext(path) != "app" {
        return None;
    }
    let read = |field| {
        let mut command = Command::new("/usr/bin/plutil");
        command
            .args(["-extract", field, "raw", "-o", "-"])
            .arg(path.join("Contents/Info.plist"));
        run(command, 5).ok()
    };
    if !read("CFBundleIdentifier")?
        .to_ascii_lowercase()
        .starts_with("com.adobe.photoshop")
    {
        return None;
    }
    Some(Target {
        id: path.canonicalize().ok()?,
        name: path.file_stem()?.to_str()?.into(),
        version: read("CFBundleShortVersionString").unwrap_or_default(),
        located: false,
    })
}
#[cfg(windows)]
fn target_at(path: &Path) -> Option<Target> {
    if !filename(path).eq_ignore_ascii_case("photoshop.exe") || !path.is_file() {
        return None;
    }
    Some(Target {
        id: path.canonicalize().ok()?,
        name: filename(path.parent()?).to_string(),
        version: String::new(),
        located: false,
    })
}
#[cfg(not(any(windows, target_os = "macos")))]
fn target_at(_: &Path) -> Option<Target> {
    None
}

#[cfg(target_os = "macos")]
fn installed() -> Vec<Target> {
    let mut paths = HashSet::new();
    let photoshop = |p: &PathBuf| {
        filename(p)
            .to_ascii_lowercase()
            .starts_with("adobe photoshop")
    };
    for root in [
        Some(PathBuf::from("/Applications")),
        dirs::home_dir().map(|d| d.join("Applications")),
    ]
    .into_iter()
    .flatten()
    {
        for folder in children(&root).filter(photoshop) {
            if ext(&folder) == "app" {
                paths.insert(folder);
            } else {
                paths.extend(children(&folder).filter(photoshop));
            }
        }
    }
    let mut search = Command::new("/usr/bin/mdfind");
    search.arg("kMDItemCFBundleIdentifier == 'com.adobe.Photoshop'");
    if let Ok(lines) = run(search, 5) {
        paths.extend(
            lines
                .lines()
                .filter(|line| !line.contains("/.Trash/"))
                .map(PathBuf::from),
        );
    }
    paths.iter().filter_map(|path| target_at(path)).collect()
}
#[cfg(windows)]
fn installed() -> Vec<Target> {
    let mut paths = HashSet::new();
    for base in ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"]
        .into_iter()
        .filter_map(std::env::var_os)
    {
        for dir in children(&PathBuf::from(base).join("Adobe")) {
            if filename(&dir)
                .to_ascii_lowercase()
                .starts_with("adobe photoshop")
            {
                paths.insert(dir.join("Photoshop.exe"));
            }
        }
    }
    for key in [
        r"HKLM\SOFTWARE\Adobe\Photoshop",
        r"HKLM\SOFTWARE\WOW6432Node\Adobe\Photoshop",
        r"HKCU\SOFTWARE\Adobe\Photoshop",
        r"HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\Photoshop.exe",
        r"HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\Photoshop.exe",
    ] {
        let mut command = Command::new("reg.exe");
        command.args(["query", key]);
        if key.ends_with(".exe") {
            command.arg("/ve");
        } else {
            command.args(["/s", "/v", "ApplicationPath"]);
        }
        if let Ok(text) = run(command, 5) {
            for line in text.lines() {
                if let Some((_, value)) = line
                    .split_once("REG_SZ")
                    .or_else(|| line.split_once("REG_EXPAND_SZ"))
                {
                    let mut raw = value.trim().trim_matches('"').to_owned();
                    for s in value.split('%').skip(1).step_by(2) {
                        if let Ok(v) = std::env::var(s) {
                            raw = raw.replace(&format!("%{s}%"), &v);
                        }
                    }
                    let mut p = PathBuf::from(raw);
                    if !p.is_absolute() {
                        continue;
                    }
                    if !key.ends_with(".exe") {
                        p.push("Photoshop.exe");
                    }
                    paths.insert(p);
                }
            }
        }
    }
    paths.iter().filter_map(|path| target_at(path)).collect()
}
#[cfg(not(any(windows, target_os = "macos")))]
fn installed() -> Vec<Target> {
    Vec::new()
}

fn normalize(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}
fn text(value: &Value) -> Result<String> {
    let data = normalize(value["text"].as_str().unwrap_or_default());
    ensure!(
        !data.trim().is_empty() && data.encode_utf16().count() <= SCRIPT_LIMIT,
        "This script can't be sent."
    );
    Ok(data)
}
fn script_name(value: &Value) -> String {
    value["name"]
        .as_str()
        .unwrap_or_default()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(200)
        .collect()
}

pub struct Photoshop {
    located: PathBuf,
    exchange: PathBuf,
    testing: bool,
    last: Mutex<HashMap<PathBuf, SystemTime>>,
}
impl Photoshop {
    pub fn new(profile: &Path, testing: bool) -> Self {
        let exchange = if testing {
            profile.join("Exchange")
        } else if let Some(dir) = std::env::var_os("TYPER_EXCHANGE_DIR")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
        {
            dir
        } else {
            dirs::config_dir()
                .unwrap_or_else(|| profile.into())
                .join("TypeR/Studio")
        };
        Self {
            located: profile.join("photoshop.json"),
            exchange,
            testing,
            last: Mutex::default(),
        }
    }
    pub fn note_installed(&self) -> Result<()> {
        if cfg!(debug_assertions) || self.testing {
            return Ok(());
        }
        let exe = std::env::current_exe()?;
        #[cfg(target_os = "macos")]
        let place = match exe.ancestors().nth(3) {
            Some(bundle) if ext(bundle) == "app" => bundle.to_owned(),
            _ => return Ok(()),
        };
        #[cfg(target_os = "linux")]
        let place = crate::release::linux::app_image(&exe).unwrap_or(exe);
        #[cfg(windows)]
        let place = exe;
        write_json(
            &self.exchange.join("app.json"),
            &json!({"from":"TypeR Studio","path":display_path(&place),"version":env!("CARGO_PKG_VERSION")}),
        )
    }
    pub fn take(&self) -> Option<(Vec<PathBuf>, Option<Value>)> {
        let file = self.exchange.join("open.json");
        if !file
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= 32 * 1024 * 1024)
        {
            return None;
        }
        let taken = self.exchange.join(format!(".open-{}.json", token()));
        fs::rename(file, &taken).ok()?;
        let data = read_json::<Value>(&taken);
        let _ = fs::remove_file(taken);
        let data = data?;
        if data["from"] != "TypeR" || data["version"] != 1 {
            return None;
        }
        let sent = data["sent"].as_u64()?;
        if now().saturating_sub(sent) > 300000 || sent > now() + 60000 {
            return None;
        }
        let mut files = Vec::new();
        for path in data["files"]
            .as_array()
            .into_iter()
            .flatten()
            .take(200)
            .filter_map(Value::as_str)
            .map(PathBuf::from)
        {
            if path.is_absolute() && openable(&path) && path.is_file() && !files.contains(&path) {
                files.push(path);
            }
        }
        let script = text(&data["script"])
            .ok()
            .map(|text| json!({"text":text,"name":script_name(&data["script"])}));
        Some((files, script))
    }
    fn targets(&self) -> Vec<Target> {
        let mut all = if self.testing {
            Vec::new()
        } else {
            installed()
        };
        #[cfg(feature = "automation")]
        if self.testing {
            all = std::env::var("TYPER_TEST_PHOTOSHOP")
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
        }
        if let Some(info) = read_json::<Value>(&self.located)
            && let Some(place) = info["path"].as_str().map(Path::new)
            && place.is_absolute()
            && let Some(mut found) = target_at(place)
        {
            found.located = true;
            all.insert(0, found);
        }
        let mut seen = HashSet::new();
        all.retain(|one| seen.insert(one.id.to_string_lossy().to_lowercase()));
        all.sort_by_cached_key(|a| std::cmp::Reverse(a.name.to_lowercase()));
        all
    }
    fn open(&self, files: &Files, args: &Value) -> Result<Value> {
        let id = args["id"].as_str().context("Missing application")?;
        let target = self
            .targets()
            .into_iter()
            .find(|t| t.id == Path::new(id))
            .context("This Photoshop is no longer on this computer.")?;
        let mut pages = Vec::new();
        for path in args["paths"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(PathBuf::from)
        {
            if files.known_psd(&path) && !pages.contains(&path) {
                pages.push(path);
            }
        }
        ensure!(!pages.is_empty(), "No file to open.");
        let mut last = self.last.lock().unwrap();
        let changed = pages
            .iter()
            .filter(|p| last.get(*p) != Some(&timestamp(p)))
            .collect::<Vec<_>>();
        let replace = args["replace"] == true;
        if !changed.is_empty() {
            let unsaved = if self.testing {
                #[cfg(feature = "automation")]
                crate::automation::report(
                    "photoshop-reload",
                    &json!({"files":changed,"replace":replace}),
                );
                let names: Vec<String> =
                    read_json(&self.exchange.join("unsaved.json")).unwrap_or_default();
                names
                    .into_iter()
                    .filter(|name| !replace && changed.iter().any(|p| filename(p) == name))
                    .collect::<Vec<_>>()
            } else {
                // Refusing Apple Events must leave Photoshop's documents intact.
                reload(&target, &changed, replace).unwrap_or_default()
            };
            if !unsaved.is_empty() {
                return Ok(
                    json!({"ok":false,"message":format!("Not saved in Photoshop: {}",unsaved.join(", ")),"unsaved":unsaved}),
                );
            }
        }
        let script = &args["script"];
        let error = if script.is_object() {
            text(script).and_then(|text|write_json(&self.exchange.join("script.json"),
                &json!({"from":"TypeR Studio","version":1,"sent":now(),"name":script_name(script),"text":text,"files":pages}))).err().map(|e|e.to_string())
        } else {
            None
        };
        if self.testing {
            #[cfg(feature = "automation")]
            {
                if let Ok(code) = std::env::var("TYPER_TEST_PHOTOSHOP_EXIT")
                    && code != "stay"
                    && code != "0"
                    && std::env::var("TYPER_TEST_PHOTOSHOP_RUNNING").as_deref() != Ok("1")
                {
                    bail!("Photoshop closed right after starting (exit code {code}).");
                }
                crate::automation::report(
                    "photoshop-open",
                    &json!({"app":target.id,"files":pages}),
                );
            }
        } else {
            open_target(&target, &pages)?;
        }
        for page in &pages {
            last.insert(page.clone(), timestamp(page));
        }
        Ok(json!({"ok":true,"count":pages.len(),"scriptError":error}))
    }
    pub fn call(&self, studio: &Studio, method: &str, args: &Value) -> Result<Value> {
        match method {
            "settings" => Ok(settings(self.testing, &studio.profile)),
            "list" => Ok(json!(self.targets())),
            "open" => Ok(self.open(&studio.files, args).unwrap_or_else(|e| {
                log(&studio.profile, format!("Open in Photoshop: {e:#}"));
                json!({"ok":false,"message":e.to_string()})
            })),
            "locate" if cfg!(any(target_os = "macos", windows)) => {
                let ext = if cfg!(windows) { "exe" } else { "app" };
                let picked=studio.pick(&json!({"mode":"open","photoshop":true,"excludeAcceptAllOption":true,"types":[{"description":"Photoshop","accept":{"application/octet-stream":[ext]}}]}));
                let Ok(picked) = picked else {
                    return Ok(json!({"ok":false,"canceled":true}));
                };
                let Some(target) = target_at(&picked[0]) else {
                    return Ok(json!({"ok":false,"notPhotoshop":true}));
                };
                write_json(&self.located, &json!({"path":target.id}))?;
                Ok(json!({"ok":true,"id":target.id,"list":self.targets()}))
            }
            "forget" => {
                let _ = fs::remove_file(&self.located);
                Ok(json!(self.targets()))
            }
            _ => bail!("NotSupportedError"),
        }
    }
}

fn reload_script(files: &[&PathBuf], replace: bool) -> Result<String> {
    // JSX uses an older JavaScript grammar, including the two Unicode
    // line separators that JSON accepts literally inside quoted strings.
    let paths = serde_json::to_string(&files.iter().map(|p| display_path(p)).collect::<Vec<_>>())?
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029");
    Ok(format!(
        r#"(function(){{
        var paths={paths},docs=[],dirty=[];
        for(var i=0;i<paths.length;i++) paths[i]=new File(paths[i]).fsName.toLowerCase();
        for(var j=0;j<app.documents.length;j++){{
            var doc=app.documents[j],where;
            try{{where=doc.fullName.fsName.toLowerCase()}}catch(e){{continue}}
            for(var k=0;k<paths.length;k++) if(paths[k]===where){{
                docs.push(doc);if(!doc.saved)dirty.push(doc.name);break;
            }}
        }}
        if(dirty.length && !{replace})return dirty.join("\n");
        for(var n=0;n<docs.length;n++) docs[n].close(SaveOptions.DONOTSAVECHANGES);
        return "";
    }})()"#
    ))
}
fn apple_script(target: &Target) -> Result<String> {
    let bundle = serde_json::to_string(&target.id)?;
    Ok(format!(
        r#"on run argv
if application {bundle} is not running then return ""
tell application {bundle} to return do javascript (item 1 of argv)
end run"#
    ))
}
fn reload(target: &Target, files: &[&PathBuf], replace: bool) -> Result<Vec<String>> {
    let code = reload_script(files, replace)?;
    let response = if cfg!(target_os = "macos") {
        let mut command = Command::new("/usr/bin/osascript");
        command.arg("-e").arg(apple_script(target)?).arg(&code);
        run(command, 20)?
    } else if cfg!(windows) {
        let mut command = Command::new("powershell.exe");
        command.env("TYPER_PHOTOSHOP_SCRIPT",code).args(["-NoProfile","-NonInteractive","-Command",
            "try { $ps = [Runtime.InteropServices.Marshal]::GetActiveObject('Photoshop.Application') } catch { exit 0 }; [Console]::OutputEncoding = [Text.Encoding]::UTF8; Write-Output $ps.DoJavaScript($env:TYPER_PHOTOSHOP_SCRIPT)"]);
        run(command, 20)?
    } else {
        String::new()
    };
    Ok(response
        .lines()
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect())
}
fn open_target(target: &Target, files: &[PathBuf]) -> Result<()> {
    #[cfg(target_os = "macos")]
    {
        let mut command = Command::new("/usr/bin/open");
        command.arg("-a").arg(&target.id).args(files);
        run(command, 30)?;
        Ok(())
    }
    #[cfg(windows)]
    {
        let mut check = Command::new("tasklist.exe");
        check.args(["/FI", "IMAGENAME eq Photoshop.exe", "/FO", "CSV", "/NH"]);
        let running = run(check, 5).is_ok_and(|s| s.to_lowercase().contains("photoshop.exe"));
        let mut child = Command::new(&target.id).args(files).spawn()?;
        if let Some(exit) = child.wait_timeout(Duration::from_millis(2500))? {
            ensure!(
                exit.success() || running,
                "Photoshop closed right after starting ({exit})"
            );
        } else {
            std::thread::spawn(move || {
                let _ = child.wait();
            });
        }
        Ok(())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (target, files);
        bail!("Photoshop unavailable")
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn large_discovery_results_cannot_block_a_child() {
        let mut command = Command::new("node");
        command.args(["-e", "process.stdout.write('a'.repeat(1024*1024))"]);
        assert_eq!(run(command, 10).unwrap().len(), 1024 * 1024);
    }
    #[test]
    fn reload_only_touches_confirmed_documents() {
        let a = PathBuf::from("/pages/A \"1\"\u{2028}.psd");
        let b = PathBuf::from("/pages/B's 2.psd");
        let c = PathBuf::from("/other/C.psd");
        let dirty = reload_script(&[&a, &b], false).unwrap();
        let confirmed = reload_script(&[&a, &b], true).unwrap();
        assert!(!dirty.contains('\u{2028}'));
        let mut command = Command::new("node");
        command
            .args(["-e", include_str!("../tests/check-reload.cjs")])
            .env("CHECK_PATHS", serde_json::to_string(&[a, b, c]).unwrap())
            .env("CHECK_RELOAD", dirty)
            .env("CHECK_CONFIRM", confirmed);
        assert_eq!(run(command, 10).unwrap(), "OK");
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn compile_apple_event_terminology_without_executing() {
        // This checks the dictionary of a local installation. Never launch
        // Photoshop or send an Apple event as part of the test suite.
        let Some(target) = installed()
            .into_iter()
            .find(|app| app.id.join("Contents/Resources/Photoshop.sdef").is_file())
        else {
            return;
        };
        let temp = tempfile::tempdir().unwrap();
        let script = temp.path().join("check.scpt");
        let result = Command::new("/usr/bin/osacompile")
            .arg("-o")
            .arg(&script)
            .arg("-e")
            .arg(apple_script(&target).unwrap())
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        assert!(script.metadata().unwrap().len() > 0);
        eprintln!("Compiled against {} ({})", target.name, target.version);
    }
}
