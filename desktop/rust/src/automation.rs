// JSON Lines on inherited pipes only. Compiled out of normal and packaged builds.
use crate::Message;
use serde_json::{Value, json};
use std::io::{self, BufRead, Write};
use tao::event_loop::EventLoopProxy;

pub fn start(proxy: EventLoopProxy<Message>) {
    std::thread::spawn(move || {
        for line in io::stdin().lock().lines().map_while(Result::ok) {
            let Ok(command) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if proxy.send_event(Message::Test(command)).is_err() {
                return;
            }
        }
        let _ = proxy.send_event(Message::Page("test-exit".into(), Value::Null));
    });
}
pub fn report(event: &str, data: &Value) {
    let mut stdout = io::stdout().lock();
    let _ = writeln!(stdout, "{}", json!({"event":event,"data":data}));
    let _ = stdout.flush();
}
pub fn options() -> Value {
    std::env::var("TYPER_RUST_AUTOMATION")
        .ok()
        .and_then(|v| serde_json::from_str(&v).ok())
        .unwrap_or_default()
}

pub fn route(profile: &std::path::Path, path: &str) -> Option<crate::assets::Reply> {
    let file = path
        .strip_prefix("/web/")
        .or_else(|| path.strip_prefix("/"))?;
    if crate::util::leaf(file).is_err() || !file.ends_with(".js") {
        return None;
    }
    let content = std::fs::read(profile.join("fixtures").join(file)).ok()?;
    wry::http::Response::builder()
        .header("Cache-Control", "no-store")
        .header("Content-Type", "application/javascript")
        .body(content.into())
        .ok()
}
#[cfg(target_os = "linux")]
mod gtk_input;
#[cfg(target_os = "linux")]
pub(crate) use gtk_input::input;

// Events go directly to the test's own non-key window. No system input
// injection, cursor movement, screen recording or accessibility access.
#[cfg(target_os = "macos")]
pub fn input(view: &wry::WebView, cmd: &Value) -> bool {
    use objc2_app_kit::{NSEvent, NSEventModifierFlags as Mods, NSEventType as Kind};
    use objc2_foundation::{NSPoint, NSString};
    use wry::WebViewExtMacOS;
    let window = view.ns_window();
    let x = cmd["x"].as_f64().unwrap_or_default();
    let y = cmd["y"].as_f64().unwrap_or_default();
    let point = NSPoint::new(x, window.frame().size.height - y);
    let time = cmd["time"].as_f64().unwrap_or_default();
    let flags = Mods::from_bits_truncate(cmd["flags"].as_u64().unwrap_or_default() as _);
    let number = window.windowNumber();
    let name = cmd["event"].as_str().unwrap_or_default();
    if matches!(name, "side-down" | "side-up") {
        return crate::scroll::side_button(
            view,
            cmd["button"].as_i64().unwrap_or_default() as isize,
            name == "side-down",
            x,
            y,
            flags.bits(),
        );
    }
    let event = if matches!(name, "down" | "up") {
        let code = cmd["code"].as_u64().unwrap_or_default();
        let ch = NSString::from_str(cmd["char"].as_str().unwrap_or(""));
        let plain = NSString::from_str(cmd["plain"].as_str().unwrap_or(""));
        NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
            if name=="up"{Kind::KeyUp}else{Kind::KeyDown},point,flags,time,number,None,&ch,&plain,false,code as u16)
    } else {
        let kind = match name {
            "move" => Kind::MouseMoved,
            "drag" => Kind::LeftMouseDragged,
            "press" => Kind::LeftMouseDown,
            "release" => Kind::LeftMouseUp,
            "right-press" => Kind::RightMouseDown,
            "right-release" => Kind::RightMouseUp,
            "right-drag" => Kind::RightMouseDragged,
            _ => return false,
        };
        let clicks = cmd["clicks"].as_i64().unwrap_or(1) as isize;
        NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
            kind,point,flags,time,number,None,1,clicks,if name=="press"{1.0}else{0.0})
    };
    if let Some(event) = event {
        let web = view.webview();
        match name {
            "move" => web.mouseMoved(&event),
            "press" => web.mouseDown(&event),
            "release" => web.mouseUp(&event),
            "drag" => web.mouseDragged(&event),
            "right-press" => web.rightMouseDown(&event),
            "right-release" => web.rightMouseUp(&event),
            "right-drag" => web.rightMouseDragged(&event),
            _ => window.sendEvent(&event),
        }
        true
    } else {
        false
    }
}
// WKWebsiteDataStore lives outside our temporary directory. Destroy only a
// dedicated test profile after the last process in a restart test releases it.
#[cfg(target_os = "macos")]
pub fn temporary(profile: &std::path::Path) -> bool {
    let Some(parent) = profile.parent() else {
        return false;
    };
    profile.file_name().is_some_and(|s| s == "profile")
        && parent
            .file_name()
            .is_some_and(|s| s.to_string_lossy().starts_with("typer-rust-"))
        && std::env::temp_dir()
            .canonicalize()
            .is_ok_and(|base| parent.parent() == Some(base.as_path()))
}
#[cfg(target_os = "macos")]
pub fn discard_store(profile: &std::path::Path, events: tao::event_loop::EventLoop<Message>) -> ! {
    use tao::{event::Event, event_loop::ControlFlow};
    use wry::{WebView, WebViewExtDarwin};
    if !objc2::available!(macos = 14.0) {
        std::process::exit(0);
    }
    // Initialise the WebKit process pool and main run loop before using
    // the asynchronous removal API, without reopening the target store.
    let window = tao::window::WindowBuilder::new()
        .with_visible(false)
        .build(&events)
        .expect("cleanup window");
    let worker = wry::WebViewBuilder::new()
        .with_incognito(true)
        .build(&window)
        .expect("ephemeral webview");
    let mut id = Some(crate::window::store_id(profile));
    let proxy = events.create_proxy();
    events.run(move |event, _, flow| {
        let _retain = (&worker, &window);
        *flow = ControlFlow::Wait;
        if let Some(id) = id.take() {
            let proxy = proxy.clone();
            WebView::remove_data_store(&id, move |result| {
                if let Err(e) = result {
                    eprintln!("WebKit test store: {e}");
                }
                let _ = proxy.send_event(Message::Page("test-exit".into(), Value::Null));
            });
        }
        if matches!(event, Event::UserEvent(Message::Page(..))) {
            *flow = ControlFlow::Exit;
        }
    })
}
// Trusted input on the test WebView alone. Keep the command names fixed
// and wait for each callback before the native test driver sends another
// event. No remote debugging port or system-wide keys are involved.
#[cfg(windows)]
pub fn edge_input(view: &wry::WebView, cmd: &Value) {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows::core::{HSTRING, w};
    use wry::WebViewExtWindows;
    let id = cmd["id"].clone();
    let fail = || report("test-result", &serde_json::json!({"id":id,"value":false}));
    let name = match cmd["channel"].as_str() {
        Some("mouse") => w!("Input.dispatchMouseEvent"),
        Some("key") => w!("Input.dispatchKeyEvent"),
        Some("insert") => w!("Input.insertText"),
        _ => return fail(),
    };
    let params = HSTRING::from(cmd["params"].to_string());
    let reply = id.clone();
    let handler =
        CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, returned| {
            let ok = result.is_ok()
                && serde_json::from_str::<Value>(&returned).is_ok_and(|v| v.get("error").is_none());
            report("test-result", &serde_json::json!({"id":reply,"value":ok}));
            Ok(())
        }));
    // SAFETY: this runs inside the Tao event loop owning this WebView2
    // instance. The two strings stay valid through the synchronous call.
    if unsafe {
        view.webview()
            .CallDevToolsProtocolMethod(name, &params, &handler)
    }
    .is_err()
    {
        fail();
    }
}
