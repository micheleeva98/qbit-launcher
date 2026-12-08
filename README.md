# qBit Launcher

Movie launcher for Windows on top of your own qBittorrent. Type a movie title, set your
audio language / subtitles / quality once, and it picks the best release found by the
search plugins you installed in qBittorrent, downloads it in order (so you can start
watching early), tells you when it's ready to play, and opens it in VLC in your language.
It hosts and indexes nothing itself.

Stack: Tauri 2 (Rust backend, React + TypeScript frontend).

---

## Guide: install, set up, test

### 1. Get the installer

Pick one:

- **From a build (any branch/PR):** GitHub → this repo → **Actions** → **build** → latest green run →
  *Artifacts* → `qbit-launcher-windows` (a zip with `qBit Launcher_x.y.z_x64-setup.exe` and an `.msi`).
- **From a release:** push a tag like `v0.2.0` on `main`; the **release** workflow publishes a GitHub
  Release with both installers attached.

Run the `-setup.exe`. It installs per user (no admin). It is unsigned, so SmartScreen warns:
**More info → Run anyway**.

### 2. Set up qBittorrent (once)

1. **Tools → Options → Web UI**: tick **Web User Interface (Remote control)**. Leave port `8080`
   unless it's taken.
2. Same page, **Authentication**: set a username and password.
   Alternative: tick **Bypass authentication for clients on localhost** and leave the username
   empty in the launcher.
3. Click **OK**. qBittorrent must be running whenever you use the launcher.
4. Search plugins: **View → Search Engine**, then the **Search** tab → **Search plugins…**.
   At least one must be installed and enabled. qBittorrent's search needs Python; if the Search tab
   asks for it, let it install Python.

Quick check: open `http://localhost:8080` in a browser. If you get the qBittorrent login page,
the launcher can connect.

### 3. Get a TMDB key (free, about 5 minutes)

1. Create an account at <https://www.themoviedb.org/signup> and confirm the email.
2. Go to <https://www.themoviedb.org/settings/api> → **Create** / request an API key → choose
   **Developer**, accept the terms, fill the form: name `qBit Launcher`, URL any valid one (e.g. the
   repo URL), type *Desktop Application*, summary "personal, non-commercial movie info app".
3. Copy either **API Key** (short, 32 characters) or **API Read Access Token** (long). Both work.

The key is required: movie search starts from TMDB.

### 4. Install VLC (recommended)

<https://www.videolan.org/vlc/>. With VLC installed, **Play** starts the movie with your audio
and subtitle language. Other players open through Windows and pick their own audio track.

### 5. First run

1. Start **qBit Launcher**.
2. Connect screen: address `http://localhost:8080`, your Web UI username and password, keep
   **Remember password** ticked (stored in Windows Credential Manager). **Connect**.
   Next launches connect automatically.
3. **⚙ Settings**: paste the TMDB key → **Test** → *Key works*. Check the **Player** box says VLC.
   Optional: save folder, category. **Save**.

### 6. Using it

1. **Preferences bar** (saved automatically): audio language, subtitles, quality cap, size
   (Smallest / Balanced / Best quality), max GB.
2. Type a movie title and press Enter. Add a year to pick a specific one (`Dune 1984`).
   The top TMDB match is selected; "Not this one?" lets you switch.
3. The launcher searches your plugins with the title (localized and original, plus year) and shows
   **Best release for you**, with why it was picked. **Download & play** starts it.
   "Show other releases" lists the rest if you disagree.
4. **Downloads** tab: progress, speed, and status:
   - *Buffering · ready in ~X (estimate)*: still filling the buffer;
   - *Ready to play*: a Windows notification is shown once; press **▶ Play**;
   - *Downloaded*: complete.
   **Play anyway** is always there if you want to try earlier.

How the pick works: releases must be this movie (title/original/alternative title, year ±1), not
CAM/TS, with at least one seed, and match your audio language, quality cap and max size. Among those,
more seeds win (needed for streaming), then resolution closest to your cap, source (BluRay/WEB-DL
first) and size per your size setting. Subtitles are a preference, not a requirement: release names
often don't list them. If nothing matches, the app tells you which preference ruled everything out
and offers to drop it.

How "ready to play" is estimated: the torrent downloads in order, first and last pieces first, and
only the movie file (samples/extras are skipped). The app knows how much of the file is there
without gaps from the start. Using the movie's length from TMDB (2 h assumed if unknown) and 75% of
your current speed, it's *ready* when the rest should arrive before playback reaches it, with at
least 90 seconds buffered. It's an estimate: if speed drops, VLC may pause to buffer.

### 7. Test checklist

- [ ] Search "Dune" → Dune: Part Two selected, poster/plot/trailer shown, other Dunes under "Not this one?"
- [ ] Best release matches your preferences (set Audio = Italian and check the pick has ITA)
- [ ] A preference nothing matches (e.g. Audio = Korean) → explanation + "Drop …" button
- [ ] Download & play → Downloads tab, buffering status, then "Ready to play" + notification
- [ ] ▶ Play → VLC opens with Italian audio (multi-language release)
- [ ] Only the movie file is downloading in qBittorrent (samples set to "Do not download")
- [ ] Pause / Resume / Remove work; app restart keeps the Downloads list

### Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| "Can't reach qBittorrent" | qBittorrent not running, Web UI disabled, or wrong port. Check `http://localhost:8080` in a browser. |
| "banned this IP" | Too many wrong passwords. Restart qBittorrent. |
| "TMDB key" messages | Settings → paste key → Test. |
| No release found | Your plugins didn't return this movie. Try other plugins, or the original title. |
| Wrong audio in VLC | The release has no track tagged with your language (check the release name), or VLC wasn't found (Settings → Player). |
| VLC stops to buffer | Download slower than estimated. Pause VLC for a minute. |
| "File not found on this PC" | qBittorrent saves to another machine or a path this PC can't see. |

### Sharing with a friend

They need the installer (send the `.exe` or give them access to the repo/release) and their own
qBittorrent with the Web UI enabled. Each person enters their own TMDB key.

---

## Develop

Prereqs (Windows): Node 22+, Rust stable (MSVC), WebView2 (already on Windows 10/11).

```sh
npm install
npm run tauri dev       # run with hot reload
npm test                # parser, ranking, ready-estimate tests (vitest)
cd src-tauri && cargo test   # qBittorrent, TMDB, downloads, player tests
npm run tauri build     # NSIS + MSI installers in src-tauri/target/release/bundle/
```

Live test against a real qBittorrent (adds Big Buck Bunny, CC-BY, in the stopped state):

```sh
cd src-tauri
QBT_URL=http://localhost:8080 QBT_USER=admin QBT_PASS=... cargo test --test live_qbittorrent -- --ignored --nocapture
```

`QBL_TMDB_BASE` overrides the TMDB API base URL (for a local mock server).

## Layout

- `src-tauri/src/qbit.rs`: qBittorrent Web API client (login, search, add) + tests
- `src-tauri/src/tmdb.rs`: TMDB search/details, trailer pick, plot fallback to English + tests
- `src-tauri/src/settings.rs`: settings JSON in the app config dir, password in Windows Credential Manager
- `src-tauri/src/lib.rs`: Tauri commands, TMDB cache
- `src-tauri/src/downloads.rs`: launcher downloads: movie file pick, contiguous bytes, path on disk
- `src-tauri/src/player.rs`: VLC/mpv detection and language arguments
- `src/parse.ts`: release-name parser
- `src/rank.ts`: movie matching + best-release ranking
- `src/ready.ts`: ready-to-play estimate
- `src/useReleaseSearch.ts`, `src/useDownloads.ts`: search and download polling
- `src/MovieView.tsx`, `DownloadsView.tsx`, `PrefsBar.tsx`, `SettingsScreen.tsx`, `ConnectScreen.tsx`: UI

Subtitles (OpenSubtitles) are planned for after v1.
