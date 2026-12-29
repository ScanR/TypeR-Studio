use crate::{Message, assets::mime, protocol::Studio, util::*};
use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{cell::Cell, path::Path, sync::Arc};
use tao::{
    dpi::{LogicalSize, PhysicalPosition},
    event_loop::EventLoop,
    window::{Window, WindowBuilder},
};
use wry::{DragDropEvent, NewWindowResponse, WebContext, WebView, WebViewBuilder};

#[cfg(not(target_os = "windows"))]
const ORIGIN: &str = "typer://app";
#[cfg(target_os = "windows")]
const ORIGIN: &str = "https://typer.app";

#[derive(Serialize, Deserialize, Copy, Clone)]
struct Bounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
}

pub fn save_bounds(window: &Window, profile: &Path) {
    if window.is_minimized() || window.fullscreen().is_some() {
        return;
    }
    let Ok(position) = window.outer_position() else {
        return;
    };
    let size: LogicalSize<u32> = window.inner_size().to_logical(window.scale_factor());
    let bounds = Bounds {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
        maximized: window.is_maximized(),
    };
    let _ = write_json(&profile.join("window.json"), &bounds);
}

pub fn build_window(events: &EventLoop<Message>, studio: &Studio) -> Result<Window> {
    let saved = read_json::<Bounds>(&studio.profile.join("window.json")).filter(|b| {
        (800..=16384).contains(&b.width)
            && (500..=16384).contains(&b.height)
            && events.available_monitors().any(|m| {
                let p = m.position();
                let size = m.size();
                b.x >= p.x - 100
                    && b.y >= p.y - 10
                    && b.x < (p.x + size.width as i32 - 160)
                    && b.y < (p.y + size.height as i32 - 80)
            })
    });
    let display = events
        .primary_monitor()
        .map(|m| m.size().to_logical::<f64>(m.scale_factor()))
        .unwrap_or(LogicalSize::new(1536., 960.));
    let mut size = LogicalSize::new(
        (display.width * 0.92).round().clamp(800., 1600.),
        (display.height * 0.92).round().clamp(500., 1000.),
    );
    let mut builder = WindowBuilder::new()
        .with_title("TypeR Studio")
        .with_background_color((35, 33, 33, 255))
        .with_visible(false)
        .with_focused(!studio.testing)
        .with_min_inner_size(LogicalSize::new(800, 500));
    if studio.testing {
        size = LogicalSize::new(1280., 800.);
        #[cfg(feature = "automation")]
        {
            let options = crate::automation::options();
            size.width = options["w"].as_f64().unwrap_or(1280.).clamp(300., 4096.);
            size.height = options["h"].as_f64().unwrap_or(800.).clamp(320., 4096.);
            builder = builder.with_min_inner_size(LogicalSize::new(300, 320));
        }
    } else if let Some(b) = saved {
        builder = builder
            .with_position(PhysicalPosition::new(b.x, b.y))
            .with_maximized(b.maximized);
        size = LogicalSize::new(b.width as f64, b.height as f64);
    }
    #[cfg(target_os = "macos")]
    let builder = {
        use tao::platform::macos::WindowBuilderExtMacOS;
        builder
            .with_title_hidden(true)
            .with_titlebar_transparent(true)
            .with_fullsize_content_view(true)
    };
    #[cfg(windows)]
    let builder = {
        use tao::{
            platform::windows::{IconExtWindows, WindowBuilderExtWindows},
            window::Icon,
        };
        builder
            .with_window_icon(
                Icon::from_resource(1, Some(tao::dpi::PhysicalSize::new(32, 32))).ok(),
            )
            .with_taskbar_icon(Icon::from_resource(1, None).ok())
    };
    let window = builder.with_inner_size(size).build(events)?;
    #[cfg(all(feature = "automation", target_os = "macos"))]
    if studio.testing {
        // Keep real display-link frames running while the tester works in
        // another app. This window accepts no clicks and never takes focus.
        use tao::platform::macos::WindowExtMacOS;
        let native = unsafe { &*window.ns_window().cast::<objc2_app_kit::NSWindow>() };
        native.setIgnoresMouseEvents(true);
        native.setAlphaValue(0.01);
        native.setHidesOnDeactivate(false);
        window.set_always_on_top(true);
        window.set_visible_on_all_workspaces(true);
    }
    Ok(window)
}

pub fn emit(wv: &WebView, event: &str, value: &Value) {
    let _ = wv.evaluate_script(&format!(
        "if(location.origin==={})window.__typerEvent?.({},{value});",
        json!(ORIGIN),
        json!(event)
    ));
}

pub fn menu(wv: &WebView, studio: &Studio, action: &Value) {
    if cfg!(windows) {
        emit(wv, "menu", action);
        return;
    }
    let _ = wv.evaluate_script(&format!(
        "if(location.origin==={} && ['/web/','/web/index.html'].includes(location.pathname))window.__typerMenu?.({action},{});",
        json!(ORIGIN), json!(studio.menu_key)
    ));
}

fn outside(link: &str) {
    if url::Url::parse(link).is_ok_and(|url| matches!(url.scheme(), "https" | "http" | "mailto")) {
        let _ = open::that_detached(link);
    }
}

// A CPU renderer pays for each transfer between a Canvas2D backing
// store and the compositor, even when both are running on the same CPU.
// Keep GL and compositing available for transitions and other views.
fn software_display() -> bool {
    if !cfg!(target_os = "linux") {
        return false;
    }
    if let Ok(value) = std::env::var("LIBGL_ALWAYS_SOFTWARE") {
        return matches!(
            value.to_ascii_lowercase().as_str(),
            "1" | "yes" | "true" | "on"
        );
    }
    if let Ok(driver) = std::env::var("GALLIUM_DRIVER") {
        return matches!(driver.as_str(), "llvmpipe" | "softpipe");
    }
    // A local X server with no render devices (e.g. Xvfb). Do not
    // infer the renderer from device paths over X forwarding.
    std::env::var("DISPLAY").is_ok_and(|name| name.starts_with(':'))
        && std::env::var_os("WAYLAND_DISPLAY").is_none()
        && ["/dev/dri", "/dev/nvidiactl"]
            .iter()
            .all(|node| matches!(Path::new(node).try_exists(), Ok(false)))
}

pub fn init(studio: &Studio) -> Result<String> {
    let platform = if cfg!(target_os = "macos") {
        "mac"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    };
    let version = env!("CARGO_PKG_VERSION");
    let mut setup = format!(
        r#"(()=>{{"use strict";
    const origin={origin};
    if (location.origin!==origin || window!==top || !["/web/","/web/index.html"].includes(location.pathname)) return;
    const platform="{platform}", credential="{session}", menuKey="{menu_key}", nativeInstaller={installer};
    const softwareDisplay={software};
    const ua = navigator.userAgent+" TypeRStudio/{version}";
    Object.defineProperty(navigator,"userAgent",{{value:ua}});
    "#,
        origin = json!(ORIGIN),
        session = studio.credential,
        menu_key = studio.menu_key,
        software = software_display(),
        installer = json!(studio.updates.native.installer)
    );
    #[allow(unused_mut)]
    let mut code = crate::assets::unpack(include_bytes!(concat!(env!("OUT_DIR"), "/editor.br")))?;
    #[cfg(feature = "automation")]
    if let Some(file) = std::env::var_os("TYPER_TEST_EDITOR").filter(|_| studio.testing) {
        code = std::fs::read(file)?;
    }
    setup.reserve_exact(code.len() + 8);
    setup.push_str(std::str::from_utf8(&code)?);
    #[cfg(feature = "automation")]
    if studio.testing {
        let options = crate::automation::options();
        if options["harness"] == true {
            setup=setup.replace("Object.defineProperty(window,\"TypeRDesktop\",{value:desktop});",
                "Object.defineProperty(window,\"TypeRDesktop\",{get:()=>desktop,set:mock=>Object.assign(desktop,mock),configurable:true});");
        }
        setup.push_str(&format!("const testOptions={options};\n"));
        setup.push_str(include_str!("../bridge/automation.js"));
    }
    setup.push_str("})();");
    Ok(setup)
}

#[cfg(target_os = "macos")]
pub fn store_id(path: &Path) -> [u8; 16] {
    use sha2::{Digest, Sha256};
    Sha256::digest(path.as_os_str().as_encoded_bytes())[..16]
        .try_into()
        .unwrap()
}

pub fn build_view(
    studio: &Arc<Studio>,
    window: &Window,
    context: &mut WebContext,
    setup: String,
) -> Result<WebView> {
    let ipc = studio.proxy.clone();
    let secret = studio.credential.clone();
    let drop_proxy = studio.proxy.clone();
    #[allow(unused_mut)]
    let mut url = String::from("typer://app/web/");
    #[cfg(feature = "automation")]
    if studio.testing {
        let options = crate::automation::options();
        let lang = options["lang"].as_str().unwrap_or("en");
        let query = options["query"].as_str().unwrap_or("");
        url.push_str(&format!("?lang={lang}{query}"));
    }
    let dragging = Cell::new(false);
    let builder = WebViewBuilder::new_with_web_context(context);
    #[cfg(feature = "automation")]
    let builder = if studio.testing {
        let options = crate::automation::options();
        if let Some(script) = options["frameInit"].as_str() {
            builder.with_initialization_script_for_main_only(
                format!(
                    "if(location.origin==={} && window!==top){{({script})();}}",
                    json!(ORIGIN)
                ),
                false,
            )
        } else {
            builder
        }
    } else {
        builder
    };
    let builder = builder
        .with_background_color((35, 33, 33, 255))
        .with_focused(!studio.testing)
        .with_background_throttling(wry::BackgroundThrottlingPolicy::Disabled)
        .with_devtools(cfg!(debug_assertions))
        .with_asynchronous_custom_protocol("typer".into(), studio.protocol())
        .with_initialization_script(setup)
        .with_initialization_script_for_main_only(
            format!(
                "(()=>{{const origin={};{}}})();",
                json!(ORIGIN),
                include_str!("../bridge/panel.js")
            ),
            false,
        )
        .with_ipc_handler(move |req| {
            let Ok(mut envelope) = serde_json::from_str::<Value>(req.body()) else {
                return;
            };
            if envelope["credential"] != secret {
                return;
            }
            let Some(method) = envelope["method"].as_str().map(str::to_owned) else {
                return;
            };
            let _ = ipc.send_event(Message::Page(method, envelope["value"].take()));
        })
        .with_navigation_handler(|url| {
            if url == "about:blank"
                || url.starts_with("typer://app/web/")
                || url.starts_with(&format!("{ORIGIN}/web/"))
            {
                return true;
            }
            outside(&url);
            false
        })
        .with_new_window_req_handler(|url, _| {
            outside(&url);
            NewWindowResponse::Deny
        })
        .with_drag_drop_handler(move |event| {
            let external = match &event {
                DragDropEvent::Enter { paths, .. } => {
                    dragging.set(!paths.is_empty());
                    dragging.get()
                }
                DragDropEvent::Drop { paths, .. } => {
                    dragging.set(false);
                    !paths.is_empty()
                }
                DragDropEvent::Leave => dragging.replace(false),
                _ => dragging.get(),
            };
            if external {
                let _ = drop_proxy.send_event(Message::Drag(event));
            }
            external
        })
        .with_url(url);
    #[cfg(target_os = "macos")]
    let builder = {
        use wry::WebViewBuilderExtDarwin;
        let crash = studio.proxy.clone();
        // Ventura has one persistent store per application. An explicit
        // scratch profile must never read or write the default user's data.
        let builder = if objc2::available!(macos = 14.0) {
            builder.with_data_store_identifier(store_id(&studio.profile))
        } else {
            builder.with_incognito(std::env::var_os("TYPER_USER_DATA").is_some())
        };
        builder
            .with_traffic_light_inset(tao::dpi::LogicalPosition::new(10, 8))
            .with_on_web_content_process_terminate_handler(move || {
                let _ = crash.send_event(Message::Crashed);
            })
    };
    #[cfg(target_os = "windows")]
    let builder = {
        use wry::WebViewBuilderExtWindows;
        builder.with_https_scheme(true)
    };
    #[cfg(target_os = "linux")]
    let view = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        builder.build_gtk(window.default_vbox().unwrap())?
    };
    #[cfg(not(target_os = "linux"))]
    let view = builder.build(window)?;
    #[cfg(all(target_os = "macos", feature = "high-refresh"))]
    crate::refresh::configure(&view);
    #[cfg(target_os = "linux")]
    {
        use webkit2gtk::WebViewExt;
        use wry::WebViewExtUnix;
        let crash = studio.proxy.clone();
        view.webview().connect_web_process_terminated(move |_, _| {
            let _ = crash.send_event(Message::Crashed);
        });
    }
    #[cfg(windows)]
    {
        use webview2_com::{Microsoft::Web::WebView2::Win32::*, ProcessFailedEventHandler};
        use wry::WebViewExtWindows;
        let crash = studio.proxy.clone();
        // WebView2 restarts auxiliary/GPU processes on its own. Only a
        // terminated renderer warrants reloading the document from recovery.
        let callback = ProcessFailedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                unsafe {
                    args.ProcessFailedKind(&mut kind)?;
                }
                match kind {
                    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => {
                        let _ = crash.send_event(Message::Crashed);
                    }
                    COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => {
                        let _ = crash.send_event(Message::Page("restart".into(), Value::Null));
                    }
                    _ => {}
                }
            }
            Ok(())
        }));
        let mut token = 0;
        let permission =
            webview2_com::PermissionRequestedEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                    unsafe {
                        args.PermissionKind(&mut kind)?;
                        if kind == COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ {
                            let mut uri = Default::default();
                            args.Uri(&mut uri)?;
                            let source = webview2_com::take_pwstr(uri);
                            let decision = if source.starts_with(&format!("{ORIGIN}/web/")) {
                                COREWEBVIEW2_PERMISSION_STATE_ALLOW
                            } else {
                                COREWEBVIEW2_PERMISSION_STATE_DENY
                            };
                            args.SetState(decision)?;
                        }
                    }
                }
                Ok(())
            }));
        unsafe {
            view.webview().add_ProcessFailed(&callback, &mut token)?;
            view.webview()
                .add_PermissionRequested(&permission, &mut token)?;
        }
    }
    Ok(view)
}

// Finder and Explorer often retain keyboard focus until after a drop.
// Sample Alt/Option at drop time, before asynchronous file reads start.
pub fn drop_alt() -> bool {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSEvent, NSEventModifierFlags};
        NSEvent::modifierFlags_class().contains(NSEventModifierFlags::Option)
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_MENU};
        unsafe { GetKeyState(VK_MENU as i32) < 0 }
    }
    #[cfg(target_os = "linux")]
    {
        use gtk::gdk::{Display, Keymap, ModifierType};
        Display::default()
            .and_then(|d| Keymap::for_display(&d))
            .is_some_and(|k| k.modifier_state() & ModifierType::MOD1_MASK.bits() != 0)
    }
}
pub fn drag(event: DragDropEvent, studio: &Studio, window: &Window, view: &WebView, alt: bool) {
    let (kind, position, handles) = match event {
        DragDropEvent::Enter { paths, position } => (
            "dragenter",
            position,
            paths.iter().map(|p| json!({"type":mime(p)})).collect(),
        ),
        DragDropEvent::Over { position } => ("dragover", position, Vec::new()),
        DragDropEvent::Leave => ("dragleave", (0, 0), Vec::new()),
        DragDropEvent::Drop { paths, position } => match studio.files.grant(&paths, true, false) {
            Ok(rows) => ("drop", position, rows),
            Err(err) => {
                log(&studio.profile, err);
                ("dragleave", position, Vec::new())
            }
        },
        _ => return,
    };
    let scale = if cfg!(target_os = "windows") {
        window.scale_factor()
    } else {
        1.
    };
    emit(
        view,
        "drag",
        &json!({"type":kind,"position":[position.0 as f64/scale,position.1 as f64/scale],"handles":handles,"altKey":alt}),
    );
}
#[cfg(windows)]
pub fn caption(window: &Window, colors: &Value) {
    use tao::platform::windows::WindowExtWindows;
    use windows_sys::Win32::Graphics::Dwm::{
        DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR, DwmSetWindowAttribute,
    };
    for (field, attribute) in [
        ("color", DWMWA_CAPTION_COLOR),
        ("symbolColor", DWMWA_TEXT_COLOR),
    ] {
        if let Some(hex) = colors[field].as_str().and_then(|s| s.strip_prefix('#'))
            && hex.len() == 6
            && let Ok(rgb) = u32::from_str_radix(hex, 16)
        {
            let bgr = rgb.swap_bytes() >> 8;
            // SAFETY: this window is alive on its own event thread. DWM copies
            // the four-byte COLORREF synchronously; older systems ignore it.
            unsafe {
                DwmSetWindowAttribute(
                    window.hwnd() as _,
                    attribute as _,
                    (&raw const bgr).cast(),
                    4,
                );
            }
        }
    }
}
