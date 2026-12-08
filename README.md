# qbit-launcher

Windows desktop front end for qBittorrent's built-in search. It talks to your own
qBittorrent through the Web UI API, searches with the plugins you installed there,
and sends the result you pick back to qBittorrent. It hosts and indexes nothing itself.

Stack: Tauri 2 (Rust backend, React + TypeScript frontend).

## qBittorrent setup

1. Tools → Options → Web UI → enable **Web User Interface (Remote control)**. Default port 8080.
2. Set a username and password there, or tick **Bypass authentication for clients on localhost**
   and leave the username empty in the launcher.
3. Search needs Python installed and at least one search plugin enabled (View → Search Engine).

## Install

Grab the latest installer from the **build** workflow artifacts (Actions tab → latest run →
`qbit-launcher-windows`). It's unsigned, so Windows SmartScreen will warn: More info → Run anyway.

## Develop

Prereqs (Windows): Node 22+, Rust stable (MSVC), WebView2 (already on Windows 10/11).

```sh
npm install
npm run tauri dev       # run with hot reload
npm run tauri build     # NSIS + MSI installers in src-tauri/target/release/bundle/
cd src-tauri && cargo test
```

Live test against a real qBittorrent (adds Big Buck Bunny, CC-BY, in the stopped state):

```sh
cd src-tauri
QBT_URL=http://localhost:8080 QBT_USER=admin QBT_PASS=... cargo test --test live_qbittorrent -- --ignored --nocapture
```

## Layout

- `src-tauri/src/qbit.rs` – qBittorrent Web API client (login, search, add) + tests
- `src-tauri/src/settings.rs` – URL/username in app config dir, password in Windows Credential Manager
- `src-tauri/src/lib.rs` – Tauri commands
- `src/` – React UI (connect screen, search screen)
