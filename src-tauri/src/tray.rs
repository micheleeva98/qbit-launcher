//! Tray icon, and closing the main window to the tray: the app keeps running
//! (cleanup, followed shows, next-episode queue) until Quit.

use crate::AppState;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Emitter, Manager, Window, WindowEvent};

pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

pub fn setup(app: &App) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open qBit Launcher", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    let mut b = TrayIconBuilder::with_id("main")
        .tooltip("qBit Launcher")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id().as_ref() {
            "open" => show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        b = b.icon(icon.clone());
    }
    b.build(app)?;
    Ok(())
}

/// Main window closed: hide it to the tray if "Keep running in the tray" is
/// on (the frontend shows a one-time hint). Closing it otherwise quits,
/// including the mini window (once our player is closed).
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    on_mini_destroyed(window, event);
    let WindowEvent::CloseRequested { api, .. } = event else { return };
    if window.label() != "main" {
        return;
    }
    let app = window.app_handle().clone();
    let state = app.state::<AppState>();
    // settings not loaded yet (very early close) or busy: the default, quit
    let to_tray = state.settings.try_read().ok().and_then(|s| s.as_ref().map(|s| s.close_to_tray)).unwrap_or(false);
    if to_tray {
        api.prevent_close();
        let _ = window.hide();
        let _ = window.emit("closed-to-tray", ());
        return;
    }
    // A movie we started is still playing: quitting now would stop saving
    // where you are (Continue watching) and whether you watched it to the
    // end. The window goes away now; the app quits when the player closes.
    if player_running(&app) {
        api.prevent_close();
        let _ = window.hide();
        if let Some(mini) = app.get_webview_window("mini") {
            let _ = mini.close();
        }
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                // opened again meanwhile (from the tray or the Start menu): stay
                let shown = app.get_webview_window("main").and_then(|w| w.is_visible().ok()).unwrap_or(false);
                if shown {
                    return;
                }
                if !player_running(&app) {
                    // the last position save has had time to finish
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    app.exit(0);
                    return;
                }
            }
        });
        return;
    }
    app.exit(0);
}

fn player_running(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let Ok(mut p) = state.playing.try_lock() else { return true };
    p.as_mut().is_some_and(|(_, _, l)| l.alive())
}

/// The mini window was closed with its own ✕: the main window's switch goes off.
pub fn on_mini_destroyed(window: &Window, event: &WindowEvent) {
    if window.label() == "mini" && matches!(event, WindowEvent::Destroyed) {
        let _ = window.app_handle().emit("mini-closed", ());
    }
}
