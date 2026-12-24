//! Things on this PC: qBittorrent's executable (to auto-start it) and Python
//! (qBittorrent's search plugins need it).

use std::path::PathBuf;

fn env_path(k: &str) -> Option<PathBuf> {
    std::env::var_os(k).map(PathBuf::from)
}

fn on_path(names: &[&str]) -> Option<PathBuf> {
    on_path_where(names, |_| true)
}

fn on_path_where(names: &[&str], ok: impl Fn(&std::path::Path) -> bool) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        for n in names {
            let p = dir.join(n);
            if p.is_file() && ok(&p) {
                return Some(p);
            }
        }
    }
    None
}

pub fn find_qbittorrent() -> Option<PathBuf> {
    let mut c = Vec::new();
    for base in [env_path("ProgramFiles"), env_path("ProgramFiles(x86)"), env_path("ProgramW6432")].into_iter().flatten() {
        c.push(base.join("qBittorrent").join("qbittorrent.exe"));
    }
    if let Some(l) = env_path("LOCALAPPDATA") {
        c.push(l.join("Programs").join("qBittorrent").join("qbittorrent.exe"));
    }
    c.into_iter().find(|p| p.is_file()).or_else(|| on_path(&["qbittorrent.exe", "qbittorrent"]))
}

/// Is qbittorrent.exe running? None: can't tell (not Windows, or tasklist failed).
pub fn qbittorrent_running() -> Option<bool> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let out = std::process::Command::new("tasklist")
            .args(["/FI", "IMAGENAME eq qbittorrent.exe", "/NH", "/FO", "CSV"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .ok()?;
        Some(String::from_utf8_lossy(&out.stdout).to_ascii_lowercase().contains("qbittorrent.exe"))
    }
    #[cfg(not(windows))]
    {
        None
    }
}

pub fn start_qbittorrent() -> Result<String, String> {
    let exe = find_qbittorrent().ok_or("qBittorrent not found in the usual install folders")?;
    std::process::Command::new(&exe).spawn().map_err(|e| format!("Couldn't start {}: {e}", exe.display()))?;
    Ok(exe.to_string_lossy().into_owned())
}

/// Python as qBittorrent looks for it on Windows: python.exe on PATH, the py
/// launcher, or a per-user install.
pub fn find_python() -> Option<PathBuf> {
    // Skip the Microsoft Store stub (WindowsApps\python.exe opens the Store):
    // a real Python can come after it on PATH.
    if let Some(p) = on_path_where(&["python.exe", "py.exe", "python3", "python"], |p| !p.to_string_lossy().contains("WindowsApps")) {
        return Some(p);
    }
    let local = env_path("LOCALAPPDATA")?.join("Programs").join("Python");
    let mut dirs: Vec<_> = std::fs::read_dir(local).ok()?.flatten().map(|e| e.path()).collect();
    dirs.sort();
    dirs.into_iter().rev().map(|d| d.join("python.exe")).find(|p| p.is_file())
}
