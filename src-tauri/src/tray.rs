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
/// including the mini window.
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    let WindowEvent::CloseRequested { api, .. } = event else { return };
    if window.label() != "main" {
        return;
    }
    let state = window.app_handle().state::<AppState>();
    // settings aren't loaded yet (very early close): default on
    let to_tray = state.settings.try_read().ok().and_then(|s| s.as_ref().map(|s| s.close_to_tray)).unwrap_or(true);
    if to_tray {
        api.prevent_close();
        let _ = window.hide();
        let _ = window.emit("closed-to-tray", ());
    } else {
        window.app_handle().exit(0);
    }
}
