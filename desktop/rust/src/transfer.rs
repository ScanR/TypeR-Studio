//! One-shot import from scripts/migrate.cjs. Run with the final executable
//! so the data store belongs to the correct app, even on Apple platforms.
//! This page has no path to Studio's RPC, update client or regular web assets.
use crate::{
    assets::{Body, Reply, empty},
    util,
};
use anyhow::{Context, Result, ensure};
use serde_json::Value;
use std::{
    fs,
    io::Read,
    path::Path,
    time::{Duration, Instant},
};
use tao::{
    event::Event,
    event_loop::{ControlFlow, EventLoopBuilder},
    window::WindowBuilder,
};
use wry::{
    WebContext, WebViewBuilder,
    http::{Request, Response},
};

const INDEX:&[u8]=br#"<!doctype html><meta charset="utf-8"><title>TypeR</title><script src="import.js"></script>"#;
fn serve(root: &Path, request: Request<Vec<u8>>) -> Reply {
    let uri = request.uri();
    if request.method() != "GET" || !matches!(uri.host(), Some("app" | "typer.app")) {
        return empty(403);
    }
    let Some(name) = uri.path().strip_prefix("/transfer/") else {
        return empty(403);
    };
    let (mime, body): (&str, Body) = match name {
        "" => ("text/html", INDEX.into()),
        "import.js" => (
            "application/javascript",
            include_bytes!("../bridge/import.js").as_slice().into(),
        ),
        _ => {
            let manifest = name == "manifest.json";
            if !manifest
                && !name
                    .strip_suffix(".bin")
                    .is_some_and(|s| s.parse::<u32>().is_ok())
            {
                return empty(404);
            }
            let path = root.join(name);
            if !path.symlink_metadata().is_ok_and(|m| m.is_file()) {
                return empty(404);
            }
            let mut data = Vec::new();
            let limit = if manifest { 32 << 20 } else { 8 << 20 };
            if fs::File::open(path)
                .and_then(|f| f.take(limit + 1).read_to_end(&mut data))
                .is_err()
                || data.len() > limit as usize
            {
                return empty(413);
            }
            ("application/octet-stream", data.into())
        }
    };
    Response::builder()
        .header("Content-Type", mime)
        .header("Cache-Control", "no-store")
        .header(
            "Content-Security-Policy",
            "default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
        )
        .body(body)
        .unwrap()
}

pub fn run() -> Result<()> {
    let stage = std::env::var_os("TYPER_TRANSFER_STAGE").context("Use scripts/migrate.cjs")?;
    let root = fs::canonicalize(stage)?;
    ensure!(
        root.join("manifest.json").is_file()
            && root.join("export.lock").is_file()
            && !root.join("receipt.json").exists(),
        "Invalid migration"
    );
    let profile = util::profile()?;
    let lock = fs::File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(profile.join("instance.lock"))?;
    lock.try_lock()
        .context("Close TypeR Studio Rust before importing")?;
    #[allow(unused_mut)]
    let mut events = EventLoopBuilder::<Value>::with_user_event().build();
    #[cfg(target_os = "macos")]
    {
        use tao::platform::macos::{ActivationPolicy, EventLoopExtMacOS};
        events.set_activation_policy(ActivationPolicy::Accessory);
        events.set_activate_ignoring_other_apps(false);
        events.set_dock_visibility(false);
    }
    let proxy = events.create_proxy();
    let window = WindowBuilder::new()
        .with_visible(false)
        .with_focused(false)
        .build(&events)?;
    let mut context = WebContext::new(Some(profile.join("WebView")));
    let receipt = root.join("receipt.json");
    let view = WebViewBuilder::new_with_web_context(&mut context)
        .with_background_throttling(wry::BackgroundThrottlingPolicy::Disabled)
        .with_devtools(false)
        .with_focused(false)
        .with_custom_protocol("typer".into(), move |_, r| serve(&root, r))
        .with_navigation_handler(|s| {
            matches!(
                s.as_str(),
                "typer://app/transfer/" | "https://typer.app/transfer/" | "about:blank"
            )
        })
        .with_ipc_handler(move |req| {
            if req.body().len() < 2048
                && let Ok(value) = serde_json::from_str::<Value>(req.body())
            {
                let _ = proxy.send_event(value);
            }
        })
        .with_url("typer://app/transfer/");
    #[cfg(target_os = "macos")]
    let view = {
        use wry::WebViewBuilderExtDarwin;
        if objc2::available!(macos = 14.0) {
            view.with_data_store_identifier(crate::window::store_id(&profile))
        } else {
            ensure!(
                std::env::var_os("TYPER_USER_DATA").is_none(),
                "Only the default profile is persistent on Ventura"
            );
            view
        }
    };
    #[cfg(target_os = "windows")]
    let view = {
        use wry::WebViewBuilderExtWindows;
        view.with_https_scheme(true)
    };
    #[cfg(target_os = "linux")]
    let view = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        view.build_gtk(window.default_vbox().context("Missing WebKit window")?)?
    };
    #[cfg(not(target_os = "linux"))]
    let view = view.build(&window)?;
    let mut exit = None;
    let limit = Instant::now() + Duration::from_secs(30 * 60);
    #[cfg(target_os = "linux")]
    let mut wakeup = crate::wakeup::Wakeup::default();
    events.run(move |e, _, flow| {
        let _keep = (&view, &window, &context, &lock);
        if let Event::UserEvent(result) = e
            && exit.is_none()
        {
            if util::write_json(&receipt, &result).is_err() {
                *flow = ControlFlow::ExitWithCode(1);
                return;
            }
            // Let the backing store finish persisting localStorage as well
            // as the completed IndexedDB transactions before exiting.
            exit = Some((
                Instant::now() + Duration::from_secs(1),
                if result["ok"] == true { 0 } else { 1 },
            ));
        }
        let (deadline, status) = exit.unwrap_or((limit, 1));
        *flow = if Instant::now() >= deadline {
            ControlFlow::ExitWithCode(status)
        } else {
            ControlFlow::WaitUntil(deadline)
        };
        #[cfg(target_os = "linux")]
        wakeup.schedule(flow);
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn narrow_protocol() {
        use super::*;
        let folder = tempfile::tempdir().unwrap();
        fs::write(folder.path().join("1.bin"), [10, 12, 14]).unwrap();
        fs::write(folder.path().join("other.bin"), b"private").unwrap();
        for (path, status) in [
            ("1.bin", 200),
            ("missing", 404),
            ("other.bin", 404),
            ("../1.bin", 404),
            ("000/1.bin", 404),
            ("%2e%2e/1.bin", 404),
        ] {
            let req = Request::builder()
                .uri(format!("typer://app/transfer/{path}"))
                .body(Vec::new())
                .unwrap();
            assert_eq!(serve(folder.path(), req).status(), status);
        }
    }
}
