//! Sign-in lives in two isolated webviews. These views never register the
//! editor scheme. Only account state, quota and bounded image results cross
//! back, scoped by a fresh per-window nonce and a pending request number.
use crate::{Message, util::*, window::emit};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tao::{
    dpi::LogicalSize,
    event_loop::{EventLoopProxy, EventLoopWindowTarget},
    window::{Window, WindowBuilder, WindowId},
};
use url::Url;
use wry::{NewWindowResponse, WebContext, WebView, WebViewBuilder};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Provider {
    Gemini,
    Firefly,
}
impl Provider {
    fn label(self) -> &'static str {
        match self {
            Self::Gemini => "gemini",
            Self::Firefly => "firefly",
        }
    }
    fn title(self) -> &'static str {
        match self {
            Self::Gemini => "Google Gemini",
            Self::Firefly => "Adobe Firefly",
        }
    }
    fn auth_error(self) -> &'static str {
        match self {
            Self::Gemini => "googleauth",
            Self::Firefly => "adobeauth",
        }
    }
    fn limit(self) -> usize {
        match self {
            Self::Gemini => 2,
            Self::Firefly => 3,
        }
    }
    fn origin(self) -> &'static str {
        match self {
            Self::Gemini => "https://gemini.google.com",
            Self::Firefly => "https://firefly.adobe.com",
        }
    }
    fn home(self, connect: bool) -> &'static str {
        match self {
            Self::Gemini if connect => {
                "https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fgemini.google.com%2Fapp"
            }
            Self::Gemini => "https://gemini.google.com/app",
            Self::Firefly => "https://firefly.adobe.com/generate/image?view=edit",
        }
    }
    fn script(self) -> Result<String> {
        let packed: &[u8] = match self {
            Self::Gemini => include_bytes!(concat!(env!("OUT_DIR"), "/gemini.br")),
            Self::Firefly => include_bytes!(concat!(env!("OUT_DIR"), "/firefly.br")),
        };
        Ok(String::from_utf8(crate::assets::unpack(packed)?)?)
    }
    fn allows(self, address: &str) -> bool {
        let Ok(url) = Url::parse(address) else {
            return false;
        };
        let Some(host) = url.host_str() else {
            return false;
        };
        if url.scheme() != "https"
            || url.port().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return false;
        }
        let under = |domain: &str| {
            host == domain || host.strip_suffix(domain).is_some_and(|s| s.ends_with('.'))
        };
        match self {
            Self::Firefly => {
                host == "sso.behance.net"
                    || [
                        "adobe.com",
                        "adobelogin.com",
                        "adobe.io",
                        "google.com",
                        "apple.com",
                        "facebook.com",
                        "microsoftonline.com",
                        "live.com",
                    ]
                    .into_iter()
                    .any(under)
            }
            Self::Gemini => {
                if under("google.com") || host == "accounts.youtube.com" {
                    return true;
                }
                let Some(tld) = host
                    .strip_prefix("accounts.google.")
                    .or_else(|| host.strip_prefix("www.google."))
                else {
                    return false;
                };
                let mut pieces = tld.split('.');
                let country = |p: &str| p.len() == 2 && p.bytes().all(|b| b.is_ascii_lowercase());
                let first = pieces.next().unwrap();
                (country(first) || first == "com")
                    && pieces.next().is_none_or(country)
                    && pieces.next().is_none()
            }
        }
    }
}

struct Login {
    view: WebView,
    window: Window,
    _context: WebContext,
    nonce: String,
    origin: String,
    storage: PathBuf,
    #[cfg(target_os = "macos")]
    store: [u8; 16],
}
impl Login {
    fn open(
        service: Provider,
        events: &EventLoopWindowTarget<Message>,
        storage: PathBuf,
        connect: bool,
        _testing: bool,
        proxy: EventLoopProxy<Message>,
    ) -> Result<Self> {
        fs::create_dir_all(&storage)?;
        let mut context = WebContext::new(Some(storage.clone()));
        let window = WindowBuilder::new()
            .with_title(service.title())
            .with_visible(false)
            .with_inner_size(LogicalSize::new(1000, 790))
            .build(events)?;
        let nonce = token();
        let origin = service.origin().to_owned();
        let url = service.home(connect).to_owned();
        let source = service.script()?;
        #[cfg(feature = "automation")]
        let (origin, url, source) = if _testing {
            let port = std::env::var("TYPER_TEST_ACCOUNT_PORT")
                .context("No account test fixture")?
                .parse::<u16>()?;
            let local = format!("http://127.0.0.1:{port}");
            let source = source.replace(service.origin(), &local);
            (
                local.clone(),
                format!("{local}/{}", service.label()),
                source,
            )
        } else {
            (origin, url, source)
        };
        let script = format!(
            r#"(()=>{{"use strict";const origin={},nonce={},provider={};
            if(window!==top || location.origin!==origin)return;
            {source}
        }})();"#,
            json!(origin),
            json!(nonce),
            json!(service.label())
        );
        let secret = nonce.clone();
        let local = origin.clone();
        let builder = WebViewBuilder::new_with_web_context(&mut context)
            .with_devtools(false)
            .with_background_throttling(wry::BackgroundThrottlingPolicy::Disabled)
            .with_initialization_script(script)
            .with_navigation_handler(move |uri| {
                uri == "about:blank"
                    || if _testing {
                        uri.starts_with(&format!("{local}/"))
                    } else {
                        service.allows(&uri)
                    }
            })
            .with_new_window_req_handler(move |uri, _| {
                if !_testing && (uri == "about:blank" || service.allows(&uri)) {
                    NewWindowResponse::Allow
                } else {
                    NewWindowResponse::Deny
                }
            })
            .with_download_started_handler(|_, _| false)
            .with_ipc_handler(move |request| {
                if request.body().len() > 46 * 1024 * 1024 {
                    return;
                }
                if let Ok(value) = serde_json::from_str::<Value>(request.body())
                    && value["nonce"] == secret
                {
                    let _ = proxy.send_event(Message::AccountResult(service, value));
                }
            })
            .with_url(url);
        #[cfg(target_os = "macos")]
        let store = crate::window::store_id(&storage);
        #[cfg(target_os = "macos")]
        // A provider can only clear its own data. Before Sonoma a private
        // provider session is the only way to isolate it from the editor.
        let builder = if objc2::available!(macos = 14.0) {
            use wry::WebViewBuilderExtDarwin;
            builder.with_data_store_identifier(store)
        } else {
            builder.with_incognito(true)
        };
        #[cfg(target_os = "linux")]
        let view = {
            use tao::platform::unix::WindowExtUnix;
            use wry::WebViewBuilderExtUnix;
            builder.build_gtk(window.default_vbox().unwrap())?
        };
        #[cfg(not(target_os = "linux"))]
        let view = builder.build(&window)?;
        Ok(Self {
            view,
            window,
            _context: context,
            origin,
            storage,
            nonce,
            #[cfg(target_os = "macos")]
            store,
        })
    }
    fn send(&self, command: &Value) -> Result<()> {
        let current = Url::parse(&self.view.url()?)?;
        ensure!(
            current.origin().ascii_serialization() == self.origin,
            "Not on the provider page"
        );
        self.view.evaluate_script(&format!(
            "if(location.origin==={})window.__typerProvider?.({},{});",
            json!(self.origin),
            json!(self.nonce),
            command
        ))?;
        Ok(())
    }
    fn erase(self) {
        let dir = self.storage.clone();
        #[cfg(target_os = "macos")]
        let store = self.store;
        let _ = self.view.clear_all_browsing_data();
        drop(self);
        #[cfg(target_os = "macos")]
        if objc2::available!(macos = 14.0) {
            use wry::WebViewExtDarwin;
            WebView::remove_data_store(&store, |_| {});
        }
        let _ = fs::remove_dir_all(dir);
    }
}

struct Pending {
    deadline: Instant,
    id: Option<String>,
}
struct Account {
    provider: Provider,
    proxy: EventLoopProxy<Message>,
    dir: PathBuf,
    testing: bool,
    login: Option<Login>,
    connected: bool,
    connecting: Vec<u64>,
    connection_limit: Option<Instant>,
    jobs: HashMap<u64, Pending>,
    pause: Option<(Instant, String)>,
}
fn reply(view: &WebView, seq: u64, result: Value) {
    emit(view, "account-reply", &json!({"seq":seq,"result":result}));
}
impl Account {
    fn new(provider: Provider, root: &Path, testing: bool, proxy: EventLoopProxy<Message>) -> Self {
        Self {
            provider,
            proxy,
            dir: root.join("accounts").join(provider.label()),
            login: None,
            testing,
            connected: false,
            connecting: vec![],
            connection_limit: None,
            jobs: HashMap::new(),
            pause: None,
        }
    }
    fn marker(&self) -> PathBuf {
        self.dir.join("session.json")
    }
    fn state(&self) -> Value {
        json!({"connected":self.connected,"connecting":!self.connecting.is_empty()})
    }
    fn announce(&self, view: &WebView) {
        emit(
            view,
            &format!("{}-state", self.provider.label()),
            &self.state(),
        );
    }
    fn open(&mut self, events: &EventLoopWindowTarget<Message>, visible: bool) -> Result<()> {
        if self.login.is_none() {
            let marker = read_json::<String>(&self.marker())
                .filter(|v| v.len() == 32 && v.bytes().all(|b| b.is_ascii_hexdigit()));
            if marker.is_none() && !visible {
                return Ok(());
            }
            let path = self.dir.join(marker.unwrap_or_else(token));
            self.login = Some(Login::open(
                self.provider,
                events,
                path,
                visible,
                self.testing,
                self.proxy.clone(),
            )?);
        }
        if visible
            && !self.testing
            && let Some(login) = &self.login
        {
            login.window.set_visible(true);
            login.window.set_minimized(false);
            login.window.set_focus();
        }
        Ok(())
    }
    fn finish_connect(&mut self, view: &WebView, ok: bool, kind: &str) {
        self.connection_limit = None;
        for seq in self.connecting.drain(..) {
            reply(
                view,
                seq,
                json!({"ok":ok,"kind":kind,"connected":ok,"connecting":false}),
            );
        }
        if let Some(login) = &self.login {
            login.window.set_visible(false);
        }
        self.announce(view);
    }
    fn cancel(&mut self, view: &WebView, seq: u64) {
        if let Some(job) = self.jobs.remove(&seq) {
            if let Some(login) = &self.login {
                let _ = login.send(&json!({"action":"cancel","seq":seq}));
            }
            reply(
                view,
                seq,
                if job.id.is_some() {
                    json!({"ok":false,"kind":"cancelled"})
                } else {
                    json!({"status":"unavailable"})
                },
            );
        }
    }
    fn close(&mut self, view: &WebView, erase: bool) {
        for seq in self.jobs.keys().copied().collect::<Vec<_>>() {
            self.cancel(view, seq);
        }
        self.connected = false;
        self.pause = None;
        self.finish_connect(view, false, "cancelled");
        if erase {
            let _ = fs::remove_file(self.marker());
        }
        if let Some(login) = self.login.take()
            && (erase || !self.marker().exists())
        {
            login.erase();
        }
    }
    fn handle(
        &mut self,
        events: &EventLoopWindowTarget<Message>,
        editor: &WebView,
        data: Value,
    ) -> Result<()> {
        let action = data["action"].as_str().context("Action")?;
        if action == "cancel" {
            if let Some((seq, _)) = self
                .jobs
                .iter()
                .find(|(_, j)| j.id.as_deref().is_some_and(|id| id == data["id"]))
            {
                self.cancel(editor, *seq);
            }
            return Ok(());
        }
        let seq = data["seq"].as_u64().context("Missing account request")?;
        match action {
            "connect" => {
                if self.connected {
                    reply(
                        editor,
                        seq,
                        json!({"ok":true,"connected":true,"connecting":false}),
                    );
                    return Ok(());
                }
                self.open(events, true)?;
                self.connecting.push(seq);
                self.connection_limit = Some(Instant::now() + Duration::from_secs(300));
                self.announce(editor);
            }
            "status" => {
                self.open(events, false)?;
                reply(editor, seq, self.state());
            }
            "disconnect" => {
                self.close(editor, true);
                reply(editor, seq, self.state());
            }
            "usage" | "credits" | "generate" => {
                let generation = action == "generate";
                if !self.connected {
                    reply(
                        editor,
                        seq,
                        if generation {
                            json!({"ok":false,"kind":self.provider.auth_error()})
                        } else {
                            json!({"status":"signedout"})
                        },
                    );
                    return Ok(());
                }
                let id = if generation {
                    let id = data["id"].as_str().context("Generation id")?;
                    ensure!(
                        id.strip_prefix(self.provider.label())
                            .and_then(|s| s.strip_prefix('-'))
                            .is_some_and(|s| !s.is_empty()
                                && s.len() <= 20
                                && s.bytes().all(|b| b.is_ascii_digit())),
                        "Invalid generation id"
                    );
                    let busy = self.jobs.values().filter(|j| j.id.is_some()).count()
                        >= self.provider.limit()
                        || self.jobs.values().any(|j| j.id.as_deref() == Some(id));
                    if busy {
                        reply(
                            editor,
                            seq,
                            json!({"ok":false,"kind":"busy","message":"Busy"}),
                        );
                        return Ok(());
                    }
                    if let Some((until, kind)) = &self.pause
                        && Instant::now() < *until
                    {
                        reply(
                            editor,
                            seq,
                            json!({"ok":false,"kind":kind,"message":"Please wait before retrying."}),
                        );
                        return Ok(());
                    }
                    Some(id.to_owned())
                } else {
                    None
                };
                self.login.as_ref().context("Not signed in")?.send(&data)?;
                let timeout = if generation { 16 * 60 } else { 30 };
                self.jobs.insert(
                    seq,
                    Pending {
                        deadline: Instant::now() + Duration::from_secs(timeout),
                        id,
                    },
                );
            }
            _ => bail!("Unknown account operation"),
        }
        Ok(())
    }
    fn answer(&mut self, editor: &WebView, mut packet: Value) {
        let Some(login) = &self.login else {
            return;
        };
        if packet["nonce"] != login.nonce {
            return;
        }
        if let Some(connected) = packet["connected"].as_bool() {
            if connected == self.connected {
                return;
            }
            self.connected = connected;
            if connected {
                if let Some(id) = login.storage.file_name().and_then(|v| v.to_str()) {
                    let _ = write_json(&self.marker(), &id);
                }
                self.finish_connect(editor, true, "");
            } else {
                let _ = fs::remove_file(self.marker());
                self.announce(editor);
            }
            return;
        }
        let Some(seq) = packet["seq"].as_u64() else {
            return;
        };
        let Some(job) = self.jobs.remove(&seq) else {
            return;
        };
        let mut result = packet["result"].take();
        if job.id.is_none() {
            if result["status"] != "ready" {
                reply(editor, seq, json!({"status":"unavailable"}));
                return;
            }
            let mut info = json!({"status":"ready","updatedAt":now()});
            if self.provider == Provider::Gemini {
                for key in ["hours", "week"] {
                    info[key] = quota(&result[key]);
                }
            } else {
                info = quota(&result);
                if info.is_null() {
                    info = json!({"status":"unavailable"});
                } else {
                    info["status"] = json!("ready");
                    info["updatedAt"] = json!(now());
                }
            }
            reply(editor, seq, info);
        } else if result["ok"] == true {
            let value = result["value"].take();
            if value.as_str().is_some_and(|s| {
                s.len() <= 44_739_244
                    && (s.starts_with("iVBORw0KGgo")
                        || s.starts_with("/9j/")
                        || s.starts_with("UklGR"))
            }) {
                reply(
                    editor,
                    seq,
                    json!({"ok":true,"value":value,"reduced":result["reduced"]==true}),
                );
            } else {
                reply(editor, seq, json!({"ok":false,"kind":"noimage"}));
            }
        } else {
            let kind = result["kind"]
                .as_str()
                .filter(|s| s.len() < 32 && s.bytes().all(|c| c.is_ascii_lowercase()))
                .unwrap_or("network");
            if self.provider == Provider::Gemini && matches!(kind, "quota" | "blocked") {
                self.pause = Some((Instant::now() + Duration::from_secs(900), kind.to_owned()));
            }
            if kind == self.provider.auth_error() {
                self.connected = false;
                self.announce(editor);
                if self.jobs.is_empty() {
                    let _ = login.view.reload();
                }
            }
            let message = result["message"]
                .as_str()
                .unwrap_or("")
                .chars()
                .take(500)
                .collect::<String>();
            reply(
                editor,
                seq,
                json!({"ok":false,"kind":kind,"message":message,"rate":false}),
            );
        }
    }
    fn tick(&mut self, view: &WebView) -> Option<Instant> {
        let now = Instant::now();
        if self.connection_limit.is_some_and(|t| t <= now) {
            self.finish_connect(view, false, self.provider.auth_error());
        }
        let expired = self
            .jobs
            .iter()
            .filter(|(_, job)| job.deadline <= now)
            .map(|(&seq, _)| seq)
            .collect::<Vec<_>>();
        for seq in expired {
            self.cancel(view, seq);
        }
        self.jobs
            .values()
            .map(|j| j.deadline)
            .chain(self.connection_limit)
            .min()
    }
}
fn quota(data: &Value) -> Value {
    let (Some(remaining), Some(total)) = (data["remaining"].as_f64(), data["total"].as_f64())
    else {
        return Value::Null;
    };
    if remaining < 0. || total < 0. {
        return Value::Null;
    }
    json!({"remaining":data["remaining"],"total":data["total"],"resetAt":data["resetAt"].as_str().filter(|s|s.len()<=32)})
}

pub struct Accounts([Account; 2]);
impl Accounts {
    pub fn new(studio: &crate::protocol::Studio) -> Self {
        Self(
            [Provider::Firefly, Provider::Gemini]
                .map(|p| Account::new(p, &studio.profile, studio.testing, studio.proxy.clone())),
        )
    }
    pub fn action(
        &mut self,
        events: &EventLoopWindowTarget<Message>,
        editor: &WebView,
        data: Value,
    ) {
        if let Some(account) = self
            .0
            .iter_mut()
            .find(|a| data["provider"] == a.provider.label())
        {
            let seq = data["seq"].as_u64();
            if account.handle(events, editor, data).is_err()
                && let Some(seq) = seq
            {
                reply(
                    editor,
                    seq,
                    json!({"ok":false,"kind":"network","connected":false,"connecting":false}),
                );
            }
        }
    }
    pub fn result(&mut self, editor: &WebView, provider: Provider, packet: Value) {
        if let Some(account) = self.0.iter_mut().find(|a| a.provider == provider) {
            account.answer(editor, packet);
        }
    }
    pub fn close_window(&mut self, editor: &WebView, id: WindowId) {
        if let Some(account) = self
            .0
            .iter_mut()
            .find(|a| a.login.as_ref().is_some_and(|w| w.window.id() == id))
        {
            account.close(editor, false);
        }
    }
    pub fn close(&mut self, editor: &WebView) {
        for account in &mut self.0 {
            if account.login.is_some() {
                account.close(editor, false);
            }
        }
    }
    pub fn tick(&mut self, view: &WebView) -> Option<Instant> {
        self.0.iter_mut().filter_map(|a| a.tick(view)).min()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sessions_stay_separate() {
        for provider in [Provider::Gemini, Provider::Firefly] {
            assert!(provider.allows(provider.home(true)));
            assert!(provider.allows(provider.home(false)));
            for addr in [
                "typer://app/web/",
                "http://google.com/",
                "https://google.com.invalid/",
                "https://evil@google.com",
                "https://google.com:444/",
                "file:///tmp/x",
            ] {
                assert!(!provider.allows(addr));
            }
        }
        assert!(!Provider::Gemini.allows(Provider::Firefly.origin()));
        assert!(Provider::Gemini.allows("https://accounts.google.co.uk"));
        assert!(!Provider::Firefly.allows("https://not.behance.net"));
    }
}
