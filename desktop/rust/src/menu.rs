// The editor handles the keyboard first, including its configurable shortcuts.
// Only the app's own commands register native key equivalents.
use crate::Message;
use anyhow::{Result, ensure};
use muda::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem as System, Submenu};
use serde_json::{Value, json};
use std::sync::Arc;
use tao::event_loop::EventLoopProxy;

pub fn attach(proxy: EventLoopProxy<Message>) {
    MenuEvent::set_event_handler(Some(Arc::new(move |e: MenuEvent| {
        let _ = proxy.send_event(if e.id.0 == "quit" {
            Message::Close
        } else {
            Message::Emit("menu", json!(e.id.0))
        });
    })));
}

fn shortcut(input: &str) -> String {
    input
        .split('+')
        .map(|key| match key {
            "CmdOrCtrl" | "Cmd" | "Command" => "⌘",
            "Shift" => "⇧",
            "Alt" | "Option" => "⌥",
            "Ctrl" | "Control" => "⌃",
            "Up" => "↑",
            "Right" => "→",
            "Down" => "↓",
            "Left" => "←",
            "Backspace" => "⌫",
            "Delete" => "⌦",
            "Enter" | "Return" => "↩",
            "Tab" => "⇥",
            "Escape" | "Esc" => "⎋",
            other => other,
        })
        .collect()
}
fn label(item: &Value) -> String {
    let mut name = item["label"]
        .as_str()
        .unwrap_or_default()
        .replace('&', "&&");
    if let Some(keys) = item["accelerator"].as_str().filter(|s| !s.is_empty()) {
        name.push_str("\u{2003}\u{2003}");
        name.push_str(&shortcut(keys));
    }
    name
}
fn add(menu: &Submenu, items: &Value, depth: u8) -> Result<()> {
    ensure!(depth <= 3, "Menu is too deep");
    for item in items.as_array().into_iter().flatten().take(500) {
        if item.is_null() {
            menu.append(&System::separator())?;
            continue;
        }
        let text = label(item);
        let id = item["id"].as_str().unwrap_or_default();
        ensure!(
            !id.is_empty() && id.bytes().all(|c| c.is_ascii_digit() || c == b':'),
            "Invalid menu id"
        );
        let enabled = item["enabled"] == true;
        if item["submenu"].is_array() {
            let sub = Submenu::new(text, enabled);
            add(&sub, &item["submenu"], depth + 1)?;
            menu.append(&sub)?;
        } else if let Some(checked) = item["checked"].as_bool() {
            menu.append(&CheckMenuItem::with_id(id, text, enabled, checked, None))?;
        } else {
            menu.append(&MenuItem::with_id(id, text, enabled, None))?;
        }
    }
    Ok(())
}

pub fn install(model: &Value, quit: &str) -> Result<Menu> {
    let bar = Menu::new();
    let app = Submenu::new("TypeR Studio", true);
    app.append_items(&[
        &System::about(None, None),
        &System::separator(),
        &System::services(None),
        &System::separator(),
        &System::hide(None),
        &System::hide_others(None),
        &System::show_all(None),
        &System::separator(),
        &MenuItem::with_id(
            "quit",
            format!("{quit} TypeR Studio"),
            true,
            Some("Cmd+Q".parse()?),
        ),
    ])?;
    bar.append(&app)?;
    for item in model.as_array().into_iter().flatten().take(32) {
        let sub = Submenu::new(label(item), true);
        add(&sub, &item["items"], 0)?;
        if item["name"] == "Window" {
            sub.append_items(&[
                &System::separator(),
                &System::minimize(None),
                &System::maximize(None),
                &System::fullscreen(None),
            ])?;
        }
        bar.append(&sub)?;
        if item["name"] == "Window" {
            sub.set_as_windows_menu_for_nsapp();
        }
        if item["name"] == "Help" {
            sub.set_as_help_menu_for_nsapp();
        }
    }
    bar.init_for_nsapp();
    Ok(bar)
}
