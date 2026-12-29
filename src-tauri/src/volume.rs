//! Windows' own volume, driven by the phone's volume slider.
//!
//! Up to 100% the slider is Windows' volume; above that Windows is at 100% and
//! the player amplifies. Whatever the phone changed is put back when the
//! player closes. Windows only; elsewhere the slider is the player's volume.

use crate::{AppState, player};
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// A sound output as it was before the phone changed it.
#[derive(Debug, Clone, PartialEq)]
pub struct Before {
    device: String,
    /// 0 to 1
    level: f32,
    muted: bool,
}

/// What the slider shows for Windows at `pc` and the player at `player` (percent).
fn combined(pc: f64, player: f64) -> f64 {
    if pc.round() >= 100.0 { player.max(100.0) } else { pc.round() }
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Option<T> + Send + 'static) -> Option<T> {
    tauri::async_runtime::spawn_blocking(f).await.ok().flatten()
}

/// The slider's position, from the player's own volume.
pub async fn shown(player: f64) -> f64 {
    blocking(imp::get).await.map_or(player, |pc| combined(pc, player))
}

/// The phone's slider was moved to `v` percent. false: the player doesn't answer.
pub async fn set(app: &AppHandle, control: &player::Control, v: f64) -> bool {
    let state = app.state::<AppState>();
    {
        let mut before = state.volume_before.lock().await;
        let Some(b) = blocking(move || imp::set(v.min(100.0))).await else {
            // no sound device, or not Windows
            return player::command(control, player::Cmd::Volume(v)).await;
        };
        if before.is_empty() {
            restore_when_closed(app.clone());
        }
        // the output can change during a movie: each one gets its own volume back
        if !before.iter().any(|x| x.device == b.device) {
            before.push(b);
        }
    }
    if v <= 100.0 && player::remote_status(control).await.is_some_and(|s| s.volume <= 100.0) {
        return true;
    }
    player::command(control, player::Cmd::Volume(v.max(100.0))).await
}

/// Puts the volume back once the player has closed. Going to the next episode
/// closes it for a moment: that doesn't count.
fn restore_when_closed(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let mut closed = 0;
        while closed < 3 {
            tokio::time::sleep(Duration::from_millis(500)).await;
            let open = state.playing.lock().await.as_mut().is_some_and(|(_, _, l)| l.alive());
            closed = if open { 0 } else { closed + 1 };
        }
        restore(&state).await;
    });
}

/// Put back what the phone changed, if anything.
pub async fn restore(state: &AppState) {
    let mut before = state.volume_before.lock().await;
    for b in std::mem::take(&mut *before) {
        blocking(move || imp::restore(&b)).await;
    }
}

#[cfg(windows)]
mod imp {
    use super::Before;
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::Media::Audio::{IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator, eConsole, eRender};
    use windows::Win32::System::Com::{CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize};
    use windows::core::{HSTRING, Result};

    /// COM for this thread, closed again when dropped.
    struct Com(bool);
    impl Com {
        fn open() -> Com {
            // SAFETY: paired with CoUninitialize only when it succeeded.
            Com(unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok())
        }
    }
    impl Drop for Com {
        fn drop(&mut self) {
            if self.0 {
                // SAFETY: see `open`; same thread, as Com isn't handed out.
                unsafe { CoUninitialize() }
            }
        }
    }

    /// Runs `f` on an output: that device, or the default one. Looked up each
    /// time, as the default changes when headphones or a TV are connected.
    fn with<T>(device: Option<&str>, f: impl FnOnce(&IMMDevice, &IAudioEndpointVolume) -> Result<T>) -> Option<T> {
        let _com = Com::open();
        // SAFETY: plain COM calls; the interfaces are released before `_com`.
        let run = || unsafe {
            let e: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let d = match device {
                Some(id) => e.GetDevice(&HSTRING::from(id))?,
                None => e.GetDefaultAudioEndpoint(eRender, eConsole)?,
            };
            let v: IAudioEndpointVolume = d.Activate(CLSCTX_ALL, None)?;
            f(&d, &v)
        };
        run().ok()
    }

    fn id(d: &IMMDevice) -> Result<String> {
        // SAFETY: the string is ours to free, after copying it.
        unsafe {
            let p = d.GetId()?;
            let s = p.to_string();
            CoTaskMemFree(Some(p.0 as *const _));
            Ok(s?)
        }
    }

    /// Percent, as Windows' own slider shows it; 0 when muted.
    pub fn get() -> Option<f64> {
        // SAFETY: as in `with`.
        with(None, |_, v| unsafe { Ok(if v.GetMute()?.as_bool() { 0.0 } else { v.GetMasterVolumeLevelScalar()? as f64 * 100.0 }) })
    }

    /// Returns how it was. Also unmutes, else moving the slider would do nothing.
    pub fn set(percent: f64) -> Option<Before> {
        // SAFETY: as in `with`; no event context.
        with(None, |d, v| unsafe {
            let before = Before { device: id(d)?, level: v.GetMasterVolumeLevelScalar()?, muted: v.GetMute()?.as_bool() };
            v.SetMasterVolumeLevelScalar((percent / 100.0) as f32, std::ptr::null())?;
            v.SetMute(false, std::ptr::null())?;
            Ok(before)
        })
    }

    pub fn restore(b: &Before) -> Option<()> {
        // SAFETY: as in `with`.
        with(Some(&b.device), |_, v| unsafe {
            v.SetMasterVolumeLevelScalar(b.level, std::ptr::null())?;
            v.SetMute(b.muted, std::ptr::null())
        })
    }
}

#[cfg(not(windows))]
mod imp {
    use super::Before;
    pub fn get() -> Option<f64> {
        None
    }
    pub fn set(_: f64) -> Option<Before> {
        None
    }
    pub fn restore(_: &Before) -> Option<()> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slider_is_windows_volume_then_the_players() {
        assert_eq!(combined(35.2, 100.0), 35.0);
        assert_eq!(combined(35.0, 60.0), 35.0);
        assert_eq!(combined(100.0, 60.0), 100.0);
        assert_eq!(combined(100.0, 120.0), 120.0);
    }

    /// Needs a sound device: cargo test live_ -- --ignored
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn live_windows_volume_and_back() {
        let first = imp::set(40.0).expect("no sound device");
        let muted = Before { muted: true, level: 0.4, ..first.clone() };
        imp::restore(&muted).unwrap();
        assert_eq!(imp::get(), Some(0.0));
        let b = imp::set(75.0).unwrap();
        assert!(b.muted && (b.level - 0.4).abs() < 0.01 && b.device == first.device, "{b:?}");
        assert_eq!(imp::get().unwrap().round(), 75.0);
        imp::restore(&b).unwrap();
        assert_eq!(imp::get(), Some(0.0));
        imp::restore(&first).unwrap();
    }
}

#[cfg(all(test, windows))]
mod live {
    use super::*;
    use crate::player::{self, Cmd, Kind, Player};

    async fn vlc_up(v: &str) -> player::Launched {
        let p = Player { kind: Kind::Vlc, path: r"C:\Program Files\VideoLAN\VLC\vlc.exe".into() };
        let l = player::launch(&p, v, "x", "any", "none", None, None, false).unwrap();
        for _ in 0..100 {
            tokio::time::sleep(Duration::from_millis(200)).await;
            if player::remote_status(l.control.as_ref().unwrap()).await.is_some_and(|s| s.time > 0.0) {
                break;
            }
        }
        l
    }
    async fn ms(n: u64) {
        tokio::time::sleep(Duration::from_millis(n)).await
    }

    #[tokio::test]
    #[ignore]
    async fn live_phone_slider_with_vlc() {
        let video = std::env::var("QBL_TEST_VIDEO").unwrap();
        let app = tauri::Builder::default().any_thread().manage(AppState::default()).build(tauri::generate_context!()).unwrap();
        let app = app.handle().clone();
        let state = app.state::<AppState>();
        imp::set(62.0).unwrap();
        let l = vlc_up(&video).await;
        let c = l.control.clone().unwrap();
        *state.playing.lock().await = Some(("h".into(), None, l));
        let see = async |c: &player::Control| { let p = player::remote_status(c).await.unwrap().volume; (imp::get().unwrap().round(), p, shown(p).await) };
        println!("start {:?}", see(&c).await);
        for v in [35.0, 0.0, 80.0, 120.0, 100.0, 50.0, 125.0] {
            let t = std::time::Instant::now();
            assert!(set(&app, &c, v).await);
            let took = t.elapsed();
            ms(400).await;
            let s = see(&c).await;
            println!("slider {v}: windows, player, shown = {s:?} in {took:?}");
            assert_eq!(s.2, v);
        }
        // next episode: the volume stays
        if let Some((_, _, mut old)) = state.playing.lock().await.take() { old.close(); }
        let l = vlc_up(&video).await;
        let c = l.control.clone().unwrap();
        println!("boost after a kill and restart: {:?}", see(&c).await);
        *state.playing.lock().await = Some(("h".into(), None, l));
        set(&app, &c, 30.0).await;
        ms(2500).await;
        assert_eq!(imp::get().unwrap().round(), 30.0);
        state.playing.lock().await.as_mut().unwrap().2.close();
        ms(2500).await;
        println!("closed: {:?}", imp::get());
        assert_eq!(imp::get().unwrap().round(), 62.0);
        // what VLC itself remembers, when closed by its window
        for (first, how) in [(120.0, "window"), (60.0, "window"), (120.0, "kill"), (60.0, "kill")] {
            let mut l = vlc_up(&video).await;
            player::command(l.control.as_ref().unwrap(), Cmd::Volume(first)).await;
            ms(1000).await;
            if how == "window" {
                std::process::Command::new("taskkill").args(["/PID", &l.child.id().to_string()]).status().unwrap();
                ms(2500).await;
                println!("closed by itself: {}", !l.alive());
            }
            l.close();
            let mut l = vlc_up(&video).await;
            println!("VLC left at {first} ({how}) -> next {:?}", see(l.control.as_ref().unwrap()).await);
            l.close();
        }
    }
}
