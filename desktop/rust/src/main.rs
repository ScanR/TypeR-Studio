#![cfg_attr(
    all(target_os = "windows", not(feature = "automation")),
    windows_subsystem = "windows"
)]
mod accelerator;
mod accounts;
mod archive;
mod assets;
#[cfg(feature = "automation")]
mod automation;
#[cfg(not(windows))]
mod clipboard;
mod engine;
mod export;
mod files;
mod flow;
mod fonts;
mod hyphens;
mod indesign;
mod instance;
mod local_ai;
#[cfg(target_os = "macos")]
mod menu;
mod models;
mod net;
mod photoshop;
mod picture;
mod presence;
mod presets;
mod protocol;
mod psd;
mod recovery;
#[cfg(all(target_os = "macos", feature = "high-refresh"))]
mod refresh;
mod release;
#[cfg(not(windows))]
mod sampler;
#[cfg(target_os = "macos")]
mod scroll;
mod tiff;
mod transfer;
mod updates;
mod upscale;
mod util;
#[cfg(target_os = "linux")]
mod wakeup;
mod window;

use anyhow::Result;
use protocol::Studio;
use serde_json::{Value, json};
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};
use tao::{
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
};
use util::*;
use window::emit;
use wry::{WebContext, WebView};

enum Message {
    Page(String, Value),
    AccountResult(accounts::Provider, Value),
    #[cfg(not(windows))]
    Clipboard(
        clipboard::Operation,
        crossbeam_channel::Sender<Result<protocol::Output>>,
    ),
    #[cfg(not(windows))]
    Sample(sampler::Request),
    Launch(instance::Launch),
    Pick(Value, crossbeam_channel::Sender<Vec<PathBuf>>),
    Drag(wry::DragDropEvent),
    Crashed,
    #[cfg(target_os = "macos")]
    Close,
    Update,
    Emit(&'static str, Value),
    #[cfg(feature = "automation")]
    Test(Value),
}

fn main() {
    if std::env::args_os()
        .nth(1)
        .is_some_and(|s| s == "--licenses")
    {
        let mut output = std::io::stdout().lock();
        if assets::notices()
            .and_then(|text| std::io::Write::write_all(&mut output, text.as_bytes()))
            .is_err()
        {
            std::process::exit(1);
        }
        return;
    }
    if std::env::args_os()
        .nth(1)
        .is_some_and(|s| s == "--import-electron")
    {
        if let Err(error) = transfer::run() {
            eprintln!("TypeR Studio import: {error:#}");
            std::process::exit(1);
        }
        return;
    }
    if std::env::args_os()
        .nth(1)
        .is_some_and(|s| s == "--local-engine")
    {
        if local_ai::supervisor().is_err() {
            std::process::exit(1);
        }
        return;
    }
    if let Err(error) = run() {
        eprintln!("TypeR Studio: {error:#}");
        if !cfg!(feature = "automation") {
            rfd::MessageDialog::new()
                .set_title("TypeR Studio")
                .set_description(error.to_string())
                .set_level(rfd::MessageLevel::Error)
                .show();
        }
        std::process::exit(1);
    }
}

fn deliver(studio: &Studio, view: &WebView, paths: &mut Vec<PathBuf>) {
    if paths.is_empty() {
        return;
    }
    let pages: Vec<_> = std::mem::take(paths)
        .into_iter()
        .filter(|p| files::openable(p) && p.is_file())
        .collect();
    if pages.is_empty() {
        return;
    }
    match studio.files.grant(&pages, true, false) {
        Ok(handles) => emit(view, "open", &Value::Array(handles)),
        Err(error) => log(&studio.profile, error),
    }
}

/// Settings of the page's JavaScript engine, read once when its process
/// starts. The first lets the editor share memory with its own threads. The
/// second bounds the garbage kept between two collections, which the engine
/// otherwise sizes on all the memory of the machine. The last is the number
/// of kernels whose bounds are checked by the processor: past it, four by
/// default, the same code runs three times slower. An engine which ignores
/// them only loses that, and the kernels then stay on one thread.
#[cfg(not(windows))]
const ENGINE: [(&str, &str); 3] = [
    ("JSC_useSharedArrayBuffer", "1"),
    ("JSC_forceRAMSize", "8589934592"),
    ("JSC_maxNumWasmFastMemories", "32"),
];
#[cfg(target_os = "linux")]
fn tune_engine() {
    if std::env::var_os("TYPER_ONE_THREAD").is_some() {
        return;
    }
    for (name, value) in ENGINE {
        if std::env::var_os(name).is_none() {
            // SAFETY: called first in the process, before any thread exists.
            unsafe { std::env::set_var(name, value) };
        }
    }
}
// A pair of PSDs can leave tens of MiB of inactive large allocations
// in the host between calls. Launch Services and direct starts use the
// same allocator setting. It does not belong to WebKit's XPC processes.
#[cfg(target_os = "macos")]
const HOST_CACHE: (&str, &str) = ("MallocLargeCache", "0");

/// macOS copies the environment of its helper processes before `main`.
/// Finder and `open` take these names from Info.plist. Only a direct start
/// of the executable needs this one replacement of the process image.
#[cfg(target_os = "macos")]
fn tune_engine() {
    use std::os::unix::process::CommandExt;
    let name = |name: &str| format!("__XPC_{name}");
    if std::env::var_os("TYPER_ONE_THREAD").is_some()
        || std::env::var_os(name(ENGINE[0].0)).is_some()
    {
        return;
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut args = std::env::args_os();
        let mut next = std::process::Command::new(exe);
        if let Some(name) = args.next() {
            next.arg0(name);
        }
        if std::env::var_os(HOST_CACHE.0).is_none() {
            next.env(HOST_CACHE.0, HOST_CACHE.1);
        }
        let error = next
            .args(args)
            .envs(ENGINE.map(|(key, value)| (name(key), value)))
            .exec();
        eprintln!("TypeR Studio settings: {error}");
    }
}

fn run() -> Result<()> {
    #[cfg(not(windows))]
    tune_engine();
    let testing =
        cfg!(feature = "automation") && std::env::var_os("TYPER_RUST_AUTOMATION").is_some();
    if testing {
        anyhow::ensure!(
            std::env::var_os("TYPER_USER_DATA").is_some(),
            "Tests require an isolated profile"
        );
    }
    #[cfg(feature = "automation")]
    let mut picks = std::collections::VecDeque::<Vec<PathBuf>>::new();
    #[cfg(all(feature = "automation", not(windows)))]
    let mut samples = std::collections::VecDeque::new();
    let _ = rayon::ThreadPoolBuilder::new()
        .start_handler(|_| urgent())
        .build_global();
    let profile = profile()?;
    let initial = instance::Launch::args();
    let Some(instance) = instance::Instance::claim(&profile, &initial)? else {
        return Ok(());
    };
    let mut event_builder = EventLoopBuilder::<Message>::with_user_event();
    #[cfg(target_os = "linux")]
    if !testing {
        use tao::platform::unix::EventLoopBuilderExtUnix;
        event_builder.with_app_id("fr.hayasaku.typer_studio.rust");
    }
    #[allow(unused_mut)]
    let mut events = event_builder.build();
    #[cfg(target_os = "macos")]
    if testing {
        use tao::platform::macos::{ActivationPolicy, EventLoopExtMacOS};
        events.set_activation_policy(ActivationPolicy::Accessory);
        events.set_activate_ignoring_other_apps(false);
        events.set_dock_visibility(false);
    }
    #[cfg(all(feature = "automation", target_os = "macos"))]
    if testing && automation::options()["cleanup"] == true {
        anyhow::ensure!(
            automation::temporary(&profile),
            "Expected an isolated test profile"
        );
        automation::discard_store(&profile, events);
    }
    instance.forward(events.create_proxy())?;
    let studio = Studio::new(profile, events.create_proxy(), testing)?;
    // Prepare the renderer in parallel with constructing the native window.
    let setup = {
        let studio = studio.clone();
        std::thread::spawn(move || window::init(&studio))
    };
    studio.fonts.watch(events.create_proxy());
    let mut context = WebContext::new(Some(studio.profile.join("WebView")));
    #[cfg(target_os = "macos")]
    let mut menu = {
        menu::attach(events.create_proxy());
        menu::install(&Value::Null, "Quit")?
    };
    let window = window::build_window(&events, &studio)?;
    let setup = setup
        .join()
        .map_err(|_| anyhow::anyhow!("Could not prepare the editor"))??;
    let view = std::rc::Rc::new(window::build_view(&studio, &window, &mut context, setup)?);
    #[cfg(target_os = "macos")]
    let scroll_monitor = scroll::monitor(&view);
    let mut ready = false;
    let mut scheduled = false;
    let mut watchdog = studio
        .assets
        .folder
        .as_ref()
        .map(|_| Instant::now() + Duration::from_secs(30));
    let mut pending: Vec<PathBuf> = Vec::new();
    let mut waiting_script = None;
    let _ = studio.proxy.send_event(Message::Launch(initial));
    let mut strings = Value::Null;
    let mut farewell = false;
    let mut closing = false;
    let mut restart = false;
    let mut farewell_limit = None;
    let mut last_crash: Option<Instant> = None;
    #[cfg(feature = "automation")]
    if testing {
        automation::start(events.create_proxy());
    }
    #[cfg(not(windows))]
    let mut board = None;
    let mut accounts = accounts::Accounts::new(&studio);
    #[cfg(target_os = "linux")]
    let mut wakeup = wakeup::Wakeup::default();
    events.run(move |event, target, flow| {
        let _keep = &context;
        #[cfg(target_os = "macos")]
        let _bar = (&menu, &scroll_monitor);
        let mut close = false;
        let mut quit = false;
        match event {
            Event::Opened { urls } => {
                let exchange = urls.iter().any(|u| u.scheme() == "typer-studio");
                let files = urls
                    .into_iter()
                    .filter_map(|u| u.to_file_path().ok())
                    .collect();
                let _ = studio
                    .proxy
                    .send_event(Message::Launch(instance::Launch { files, exchange }));
            }
            Event::UserEvent(Message::Launch(mut launch)) => {
                if launch.exchange
                    && let Some((files, script)) = studio.photoshop.take()
                {
                    launch.files.extend(files);
                    if script.is_some() {
                        waiting_script = script;
                    }
                }
                pending.extend(launch.files);
                if ready {
                    if !testing {
                        window.set_minimized(false);
                        window.set_focus();
                    }
                    deliver(&studio, &view, &mut pending);
                    if let Some(script) = waiting_script.take() {
                        emit(&view, "import", &script);
                    }
                }
            }
            Event::Reopen { .. } => {
                window.set_minimized(false);
                window.set_visible(true);
                window.set_focus();
            }
            Event::UserEvent(Message::AccountResult(provider, data)) => {
                accounts.result(&view, provider, data)
            }
            Event::WindowEvent {
                window_id,
                event: WindowEvent::CloseRequested,
                ..
            } if window_id != window.id() => accounts.close_window(&view, window_id),
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => close = true,
            #[cfg(target_os = "macos")]
            Event::UserEvent(Message::Close) => close = true,
            #[cfg(not(windows))]
            Event::UserEvent(Message::Clipboard(op, tx)) => {
                board
                    .get_or_insert_with(|| clipboard::Board::new(testing))
                    .request(op, tx);
            }
            #[cfg(not(windows))]
            Event::UserEvent(Message::Sample(request)) => {
                #[cfg(feature = "automation")]
                if testing {
                    request.simulate(samples.pop_front().flatten());
                } else {
                    request.open();
                }
                #[cfg(not(feature = "automation"))]
                request.open();
            }
            Event::UserEvent(Message::Pick(args, tx)) => {
                #[cfg(feature = "automation")]
                let paths = if testing {
                    picks.pop_front().unwrap_or_default()
                } else {
                    studio.dialog(&args, &window, &strings)
                };
                #[cfg(not(feature = "automation"))]
                let paths = studio.dialog(&args, &window, &strings);
                let _ = tx.send(paths);
            }
            Event::UserEvent(Message::Update) => {
                let studio = studio.clone();
                std::thread::spawn(move || {
                    studio.updates.check(&studio);
                });
            }
            Event::UserEvent(Message::Emit("menu", value)) => window::menu(&view, &studio, &value),
            Event::UserEvent(Message::Emit(event, value)) => emit(&view, event, &value),
            Event::UserEvent(Message::Drag(event)) => {
                window::drag(event, &studio, &window, &view, window::drop_alt())
            }
            Event::UserEvent(Message::Crashed) => {
                let path = studio.profile.join("crashes.json");
                let mut crashes: Vec<Value> = read_json(&path).unwrap_or_default();
                crashes.push(json!({"at":now(),"crash":"Crash: web content process stopped"}));
                let _ = write_json(&path, &crashes[crashes.len().saturating_sub(20)..].to_vec());
                log(&studio.profile, "Web content process stopped");
                let repeat = last_crash.is_some_and(|t| t.elapsed() < Duration::from_secs(60));
                last_crash = Some(Instant::now());
                if !repeat
                    || (!testing
                        && rfd::MessageDialog::new()
                            .set_parent(&window)
                            .set_title("TypeR Studio")
                            .set_description(
                                strings["crashed"]
                                    .as_str()
                                    .unwrap_or("TypeR Studio stopped working."),
                            )
                            .set_buttons(rfd::MessageButtons::OkCancel)
                            .show()
                            == rfd::MessageDialogResult::Ok)
                {
                    ready = false;
                    closing = false;
                    studio.discard_page();
                    studio.local_ai.stop();
                    studio.upscale.reset();
                    accounts.close(&view);
                    let _ = view.reload();
                } else {
                    quit = true;
                }
            }
            #[cfg(feature = "automation")]
            Event::UserEvent(Message::Test(cmd)) if testing => match cmd["cmd"].as_str() {
                Some("quit") => quit = true,
                Some("reload") => {
                    studio.discard_page();
                    ready = false;
                    let _ = view.reload();
                }
                #[cfg(windows)]
                Some("input") => automation::edge_input(&view, &cmd),
                #[cfg(any(target_os = "macos", target_os = "linux"))]
                Some("input") => {
                    let sent = automation::input(&view, &cmd);
                    automation::report("test-result", &json!({"id":cmd["id"],"value":sent}));
                }
                Some("viewport") => {
                    let width = cmd["w"].as_u64().unwrap_or(1280).clamp(300, 4096);
                    let height = cmd["h"].as_u64().unwrap_or(800).clamp(320, 4096);
                    window.set_inner_size(tao::dpi::LogicalSize::new(width as u32, height as u32));
                    automation::report("test-result", &json!({"id":cmd["id"],"value":true}));
                }
                Some("drop") => {
                    let paths = serde_json::from_value(cmd["paths"].clone()).unwrap_or_default();
                    let position =
                        serde_json::from_value(cmd["position"].clone()).unwrap_or((100, 100));
                    window::drag(
                        wry::DragDropEvent::Drop { paths, position },
                        &studio,
                        &window,
                        &view,
                        cmd["altKey"] == true,
                    );
                    automation::report("test-result", &json!({"id":cmd["id"],"value":true}));
                }
                #[cfg(not(windows))]
                Some("sample") => {
                    samples.push_back(serde_json::from_value(cmd["rgb"].clone()).ok());
                    automation::report("test-result", &json!({"id":cmd["id"],"value":true}));
                }
                Some("pick") => {
                    picks.push_back(
                        serde_json::from_value(cmd["paths"].clone()).unwrap_or_default(),
                    );
                    automation::report("test-result", &json!({"id":cmd["id"],"value":true}));
                }
                Some("menu") => window::menu(&view, &studio, &cmd["action"]),
                Some("close") => close = true,
                Some("open") => {
                    pending.extend(
                        serde_json::from_value::<Vec<PathBuf>>(cmd["paths"].clone())
                            .unwrap_or_default(),
                    );
                    if ready {
                        deliver(&studio, &view, &mut pending);
                    }
                }
                _ => emit(&view, "test-eval", &cmd),
            },
            Event::UserEvent(Message::Page(method, value)) => match method.as_str() {
                #[cfg(target_os = "macos")]
                "text-edit" => {
                    use wry::WebViewExtMacOS;
                    // Only standard one-argument NSResponder actions. The
                    // responder is our own WebView, never a global app.
                    let action = match value.as_str() {
                        Some("paste") => Some(objc2::sel!(paste:)),
                        Some("copy") => Some(objc2::sel!(copy:)),
                        Some("cut") => Some(objc2::sel!(cut:)),
                        _ => None,
                    };
                    if let Some(action) = action {
                        #[cfg(feature = "automation")]
                        if testing {
                            // Never send a system pasteboard operation while
                            // the driver is using its own named clipboard.
                            automation::report("text-edit", &value);
                            return;
                        }
                        unsafe {
                            view.webview().tryToPerform_with(action, None);
                        }
                    }
                }
                "alive" => {
                    watchdog = None;
                    // Let the one-time Electron launcher retire only once the
                    // actual editor has finished loading the imported profile.
                    if studio.profile.join("electron-import.json").is_file()
                        && !studio.profile.join("electron-ready").exists()
                    {
                        let _ = atomic_write(&studio.profile.join("electron-ready"), b"1");
                    }
                    if let Err(error) = studio.updates.confirm(&studio.assets.info.id) {
                        log(&studio.profile, error);
                    }
                    #[cfg(all(feature = "automation", target_os = "macos"))]
                    if testing {
                        use tao::platform::macos::WindowExtMacOS;
                        let native =
                            unsafe { &*window.ns_window().cast::<objc2_app_kit::NSWindow>() };
                        native.orderFrontRegardless();
                        automation::report(
                            "visible",
                            &json!([
                                native.isVisible(),
                                native.occlusionState().0,
                                native.isKeyWindow()
                            ]),
                        );
                    }
                    if !testing || !cfg!(target_os = "macos") {
                        window.set_visible(true);
                    }
                    #[cfg(feature = "automation")]
                    if testing {
                        automation::report("alive", &json!({"content":studio.assets.info.id}));
                    }
                }
                "ready" => {
                    studio.startup.clear();
                    ready = true;
                    if !scheduled {
                        scheduled = true;
                        studio.updates.schedule(&studio);
                        if let Err(e) = studio.photoshop.note_installed() {
                            log(&studio.profile, e);
                        }
                    }
                    #[cfg(feature = "automation")]
                    if testing {
                        automation::report("ready", &json!({"content":studio.assets.info.id}));
                    }
                    deliver(&studio, &view, &mut pending);
                    if let Some(script) = waiting_script.take() {
                        emit(&view, "import", &script);
                    }
                }
                "strings" => strings = value,
                #[cfg(target_os = "macos")]
                "menu" => match menu::install(&value, strings["quit"].as_str().unwrap_or("Quit")) {
                    Ok(new) => {
                        menu = new;
                        #[cfg(feature = "automation")]
                        if testing {
                            automation::report("menu", &json!(menu.items().len()));
                        }
                        let _ = &menu;
                    }
                    Err(err) => log(&studio.profile, err),
                },
                "account" => accounts.action(target, &view, value),
                "cancel-upscale" => studio.upscale.cancel(),
                "stop-upscale" => studio.upscale.stop(),
                "close-output" => studio
                    .upscale
                    .close_output(value.as_str().unwrap_or_default()),
                "cancel-local" => studio.local_ai.cancel(value.as_str().unwrap_or_default()),
                "discord" => studio.discord.set(value),
                #[cfg(windows)]
                "titleBar" => window::caption(&window, &value),
                "drag-window" => {
                    let _ = window.drag_window();
                }
                "maximize" => window.set_maximized(!window.is_maximized()),
                "show-log" => {
                    log(&studio.profile, "Show log");
                    if !testing {
                        let _ = open::that_detached(studio.profile.join("logs/main.log"));
                    }
                }
                "farewell" => farewell = value == true && !testing,
                "farewell-shown" => farewell_limit = None,
                "farewell-done" => {
                    closing = false;
                    close = true;
                }
                "restart" => {
                    restart = true;
                    close = true;
                }
                "close-result" if closing => {
                    let discard = strings["discard"].as_str().unwrap_or("Don't save");
                    let cancel = strings["cancel"].as_str().unwrap_or("Cancel");
                    quit = value == true
                        || (!testing
                            && rfd::MessageDialog::new()
                                .set_parent(&window)
                                .set_title("TypeR Studio")
                                .set_description(
                                    strings["closeTitle"]
                                        .as_str()
                                        .unwrap_or("Save your changes before closing?"),
                                )
                                .set_level(rfd::MessageLevel::Warning)
                                .set_buttons(rfd::MessageButtons::OkCancelCustom(
                                    cancel.into(),
                                    discard.into(),
                                ))
                                .show()
                                == rfd::MessageDialogResult::Custom(discard.into()));
                    if !quit {
                        restart = false;
                        closing = false;
                    }
                    #[cfg(feature = "automation")]
                    if testing {
                        automation::report("close-result", &json!(quit));
                    }
                }
                #[cfg(feature = "automation")]
                "test-exit" if testing => quit = true,
                #[cfg(feature = "automation")]
                method if testing && method.starts_with("test-") => {
                    automation::report(method, &value)
                }
                _ => {}
            },
            _ => {}
        }
        if farewell_limit.is_some_and(|t| Instant::now() >= t) {
            farewell_limit = None;
            closing = false;
            close = true;
        }
        if close && !closing {
            if !ready {
                quit = true;
            } else if farewell && !restart {
                farewell = false;
                closing = true;
                farewell_limit = Some(Instant::now() + Duration::from_millis(1500));
                emit(&view, "farewell", &Value::Null);
            } else {
                closing = true;
                emit(&view, "close", &Value::Null);
            }
        }
        if watchdog.is_some_and(|t| Instant::now() >= t) {
            quit = true;
            restart = match studio.updates.failed_boot(&studio.assets.info.id) {
                Ok(()) => {
                    log(
                        &studio.profile,
                        "Content failed to load, reverting on next launch",
                    );
                    true
                }
                Err(error) => {
                    // A restart without a persisted fallback can loop.
                    log(
                        &studio.profile,
                        format!("Could not roll back content: {error:#}"),
                    );
                    false
                }
            };
        }
        let account_deadline = accounts.tick(&view);
        *flow = if quit {
            studio.files.cancel_all();
            studio.local_ai.stop();
            studio.upscale.reset();
            accounts.close(&view);
            if !testing {
                window::save_bounds(&window, &studio.profile);
            }
            let executable = studio.updates.native.restart_path();
            let installer = studio
                .updates
                .native
                .apply(restart, testing)
                .unwrap_or_else(|error| {
                    log(&studio.profile, format!("Installing update: {error:#}"));
                    false
                });
            instance.release();
            if restart
                && !testing
                && !installer
                && let Ok(exe) = executable
            {
                let mut launch = std::process::Command::new(exe);
                #[cfg(target_os = "linux")]
                launch
                    .env_remove("APPIMAGE")
                    .env_remove("APPDIR")
                    .env_remove("ARGV0")
                    .env_remove("OWD");
                if let Err(error) = launch.spawn() {
                    log(&studio.profile, format!("Restarting editor: {error:#}"));
                }
            }
            ControlFlow::Exit
        } else if let Some(deadline) = [farewell_limit, watchdog, account_deadline]
            .into_iter()
            .flatten()
            .min()
        {
            ControlFlow::WaitUntil(deadline)
        } else {
            ControlFlow::Wait
        };
        #[cfg(target_os = "linux")]
        wakeup.schedule(flow);
    })
}
