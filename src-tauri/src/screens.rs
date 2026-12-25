//! The PC's screens, and which one the player's window is on.
//!
//! VLC and mpv number screens differently and can't be moved by number while
//! they run, so the window itself is moved, the same way for both.
//! Windows only; elsewhere the list is empty.

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Screen {
    /// stays the same when screens are unplugged or the PC restarts
    pub id: String,
    /// e.g. "LG TV"; can be empty
    pub name: String,
    /// a laptop's own screen
    pub built_in: bool,
    pub width: i32,
    pub height: i32,
    /// Windows' main screen
    pub primary: bool,
}

/// The same model twice: a number tells them apart, left to right.
fn number_twins(list: &mut [Screen]) {
    let names: Vec<String> = list.iter().map(|s| s.name.clone()).collect();
    for (i, s) in list.iter_mut().enumerate() {
        if !s.name.is_empty() && names.iter().filter(|n| **n == s.name).count() > 1 {
            s.name = format!("{} ({})", s.name, names[..=i].iter().filter(|n| **n == names[i]).count());
        }
    }
}

/// Screens that are on, left to right.
pub fn list() -> Vec<Screen> {
    let mut out: Vec<Screen> = imp::monitors().into_iter().map(|m| m.screen).collect();
    number_twins(&mut out);
    out
}

/// Id of the screen this process' window is on. None: no window (yet).
pub fn screen_of(pid: u32) -> Option<String> {
    imp::screen_of(pid)
}

/// Ask this process' window to go to that screen. It moves a moment later:
/// check with `screen_of`.
pub fn move_window(pid: u32, id: &str) -> bool {
    imp::move_window(pid, id)
}

#[cfg(windows)]
mod imp {
    use super::Screen;
    use std::collections::HashMap;
    use windows_sys::Win32::Devices::Display::*;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows_sys::Win32::Graphics::Gdi::*;
    use windows_sys::Win32::UI::WindowsAndMessaging::*;
    use windows_sys::core::BOOL;

    pub struct Monitor {
        pub screen: Screen,
        handle: HMONITOR,
        /// without the taskbar
        work: RECT,
    }

    fn text(w: &[u16]) -> String {
        String::from_utf16_lossy(&w[..w.iter().position(|c| *c == 0).unwrap_or(w.len())])
    }

    /// What Windows knows about the display behind each "\\.\DISPLAY1".
    struct Display {
        id: String,
        name: String,
        built_in: bool,
    }

    fn displays() -> HashMap<String, Display> {
        let mut out: HashMap<String, Display> = HashMap::new();
        let (mut np, mut nm) = (0u32, 0u32);
        // SAFETY: plain Win32 calls; the buffers have the sizes Windows asked for,
        // and each request's header carries its own type and size.
        unsafe {
            if GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut np, &mut nm) != 0 {
                return out;
            }
            let mut paths: Vec<DISPLAYCONFIG_PATH_INFO> = vec![std::mem::zeroed(); np as usize];
            let mut modes: Vec<DISPLAYCONFIG_MODE_INFO> = vec![std::mem::zeroed(); nm as usize];
            if QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, &mut np, paths.as_mut_ptr(), &mut nm, modes.as_mut_ptr(), std::ptr::null_mut()) != 0 {
                return out;
            }
            for p in &paths[..(np as usize).min(paths.len())] {
                let mut src: DISPLAYCONFIG_SOURCE_DEVICE_NAME = std::mem::zeroed();
                src.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME;
                src.header.size = size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>() as u32;
                src.header.adapterId = p.sourceInfo.adapterId;
                src.header.id = p.sourceInfo.id;
                let mut dst: DISPLAYCONFIG_TARGET_DEVICE_NAME = std::mem::zeroed();
                dst.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME;
                dst.header.size = size_of::<DISPLAYCONFIG_TARGET_DEVICE_NAME>() as u32;
                dst.header.adapterId = p.targetInfo.adapterId;
                dst.header.id = p.targetInfo.id;
                if DisplayConfigGetDeviceInfo(&mut src.header) != 0 || DisplayConfigGetDeviceInfo(&mut dst.header) != 0 {
                    continue;
                }
                let name = text(&dst.monitorFriendlyDeviceName).trim().to_string();
                let tech = dst.outputTechnology;
                let built_in = [
                    DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INTERNAL,
                    DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EMBEDDED,
                    DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EMBEDDED,
                    DISPLAYCONFIG_OUTPUT_TECHNOLOGY_LVDS,
                ]
                .contains(&tech);
                match out.entry(text(&src.viewGdiDeviceName)) {
                    // duplicated screens are one place to put a window
                    std::collections::hash_map::Entry::Occupied(mut e) => {
                        let d = e.get_mut();
                        d.name = [d.name.as_str(), name.as_str()].into_iter().filter(|n| !n.is_empty()).collect::<Vec<_>>().join(" + ");
                        d.built_in = false;
                    }
                    std::collections::hash_map::Entry::Vacant(e) => {
                        e.insert(Display { id: text(&dst.monitorDevicePath), name, built_in });
                    }
                }
            }
        }
        out
    }

    unsafe extern "system" fn each_monitor(m: HMONITOR, _: HDC, _: *mut RECT, out: LPARAM) -> BOOL {
        // SAFETY: `out` is the Vec passed by `monitors`, alive during the call.
        unsafe { (*(out as *mut Vec<HMONITOR>)).push(m) };
        1
    }

    pub fn monitors() -> Vec<Monitor> {
        let mut handles: Vec<HMONITOR> = Vec::new();
        // SAFETY: the callback only runs during this call.
        unsafe { EnumDisplayMonitors(std::ptr::null_mut(), std::ptr::null(), Some(each_monitor), &mut handles as *mut _ as LPARAM) };
        let mut names = displays();
        let mut out: Vec<(i32, Monitor)> = handles
            .into_iter()
            .filter_map(|handle| {
                // SAFETY: MONITORINFOEXW starts with MONITORINFO; cbSize tells which one it is.
                let info = unsafe {
                    let mut i: MONITORINFOEXW = std::mem::zeroed();
                    i.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
                    if GetMonitorInfoW(handle, &mut i as *mut _ as *mut MONITORINFO) == 0 {
                        return None;
                    }
                    i
                };
                let device = text(&info.szDevice);
                let r = info.monitorInfo.rcMonitor;
                let d = names.remove(&device).filter(|d| !d.id.is_empty()).unwrap_or(Display { id: device, name: String::new(), built_in: false });
                let screen = Screen {
                    id: d.id,
                    name: d.name,
                    built_in: d.built_in,
                    width: r.right - r.left,
                    height: r.bottom - r.top,
                    primary: info.monitorInfo.dwFlags & MONITORINFOF_PRIMARY != 0,
                };
                Some((r.left, Monitor { screen, handle, work: info.monitorInfo.rcWork }))
            })
            .collect();
        out.sort_by_key(|(left, _)| *left);
        out.into_iter().map(|(_, m)| m).collect()
    }

    struct Find {
        pid: u32,
        best: Option<(i64, HWND)>,
    }

    unsafe extern "system" fn each_window(w: HWND, f: LPARAM) -> BOOL {
        // SAFETY: `f` is the Find passed by `window_of`, alive during the call.
        unsafe {
            let f = &mut *(f as *mut Find);
            let mut pid = 0;
            GetWindowThreadProcessId(w, &mut pid);
            if pid != f.pid || IsWindowVisible(w) == 0 || !GetWindow(w, GW_OWNER).is_null() {
                return 1;
            }
            // VLC's full-screen controller is a small tool window of its own
            if GetWindowLongW(w, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW != 0 {
                return 1;
            }
            let mut r: RECT = std::mem::zeroed();
            GetWindowRect(w, &mut r);
            let area = (r.right - r.left) as i64 * (r.bottom - r.top) as i64;
            if f.best.is_none_or(|(a, _)| area > a) {
                f.best = Some((area, w));
            }
        }
        1
    }

    /// The process' main window: its largest visible one.
    fn window_of(pid: u32) -> Option<HWND> {
        let mut f = Find { pid, best: None };
        // SAFETY: the callback only runs during this call.
        unsafe { EnumWindows(Some(each_window), &mut f as *mut _ as LPARAM) };
        f.best.map(|(_, w)| w)
    }

    pub fn screen_of(pid: u32) -> Option<String> {
        let w = window_of(pid)?;
        // SAFETY: a window handle that has closed meanwhile only makes this fail.
        let h = unsafe { MonitorFromWindow(w, MONITOR_DEFAULTTONEAREST) };
        monitors().into_iter().find(|m| m.handle == h).map(|m| m.screen.id)
    }

    pub fn move_window(pid: u32, id: &str) -> bool {
        let Some(m) = monitors().into_iter().find(|m| m.screen.id == id) else { return false };
        let Some(w) = window_of(pid) else { return false };
        // SAFETY: as above. The async variants don't wait for a busy player.
        unsafe {
            let maximized = IsZoomed(w) != 0;
            if maximized || IsIconic(w) != 0 {
                ShowWindowAsync(w, SW_RESTORE);
                std::thread::sleep(std::time::Duration::from_millis(150));
            }
            let mut r: RECT = std::mem::zeroed();
            GetWindowRect(w, &mut r);
            let (mw, mh) = (m.work.right - m.work.left, m.work.bottom - m.work.top);
            let (ww, wh) = ((r.right - r.left).min(mw * 4 / 5), (r.bottom - r.top).min(mh * 4 / 5));
            let (x, y) = (m.work.left + (mw - ww) / 2, m.work.top + (mh - wh) / 2);
            let ok = SetWindowPos(w, std::ptr::null_mut(), x, y, ww, wh, SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS) != 0;
            if maximized {
                ShowWindowAsync(w, SW_MAXIMIZE);
            }
            ok
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub struct Monitor {
        pub screen: super::Screen,
    }
    pub fn monitors() -> Vec<Monitor> {
        Vec::new()
    }
    pub fn screen_of(_: u32) -> Option<String> {
        None
    }
    pub fn move_window(_: u32, _: &str) -> bool {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_model_twice_gets_numbers() {
        let s = |name: &str| Screen { id: String::new(), name: name.into(), built_in: false, width: 1, height: 1, primary: false };
        let mut l = vec![s("DELL"), s("LG TV"), s("DELL"), s(""), s("")];
        number_twins(&mut l);
        assert_eq!(l.iter().map(|x| x.name.as_str()).collect::<Vec<_>>(), ["DELL (1)", "LG TV", "DELL (2)", "", ""]);
    }
}
