# qBit Launcher

Movie and TV launcher for Windows on top of your own qBittorrent. Type a movie or show title, set your
audio language / subtitles / quality once, and it picks the best release found by the
search plugins you installed in qBittorrent, downloads it in order (so you can start
watching early), tells you when it's ready to play, and opens it in VLC in your language, with
subtitles fetched from OpenSubtitles if you want them. A home page shows movies already out on
digital/Blu-ray, a watchlist tells you when a good release appears, and finished movies stop
seeding and are cleaned up after you watch them. TV shows work per episode or per season, and the
next episode is queued for you.
It hosts and indexes nothing itself.

Stack: Tauri 2 (Rust backend, React + TypeScript frontend).

---

## Guide: install, set up, test

### 1. Get the installer

Pick one:

- **From a build (any branch/PR):** GitHub → this repo → **Actions** → **build** → latest green run →
  *Artifacts* → `qbit-launcher-windows` (a zip with `qBit Launcher_x.y.z_x64-setup.exe` and an `.msi`).
- **From a release (recommended):** [Releases](https://github.com/micheleeva98/qbit-launcher/releases/latest)
  → *Assets* → `qBit-Launcher_x.y.z_x64-setup.exe`, or `…_x64-portable.zip` for the portable version.

**Portable version:** unzip anywhere (e.g. a USB stick) and run `qBit Launcher.exe`. The file
`portable` next to it turns on portable mode: settings, library info and the WebView's data are kept
in a `data` folder next to the exe instead of your user profile (passwords still go to Windows
Credential Manager). Starting any copy with `--portable` does the same. The portable version doesn't
update itself: the update bar links to the new zip; replace the exe and keep `data`.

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

### 4. OpenSubtitles account (optional, for subtitles)

Skip this if you don't need subtitles, or are happy with the ones inside the release.

1. Create a free account at <https://www.opensubtitles.com/en/users/sign_up> and confirm the email.
2. Logged in, open <https://www.opensubtitles.com/en/consumers> → **New consumer**: name
   `qBit Launcher`, leave the rest default → copy the **API key**.
3. In the launcher (setup wizard or ⚙ Settings → OpenSubtitles): API key, username, password →
   **Test**. The password is stored in Windows Credential Manager.

**Quota:** free accounts can download only a few subtitles a day (users report roughly 5–20/day;
OpenSubtitles changes it, so check your profile page). One movie uses one download, retries
included. The app shows how many are left after each download. VIP (paid) raises the limit.

### 5. Install VLC (recommended)

<https://www.videolan.org/vlc/>. With VLC installed, **Play** starts the movie with your audio
and subtitle language. Other players open through Windows and pick their own audio track.

### 6. First run: the setup wizard

The first start opens a checklist; each step shows ✓ or ✗ and what to do if it fails:

1. **qBittorrent installed**: found in the usual folders, with a *Start qBittorrent* button.
2. **Web UI**: address `http://localhost:8080`, username, password → **Connect**.
3. **Search plugins**: counts the enabled ones; tells you if Python is missing.
4. **VLC**: found or not.
5. **TMDB key**: paste → **Test** (required).
6. **OpenSubtitles** (optional): API key, username, password → **Test**.
7. **Preferences**.

**Finish** needs steps 2 and 5. Later: ⚙ Settings → Housekeeping → *Run setup again*.
Next launches connect automatically, and **start qBittorrent for you** if it isn't running
(Settings → Housekeeping to turn off).

### 7. Using it

**Language:** the app follows the Windows language (English or Italian); change it in ⚙ Settings →
*Language* or in the first step of the setup wizard. Error messages coming from qBittorrent, TMDB or
OpenSubtitles stay in English.

**Seasonal background:** a subtle, slowly moving scene behind the app: out-of-focus Christmas lights
and snow in December, snow under a faint aurora in winter, drifting blossoms and light shafts in
spring, a calm sea at sunset in summer, tumbling leaves in autumn, rising hearts for Valentine's Day,
and a full moon with passing clouds, bats and two candle-lit pumpkins for Halloween. ⚙ Settings → *Appearance*: **Automatic** (changes with the date), **Always the same
theme** (pick one) or **Off**. Changing it previews right away; Save keeps it. Windows' *Animation
effects* off (Accessibility → Visual effects) stops the motion.

**Starting a movie:** **Download & play** keeps you on the movie page: the download shows up right
there with its progress, *ready in ~X (estimate)* and **▶ Play**. A bar at the bottom of every page
(the *dock*) shows what's downloading, with ▶ as soon as it's ready; click a title to open its page.
The Library tab is only needed to manage files.

**Home** (every row lists only movies with a digital or Blu-ray release date on TMDB, so a proper
release, not a cinema cam, should exist):
- **Movie of the day** at the top: one of your first recommendations, a different one each day.
- **What should I watch tonight?**: pick a mood (laugh, thrill, action, feel-good, scary, short &
  light, hidden gem, something new, …) and how much time you have (*up to 2 h*, or *Finish by 23:30*);
  or type a movie for **Like X but…** (shorter, lighter, darker, newer, older). You get **2 safe
  picks** that match your taste (better-rated first) and **1 wildcard** (★ 7+, in none of the genres
  you clearly like; if none starts quickly, a third safe pick takes the slot); a
  watchlist movie that fits takes a safe slot. Each has a quick-to-start release (*Fastest to start*,
  an estimate from seeders) and **Download & play**.
  - *Your taste*: see *How your taste is scored* below. It also learns: starting a pick pulls toward movies like it,
    👎 on a pick or *Find others* without starting one pushes away.
  - Picks shown in the last 7 days come back only when nothing else fits.
  - While the app is idle it checks releases for your likely picks every 3 hours and remembers them
    for a day, so Tonight often shows picks instantly.
- **Genre chips** under it open *Browse* (most popular first, *Load more*).
- **Continue your shows**: for TV shows you're watching, the next episode you haven't seen.
- **Continue the series**: when you watched a movie that's part of a TMDB collection, the next part
  you don't have yet.
- **Recommended for you**: TMDB's recommendations for up to 40 of your favourites (picked across the
  genres you like, others every day) and up to 8 films from your watchlist, ordered by the rating
  you'd probably give them. "Similar to X" says which movie it came from. A film shown at the front on
  4 different days without a reaction moves to the back for 3 weeks.
- *New on digital & Blu-ray* (last 90 days).
- **From directors you rate highly**: unseen films by 5 of your best-rated directors (at least 2 films
  rated), others every day.
- **Because you like <genre>**: one row for each of your 4 favourite genres (from your
  ratings; most-liked first).
- *Popular on digital & Blu-ray* (last 3 years), for your TMDB language's country.

**How your taste is scored:** every rating (Letterboxd stars, 👍 = 4.5★, 👎 = 1.5★) is compared with your
own average, and the app works out how many stars each genre, theme, director, actor and decade adds or
takes away. One film counts little, several count more. The TMDB rating is added on top (an estimated
0.4★ per point). Films with no rating are only hidden, they don't shape your taste.

Every suggestion has **✓ Seen** (watched elsewhere: never suggested again, counts as watched for
recommendations), **✕ / 👎** (not interested: hidden, and its similar movies are pushed down) and,
on recommendations, **👍** (more like this). After **✓ Seen** the card stays for 10 seconds and asks
*Liked it? 👍 👎* so you can rate it right away (or **Undo**). The **Watched** tab lists them all.

**Already watched** movies carry a white tick on a dimmed poster wherever they can still show up (a
person's filmography, the search matches, the watchlist, similar movies), and their page says so.
That covers movies you marked as seen and movies you played to the end from the library.

1. **Preferences bar** (shown on a movie, saved automatically): audio language, subtitles, quality
   cap, **Release priority** (**Fastest to start**, the default / Smallest file / Balanced / Best
   quality: what decides between releases that pass your filters), max GB. *Fastest
   to start* favours the most seeded, smaller releases: it's an estimate from the seeder count, which
   plugins report but which isn't a measured speed. **Advanced ▾**: HDR defaults to **Prefer SDR**,
   which only ranks releases without an HDR/Dolby Vision tag higher (most non-HDR names don't say
   "SDR", so no tag counts as SDR); the other HDR choices and the rest are strict filters: HDR
   (SDR only / HDR10 / Dolby Vision), codec (H.264 / H.265 / AV1), source (Remux / Blu-ray / WEB-DL /
   any web), audio format (5.1+ / lossless / Atmos), bit depth and minimum seeds. A release whose name
   doesn't mention the feature is skipped, so these can rule out everything: the app then offers to
   drop the filter that's in the way. Dolby-Vision-only releases are ranked down unless you ask for
   Dolby Vision, because VLC often shows them with purple/green colours.
2. Type a movie title. Suggestions with poster, title, release date and rating appear as you type:
   click one, or use the arrow keys and Enter. Or just press Enter to search what you typed.
   Famous titles come first, also half-typed ("reve" finds The Revenant), misspelled, or by initials
   ("lotr"). Actors and directors work too. The app keeps a list of about 4,000 well-known titles for
   this, fetched from TMDB on first start and once a week.
   Add a year to pick a specific one (`Dune 1984`).
   The top TMDB match is selected; "Not this one?" lets you switch. Shows appear there too, tagged
   **TV**. Audio = English also accepts releases with no language in the name (the usual convention
   for English scene releases).
3. The launcher searches your plugins with the title (localized and original, plus year) and shows
   the best release for you on one line under **Download & play**, with why it was picked (hover it for
   the file name).
   "Show other releases" lists the rest if you disagree.
4. The movie page also shows the age rating for your country (else the US one), runtime, director /
   writers / composer (at the end of the page) and cast (click a name for their filmography), genres and
   keywords (click to browse), *Similar movies*, *Part of … collection*, and a ✓ for already watched. It has **Trailer** (plays inside the app; *Not playing? Open on YouTube* if it
   stays blank), **+ Watchlist**, and links to TMDB, IMDb and Letterboxd.
   If the movie isn't out on digital or Blu-ray yet, the page says so, with the earliest dates TMDB
   has for any country. *Probably not out* means it opened in the last 180 days and TMDB lists no
   home release date: that's a guess, TMDB may just be missing it.
5. **TV show page**: season chips with how many episodes you've watched, **⬇ Download entire season**
   at the top, and next to each episode **⬇ Download & play** (the next one to get is white), then
   progress, *ready in ~X (estimate)*, *Play anyway* → **▶ Play**, and **Mark watched**.
   - For one episode, single-episode torrents and season packs are ranked together: a well-seeded
     pack often starts faster. From a pack (or an E01-E10 range) **only that episode's file is
     downloaded**; the others are set to "do not download" in qBittorrent once it knows the files.
   - Another episode that's in a pack you already have is taken from that pack (no new search).
   - Playing an episode marks it watched, and with *TV: when you play an episode, start downloading
     the next one* (⚙ Settings, on by default) the next one is started in the background, the same way.
   - If the files in a pack aren't named S01E05 / 1x05, the app can't tell them apart and downloads
     the whole pack.
6. **Library** tab: filter chips (All / Downloading / Ready to watch / Watched), title filter, sort, and how
   much space the library uses.
   - *Downloading*: everything not fully downloaded, including what you've already started
     watching: progress, speed, *Buffering · ready in ~X (estimate)*, Pause/Resume/Remove.
     ⋮ → **Limit download speed…** caps one download (the global limit under *Speed* still applies).
     **Play anyway** is always there if you want to try earlier.
   - *Ready to watch*: poster grid with age rating, runtime and "ends ~HH:MM" if you start now;
     click to play. A Windows notification is shown once when a
     movie becomes ready.
   - *Continue watching*: movies you've started, with "deleted in N days".
   - If you chose a subtitle language and set up OpenSubtitles, the subtitle is downloaded as soon as
     the movie is ready (matched to the exact file by hash when possible, otherwise by release name),
     saved next to the movie as `Movie.it.srt`, and loaded by VLC. The card shows which one, or the
     error with a **retry** link.
   - A yellow warning appears when less than 10 GB is free on qBittorrent's download drive; the
     movie page warns before a download that wouldn't fit.
7. **Watchlist** tab (filters: All / Available / Waiting, title filter, sort): movies you added. While the app is open it checks them every 6 hours (first
   check 1 minute after start; *Check now* for an immediate one) with your current preferences. When a
   matching release with at least 5 seeds appears, the movie is marked *Available* and you get a
   Windows notification. It does not download by itself. Nothing is checked while the app is closed.
8. **Watched** tab: everything you played here or marked ✓ Seen, plus your TV shows with episode
   counts. Filter by where you watched it and by rating, change 👍/👎, or **Remove** a title.
   **Stats**: hours watched (an estimate from TMDB runtimes, as if each title was watched to the
   end), movies and episodes, top genres and directors, and per year a recap with your 👍 favourites.
   **Import from Letterboxd** (Settings → Letterboxd): on letterboxd.com go to Settings → Data →
   *Export your data*, then pick the downloaded .zip (or `watched.csv` + `ratings.csv`). Films are
   matched to TMDB by title and year, added to Watched with your ★ rating, and 4★+ counts as 👍,
   2★ and below as 👎 (a 👍/👎 you gave in the app wins). Importing again only adds what's new.
9. **Subtitles out of sync?** Under a movie with subtitles, **↻ Out of sync? Next subtitle**
   downloads the next-best OpenSubtitles match (it cycles through all of them, "2 of 7") over the
   current file. If the launcher started VLC for that movie and VLC is still open, VLC is restarted at
   the same point (3 seconds earlier) with the new subtitle; otherwise press Play again. Each one uses
   one of your daily OpenSubtitles downloads.
10. **📺 TV mode** (button in the footer, bottom right, or **F11**): full screen and bigger text, for a TV across
   the room. Arrow keys (or a remote / air mouse that sends arrows) move a yellow highlight to the
   nearest button in that direction, **Enter** selects, **Esc**/Back goes back. F11 again leaves it.

11. **Continue watching** (top of Home): VLC reports where you are every 5 seconds; close VLC and the
   movie or episode shows up here with a progress bar and "N min left". **Play** anywhere resumes
   5 seconds before that point; **Start over** (or ⋮ → *Play from the start*) starts from 0. Watching
   to the last 7% (or last 2 minutes) clears it. For shows, the next episode you have appears here
   too. Resuming needs VLC or mpv: other players always start from the beginning.
   If the download was paused before it finished, any **Play** (PC or phone) also restarts it.
12. **⋮ menu** on every download (shows the release name and size at the top): *Remove…* (delete the file, or keep it), *Watch now* (pauses the other downloads until this one's file is
   done, then they resume by themselves), *Play from the start*, *Show in folder*, *Keep*, *Copy
   release name*, and **⛔ Bad release: block and replace…**: pick what's wrong (fake, bad quality,
   audio out of sync, other); the release goes on the blocklist (never picked or listed again), the
   next-best release is started and the bad one is deleted. On a movie page, **⛔ Block** under the
   best release skips it before downloading. ⚙ Settings → *Blocked releases* lists them, with
   **Unblock**.
13. **Download order**: in the Library, drag downloads (⠿) to reorder them. This sets qBittorrent's
   queue order, which only matters if *Torrent queueing* is on in qBittorrent (Options → BitTorrent);
   *Watch now* works either way.
14. **Dead downloads**: a download with no seeds and no progress for 15 minutes (⚙ Settings, 0 = off)
   is replaced automatically by the next-best release (the dead one is blocked and deleted). A note
   in the Library says what happened. If nothing else matches your preferences, it's kept.
15. **Next episode**: playing an episode downloads the next one (if it has aired). If the current one
   is still downloading, the next one waits (queued, stopped) so it doesn't slow down what you're
   watching, and starts when the current file is done.
16. **Follow a show** (🔕 Follow on the show page): the app checks TMDB every 6 hours while it's open
   (first check 30 seconds after start) and the 🔔 in the top bar shows new episodes. In-app only, no
   Windows notification. *Download new episodes automatically* starts them with your preferences.
   **Unfollow** (show page or 🔔 panel) stops the checks and removes that show's alerts.
17. **Languages per show**: on a show page, *For this show: Audio / Subtitles* overrides your default
   languages for every episode of that show (release choice and VLC tracks). The first download from
   a show saves the languages you used, so later episodes keep them even if you change your defaults.
18. **⧉ Mini window** (footer, bottom right): a small always-on-top window with download progress, "ready in" and
   ▶ Play. Click ⧉ again (or close it) to hide it.
19. **🩺 Health check** (⚙ Settings): checks qBittorrent, search plugins, Python, TMDB, OpenSubtitles,
   VLC and disk space, with what to do for each problem.
20. **⇅ Speed** (footer): qBittorrent's maximum download and upload speed. Upload defaults to
   100 KB/s: it can't be 0 (0 means unlimited in qBittorrent), and peers send less to clients that
   upload almost nothing, so going much lower slows your downloads. These are qBittorrent's global
   limits, so they apply to every torrent, not only the launcher's.
21. **📱 Phone page** (⚙ Settings → *Phone page*, off by default): scan the QR code with a phone on the
   same Wi-Fi. Search, download (the PC picks the release with your preferences), see progress, and
   play on the PC with a remote: pause, skip, seek, volume, subtitle and audio track, previous/next
   episode. The volume slider is Windows' own volume (above 100% the player amplifies); it goes back
   to what it was when the player closes. *Advanced* on the remote chooses the PC screen the player goes to (e.g. the TV; it also
   moves a movie that's already playing) and has playback speed, subtitle and audio timing and a sleep
   timer. The TV has to be on, with Windows extending the desktop to it (Windows key + P → *Extend*).
   Add the page to the phone's home screen to open it like an app. Resuming, controls and
   *next episode* need VLC or mpv. The launcher has to be running (the tray is enough). It answers on
   port 8765, over plain HTTP, only with the key inside the code; *New code* locks out phones paired
   before. Don't open that port on your router: for use away from home, a VPN such as Tailscale is safer.

**Housekeeping** (⚙ Settings):
- *Stop seeding when a movie finishes* (on by default): the torrent is stopped in qBittorrent once
  complete. The app checks while it's open, so a download that finishes while it's closed is stopped
  at next start.
- *Delete movies and shows N days after you last watch them* (30 by default, 0 = never): counted
  from the **last** Play, and only once the download is fully watched: complete, played to the end
  (in VLC/mpv the app sees the credits; opening a movie for a minute doesn't count), and for shows
  every episode. You get a notification listing what was deleted. A movie you stopped half way, or a
  season in progress, is never deleted. Deletes the torrent **and the file**. **Keep** protects it.
- *When less than N GB are free, delete watched downloads early* (0 = off, the default): same rule,
  oldest last Play first, only as many as needed, never **Keep**-protected ones or what's playing.
- Housekeeping runs in the background every 10 s while the app is open, even minimized.
- *Closing the window keeps the app running in the tray* (off by default: closing quits): cleanup, followed shows and
  the next-episode queue keep working. Tray icon: click to open, right-click → **Quit**. Starting the
  app again while it runs just brings it to the front. *Start with Windows* (off by default) starts it
  in the tray at login.
- If qBittorrent closes while the app is open (and *Start qBittorrent automatically* is on, and it's
  on this PC), the app starts it again within about 10 s.
- *Replace dead downloads* skips downloads waiting in qBittorrent's queue or being checked, and does
  nothing while qBittorrent has no internet connection. A stalled release is blocked only once a
  replacement has actually started.
- The Library has a **disk meter**: library, watched downloads that can go, and free space, with
  **🧹 Free up X GB** to delete all fully watched (not kept) downloads now. It lists them before you
  confirm.
- *Start qBittorrent automatically* (on by default).
- New in 0.6.1: if you were still on the old defaults (Balanced / any HDR), the app switches you once
  to *Fastest to start* and *Prefer SDR*. Change them back in the preferences bar if you prefer.

How the pick works: releases must be this movie (title/original/alternative title, year ±1), not
CAM/TS, with at least one seed, and match your audio language, quality cap and max size. Among those,
more seeds win (needed for streaming), then resolution closest to your cap, source (BluRay/WEB-DL
first) and size per your size setting. Subtitles are a preference, not a requirement: release names
often don't list them. If nothing matches, the app tells you which preference ruled everything out
and offers to drop it.

How "ready to play" is estimated: the torrent downloads in order, first and last pieces first, and
only the movie file (samples/extras are skipped). Using the movie's length from TMDB (2 h assumed
if unknown) and 90% of your speed (the higher of the last-2-minutes average and the current
speed), it's *ready* when what's still missing should arrive before playback reaches it, with at
least 60 seconds on disk without gaps from the start. Once a download is *ready*, it stays ready
(Play doesn't flip back to *Play anyway*). It's an estimate: if speed drops, VLC may pause to buffer.

### 8. Updates

Installed apps check for a new version at start and every 12 hours, and show a blue bar:
**Install and restart**. Needs, once:
1. The repo is **public** (Settings → General → Danger Zone → Change visibility). The app downloads
   `latest.json` and the installer from this repo's Releases without any login.
2. The secret **TAURI_SIGNING_PRIVATE_KEY** (repo → Settings → Secrets and variables → Actions → New
   repository secret) holds the private half of the key whose public half is `plugins.updater.pubkey`
   in `src-tauri/tauri.conf.json`. The app refuses updates not signed with it. Keep a copy somewhere
   safe: if it's lost, installed apps can't update anymore and everyone must reinstall by hand once.

To publish a version: bump `version` in `package.json`, `src-tauri/Cargo.toml` and
`src-tauri/tauri.conf.json`, merge to `main`, then GitHub → **Releases** → **Draft a new release** →
*Choose a tag* → type `v0.13.0` → *Create new tag* → **Publish**. Pushing the tag starts the **release**
workflow, which builds, signs and attaches the installers and `latest.json` to that release (about
15 minutes). Installed apps see the update once those files are attached.

### 9. Test checklist

- [ ] First start → setup wizard; all steps ✓ except the optional ones you skipped; Finish → Home
- [ ] Home shows two rows of posters; clicking one opens the movie page
- [ ] After watching or downloading a movie, *Recommended for you* fills; ✓ Seen / ✕ remove a movie from
      every row; Library → Your ratings → Undo brings it back
- [ ] Watch a first part (e.g. Dune 2021) → *Continue the series* offers the next one
- [ ] Movie page: click the director → filmography; click a genre → Browse; Similar movies row
- [ ] (after a second release) the update bar appears and Install and restart updates the app
- [ ] Close qBittorrent, restart the launcher → qBittorrent starts and the launcher connects (up to ~25 s)
- [ ] Search "Dune" → Dune: Part Two selected, poster/plot shown, other Dunes under "Not this one?"
- [ ] ▶ Trailer plays inside the app (or the fallback link opens YouTube); Letterboxd link opens the film
- [ ] Advanced → HDR = SDR only → pick changes to a non-HDR release; Codec = AV1 → "Drop …" offered
- [ ] Best release matches your preferences (set Audio = Italian and check the pick has ITA)
- [ ] A preference nothing matches (e.g. Audio = Korean) → explanation + "Drop …" button
- [ ] Download & play → Downloads tab, buffering status, then "Ready to play" + notification
- [ ] ▶ Play → VLC opens with Italian audio (multi-language release)
- [ ] Only the movie file is downloading in qBittorrent (samples set to "Do not download")
- [ ] Subtitles = Italian + OpenSubtitles set → card shows "✓ subtitles …", a `.it.srt` next to the
      file, and VLC shows them
- [ ] When complete: qBittorrent shows the torrent as stopped (not seeding)
- [ ] After Play the movie is under *Continue watching* with "deleted in 30 d"; Keep hides that
- [ ] + Watchlist on a movie → Watchlist tab → Check now → green outline + notification if found
- [ ] Pause / Resume / Remove work; app restart keeps the Library
- [ ] Search "The Bear" → TV page; Download & play on an episode → best of single episode / season pack; from a pack only that episode downloads; another episode reuses the pack
- [ ] Play an episode → marked watched; next episode starts downloading (if a single release exists)
- [ ] ✓ Seen on a suggestion → "Liked it? 👍 👎" appears; the movie shows in the Watched tab
- [ ] Release priority = Fastest to start → pick moves to a well-seeded, smaller release; Smallest file / Best quality change the pick even when the bigger / smaller file has more seeds
- [ ] Settings → Language → Italiano → the whole app switches to Italian; Save keeps it after restart
- [ ] Download & play → you stay on the movie page with progress and ▶ Play; the dock at the bottom
      shows it on every page
- [ ] Remove… shows Keep file / Delete file / Cancel buttons
- [ ] 🍿 Tonight → pick a mood and time → 3 movies with Download & play (takes up to a minute or two)
- [ ] With subtitles: ↻ Next subtitle while VLC plays → VLC restarts near the same point with the new one
- [ ] Watched → 📊 Stats shows hours, genres, directors; a year chip shows its recap
- [ ] 📺 (or F11) → full screen, arrows move the yellow highlight, Enter opens, Esc goes back
- [ ] Portable zip: unzip, run, a `data` folder appears next to the exe
- [ ] Play a movie early (while downloading) → it stays under Library → Downloading
- [ ] 0.7.0: play a movie in VLC, close it after a few minutes → Home shows it under *Continue
      watching*; Play resumes there; ⋮ → *Play from the start* starts at 0
- [ ] Pause an unfinished download, press Play → the player opens and the download runs again
- [ ] ⋮ → *Bad release* → *Audio out of sync* → another release starts, the old one is deleted, and
      it's listed in Settings → *Blocked releases*
- [ ] Two downloads running → ⋮ → *Watch now* on one → the other shows *Queued* and starts once the
      first file is done
- [ ] Play an episode that's still downloading → the next episode appears *Queued*
- [ ] 🔕 Follow on a running show → 🔔 → *Check now* (nothing new yet); Unfollow removes it
- [ ] Show page → *For this show: Audio* = Italian → a new episode download picks an Italian release
- [ ] Footer: ⧉ opens the mini window on top (again closes it); ⇅ Speed sets limits (check them in qBittorrent's status bar)
- [ ] ⋮ → *Limit download speed…* → 1 MB/s on a running download → it slows down and shows *(max 1 MB/s)*
- [ ] ⋮ on a poster in the first column opens fully inside the window
- [ ] ⚙ Settings → 🩺 Health check: every line green, or a fix hint
- [ ] Library disk meter shows library / watched / free; 🧹 Free up lists the titles and asks before deleting
- [ ] 0.8.0: stop a movie half way in VLC → it's not counted as watched by 🧹 Free up and shows no "Deleted in" badge
- [ ] Play with mpv instead of VLC → close it mid-movie → *Continue watching* resumes there
- [ ] Press Play on a second movie while VLC plays the first → the first VLC closes
- [ ] ⋮ → Remove → Delete file while VLC plays it → VLC closes and the file is gone from disk
- [ ] A release whose torrent has an `Italian.srt` inside, Subtitles = Italian, no OpenSubtitles →
      VLC shows the bundled Italian subtitle
- [ ] Close qBittorrent while the app is open → within ~10 s it starts again and the Library comes back
- [ ] Add in qBittorrent by hand a magnet, then Download & play the same release in the app → it is
      adopted (shows in the Library) instead of "duplicate"
- [ ] Mini window shows the same progress as the main window (it no longer polls on its own)
- [ ] 0.12.0: close the window → the app quits. With *keep running in the tray* on: a notification says it's still running; tray icon click reopens it;
      right-click → Quit closes it; starting the app again while in the tray opens the same window
- [ ] Settings → *Start with Windows* → sign out and in → the app starts in the tray
- [ ] Open a movie in VLC and close it within a minute → it does **not** count as watched (no 🧹 Free up)
- [ ] ↻ Next subtitle while VLC plays → the new subtitle appears without VLC restarting
- [ ] 🍿 Tonight → ✓ Seen on a pick → 👍/👎 → the card is replaced by another movie; ✕ does the same
- [ ] App in Italian → disconnect qBittorrent → the error is in Italian
- [ ] Health check shows *Saved data* and *Background tasks* lines
- [ ] Unplug the network → an orange bar says qBittorrent has no internet connection
- [ ] 0.10.0: movie page → the ⚙ pill next to the search box opens/closes the release preferences
- [ ] Home rows: no scrollbar; ‹ › on hover; grey placeholders while loading
- [ ] Watched tab: months as headings, ~9 posters per row, 👍👎✕ on hover, *Rate these* strip
- [ ] 🍿 Tonight → 2 *Safe bet* + 1 *Wildcard* with a reason line; *Finish by* limits the runtime;
      type a movie in *something like…* → *…but shorter* → picks are shorter than it
- [ ] Leave the app open ~5 min idle, then 🍿 Tonight → some picks appear within seconds
- [ ] 0.11.0: scroll down Home → open a movie → Back → same spot; same after switching tabs
- [ ] Watched: hover a rated poster → the badge hides, 👍 👎 ✕ show at the bottom; *Rate these* cards are even
- [ ] 🍿 Tonight: a *Wildcard* is never in a genre you rate well; low-rated movies (< 6.5) rarely show
- [ ] 0.12.0: drag a row with the mouse (a drag doesn't open a movie); the wheel scrolls the page; arrows centred
- [ ] 0.13.0: Tonight → 😂 Laugh: live-action comedies, no animation (🎨 Animation has its own mood)
- [ ] 0.13.0: Library → Downloading: drag a card (or ⠿) up/down; with qBittorrent's queue off, a note offers to turn it on
- [ ] 0.13.0: Home in December shows 🎄 Christmas movies (Halloween in October, Valentine's in early February)
- [ ] 0.13.0: mouse Back button = ← Back (on another tab: back to Home); Forward reopens the page you left
- [ ] 0.14.0: Settings → Letterboxd → pick the export .zip → progress bar → "N films matched"; Watched shows ★ ratings; import again → 0 new
- [ ] 0.14.1 (after a big Letterboxd import): Home rows are full; *Continue the series* lists many series (first open takes ~1–2 min to read your history); Browse a genre fills a full grid
- [ ] 0.19.0: search *Blade Runner 2049*, *Wonder Woman 1984* → the movie is found and gets a release
- [ ] 0.19.0: movie page in a small window and in 📺 TV mode → Library, Watched, 🔔 and ⚙ stay visible in the top bar
- [ ] 0.19.0: add one more episode to a season pack that already finished → it downloads
- [ ] 0.19.0: Remove a movie with its files → the .srt the app downloaded goes too
- [ ] 0.19.0: start the app with qBittorrent unreachable → the connect screen says why
- [ ] 0.21.0: Settings → *Phone page* → allow the Windows firewall prompt → scan the code → the page opens
- [ ] 0.21.0: phone → Search → Download → lock the phone → the download is in the Library
- [ ] 0.21.0: phone → Play on PC → VLC opens full screen; pause, ±10/30 s, volume, subtitles, next episode work
- [ ] 0.21.0: with the launcher in the tray for 10 minutes, Download from the phone still finds a release
- [ ] 0.27.0: phone → Remote → Advanced → tap the other screen while a movie plays → it moves there, still full screen
- [ ] 0.27.0: with that screen chosen, Play on PC from the phone → the movie opens there
- [ ] 0.28.0: phone → Remote → move the volume → Windows' volume moves with it; change it on the PC → the phone follows; close the movie → it goes back to what it was
- [ ] Movie page: *Not this release?* under the best release → asks once → another release is picked
- [ ] Browse a genre / a person's page / Watchlist → ✓ Seen works there too

### Troubleshooting

- **Windows Firewall asks about VLC** when you press Play: the launcher turns on VLC's web interface on
  `127.0.0.1` only (password-protected), so it can read the playback position for *Next subtitle*.
  Allowing it or not changes nothing else; if it's blocked, Next subtitle asks you to press Play again.

| Symptom | Cause / fix |
| --- | --- |
| "Can't reach qBittorrent" | qBittorrent not running, Web UI disabled, or wrong port. Check `http://localhost:8080` in a browser. |
| "banned this IP" | Too many wrong passwords. Restart qBittorrent. |
| "TMDB key" messages | Settings → paste key → Test. |
| No release found | Your plugins didn't return this movie. Try other plugins, or the original title. |
| Wrong audio in VLC | The release has no track tagged with your language (check the release name), or VLC wasn't found (Settings → Player). |
| VLC stops to buffer | Download slower than estimated. Pause VLC for a minute. |
| "File not found on this PC" | qBittorrent saves to another machine or a path this PC can't see. |
| Subtitles: "daily limit" | OpenSubtitles quota used up; it resets after 24 h. Retry later. |
| Subtitles: "login failed" | Wrong OpenSubtitles username/password, or the API key belongs to another account. Settings → Test. |
| Subtitles: "none found" | Nobody uploaded that language for this movie. Pick another language or use the release's own. |
| Trailer stays blank | YouTube refused the embed. Use *Not playing? Open on YouTube*. |
| qBittorrent doesn't auto-start | Installed in an unusual folder. Start it yourself, or reinstall to the default location. |
| Home is empty | Few movies with digital/Blu-ray dates for your country. Change the TMDB language (e.g. en-US). |

### Sharing with a friend

They need the installer (send the `.exe` or give them access to the repo/release) and their own
qBittorrent with the Web UI enabled. Each person enters their own TMDB key, and their own
OpenSubtitles account if they want subtitles (a shared account would share the daily quota).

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

`QBL_TMDB_BASE` and `QBL_OS_BASE` override the TMDB and OpenSubtitles API base URLs (for a local
mock server).

## Layout

- `src-tauri/src/qbit.rs`: qBittorrent Web API client (login, search, add) + tests
- `src-tauri/src/tmdb.rs`: TMDB search/details, trailer pick, plot fallback to English + tests
- `src-tauri/src/settings.rs`: settings JSON in the app config dir, password in Windows Credential Manager
- `src-tauri/src/lib.rs`: Tauri commands, TMDB cache
- `src-tauri/src/downloads.rs`: launcher downloads: movie file pick, contiguous bytes, path on disk
- `src-tauri/src/player.rs`: VLC/mpv detection, language/subtitle arguments and remote control
- `src-tauri/src/screens.rs`: the PC's screens and moving the player's window between them
- `src-tauri/src/phone.rs`: the phone page's web server; `phone.html` and `src/Phone*.tsx` are the page,
  `src/usePhoneRequests.ts` does its downloads in the main window
- `src-tauri/src/opensubs.rs`: OpenSubtitles search, ranking (file hash, release name), download
- `src-tauri/src/system.rs`: find/start qBittorrent, find Python
- `src/parse.ts`: release-name parser
- `src/rank.ts`: movie matching + best-release ranking
- `src/ready.ts`: ready-to-play estimate
- `src/useReleaseSearch.ts`, `src/useDownloads.ts`, `src/useWatchlist.ts`, `src/useFeedback.ts`: search,
  download polling (+ subtitles, notifications), watchlist checks, seen/liked/not-interested ratings
- `src/nav.ts`: Home-tab navigation (movie, person, browse) with Back
- `src/HomeView.tsx`, `MovieView.tsx`, `LibraryView.tsx`, `WatchlistView.tsx`, `PrefsBar.tsx`,
  `SettingsScreen.tsx`, `SetupWizard.tsx`, `ConnectScreen.tsx`, `TrailerModal.tsx`, `PersonView.tsx`,
  `BrowseView.tsx`, `Posters.tsx`, `UpdateBanner.tsx`: UI
