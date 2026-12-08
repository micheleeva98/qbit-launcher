# qBit Launcher

Windows desktop front end for qBittorrent's built-in search. It talks to your own
qBittorrent through the Web UI API, searches with the plugins you installed there,
reads release names (resolution, language, codec, source, HDR, audio), adds posters,
plots and trailers from TMDB, and sends the release you pick back to qBittorrent.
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
   **Developer**, accept the terms, fill the form (personal use, any URL is fine).
3. Copy either **API Key** (short, 32 characters) or **API Read Access Token** (long). Both work.

Without a key everything works except posters, plots and trailers.

### 4. First run

1. Start **qBit Launcher**.
2. Connect screen: address `http://localhost:8080`, your Web UI username and password, keep
   **Remember password** ticked (stored in Windows Credential Manager). **Connect**.
   Next launches connect automatically.
3. Top right → **Settings**:
   - paste the TMDB key → **Test** → should say *Key works*; pick the plot language (default `it-IT`);
   - optional: save folder, category, "add stopped";
   - optional: audio languages to pre-select in filters (e.g. Italian), hide CAM (on by default).
   - **Save**.

### 5. Using it

- Type a title, pick plugin (or all enabled) and category, **Search**. Results stream in.
- **Poster strip**: results are grouped by title and matched on TMDB. Click a poster to show only
  that title and open the side panel (plot, rating, genres, runtime, **Trailer** opens YouTube in
  your browser, TMDB/IMDb links).
- **Left filters**: resolution, audio language, codec, source, HDR only, hide CAM, min seeds,
  max size (GB), text filter. Numbers on chips are counts with the other filters applied.
- **Table**: badges show what was read from the name (source, codec, 10bit, HDR/DV, audio,
  language in green, subtitles in purple). Click headers to sort.
  **Mbps\*** is an *estimated* average bitrate (size ÷ TMDB runtime, movies only): a quick way
  to compare compression between releases.
- **Download** sends the release to qBittorrent with your Settings defaults. Watch progress in
  qBittorrent itself.

### 6. Test checklist

Run through this after installing; tell Claude what fails.

- [ ] Wrong password → "Wrong username or password"; right one → search screen, version shown top right
- [ ] Close and reopen → connects without asking
- [ ] Plugin dropdown lists your enabled plugins
- [ ] Search a known movie → results appear within seconds, poster strip fills in
- [ ] Badges look right on a few names (resolution, ITA/ENG, x265 → HEVC, SUB ITA)
- [ ] Language filter "Italian" keeps only Italian-audio releases
- [ ] Poster click → side panel with Italian plot; Trailer opens YouTube
- [ ] Download → shows "Added" and the torrent appears in qBittorrent (in the save folder if set)
- [ ] Settings → Save → filters pick up the new default languages

### Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| "Can't reach qBittorrent" | qBittorrent not running, Web UI disabled, or wrong port. Check `http://localhost:8080` in a browser. |
| "banned this IP" | Too many wrong passwords. Restart qBittorrent. |
| No plugins listed | Install/enable plugins in qBittorrent's Search tab (needs Python). |
| Download "Failed" | Hover it for the reason. Some plugins return links only the plugin can fetch; qBittorrent 5.x handles that, 4.x may not. |
| No posters | No/invalid TMDB key (Settings → Test), or the name couldn't be matched. |
| Wrong poster | Title guessed from the release name didn't match; the results are still correct. |

### Sharing with a friend

They need the installer (send the `.exe` or give them access to the repo/release) and their own
qBittorrent with the Web UI enabled. Each person enters their own TMDB key.

---

## Develop

Prereqs (Windows): Node 22+, Rust stable (MSVC), WebView2 (already on Windows 10/11).

```sh
npm install
npm run tauri dev       # run with hot reload
npm test                # release-name parser tests (vitest)
cd src-tauri && cargo test   # qBittorrent + TMDB client tests (mocked HTTP)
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
- `src/parse.ts`: release-name parser (+ `parse.test.ts`)
- `src/filters.ts`, `src/FilterSidebar.tsx`: filtering and facet counts
- `src/SearchScreen.tsx`, `TitleStrip.tsx`, `DetailPanel.tsx`, `SettingsScreen.tsx`, `ConnectScreen.tsx`: UI

Subtitles (OpenSubtitles) are planned for after v1.
