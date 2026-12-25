import { useEffect, useRef, useState } from "react";
import { api, formatClock } from "./api";
import { t } from "./i18n";
import { formatDuration } from "./ready";
import { nextEpisode } from "./tv";
import { phoneApi, Remote, Track } from "./phoneApi";
import { playingInfo } from "./phonePlaying";
import { usePhone } from "./PhoneApp";
import { PIcon } from "./PhoneIcons";
import { ContinueList } from "./PhoneLibrary";
import PhoneAdvanced from "./PhoneAdvanced";

/** What was just pressed, until the player confirms it. */
type Pressed = { time?: number; paused?: boolean; volume?: number; speed?: number; subtitleDelay?: number; audioDelay?: number };

/** Player state between two polls: the clock runs on, and what you just pressed shows at once. */
export type Live = NonNullable<ReturnType<typeof useLive>>;
function useLive() {
  const { playing } = usePhone();
  const st = playing?.status ?? null;
  const [, tick] = useState(0);
  const seen = useRef({ st, at: Date.now() });
  if (seen.current.st !== st) seen.current = { st, at: Date.now() };
  const [mine, setMine] = useState<Pressed & { until: number; at: number }>({ until: 0, at: 0 });
  useEffect(() => {
    const id = window.setInterval(() => tick((n) => n + 1), 500);
    return () => window.clearInterval(id);
  }, []);
  if (!st) return null;
  const now = Date.now();
  const own = now < mine.until ? mine : null;
  const paused = own?.paused ?? st.paused;
  const speed = own?.speed ?? st.speed;
  const run = (time: number, since: number) => (paused ? time : time + ((now - since) / 1000) * speed);
  const time = own?.time !== undefined ? run(own.time, own.at) : run(st.time, seen.current.at);
  return {
    ...st,
    paused,
    speed,
    volume: own?.volume ?? st.volume,
    subtitleDelay: own?.subtitleDelay ?? st.subtitleDelay,
    audioDelay: own?.audioDelay ?? st.audioDelay,
    time: Math.max(0, st.length ? Math.min(time, st.length) : time),
    /** show this until the player confirms it (next poll or two) */
    expect: (x: Pressed) =>
      setMine((m) => ({ ...(Date.now() < m.until ? m : {}), ...((x.paused ?? x.speed) !== undefined && x.time === undefined ? { time } : {}), ...x, at: Date.now(), until: Date.now() + 2500 })),
  };
}

export function PhoneRemote() {
  const p = usePhone();
  const live = useLive();
  const send = (c: Remote) => p.run(() => phoneApi.remote(c));
  const [drag, setDrag] = useState<number | null>(null);
  if (!p.playing)
    return (
      <>
        <h1>{t("Remote")}</h1>
        <p className="p-muted">{t("Nothing is playing. Start something and it plays on the PC, full screen.")}</p>
        <ContinueList />
        <PhoneAdvanced live={null} />
      </>
    );
  const info = playingInfo(p.playing, p.items);
  const m = info.d?.meta;
  const art = m?.backdropUrl ?? m?.posterUrl;
  const time = drag ?? live?.time ?? 0;
  const off = !live;
  const skip = (s: number) => {
    live?.expect({ time: Math.max(0, live.time + s) });
    send({ action: "skip", value: s });
  };
  const SKIPS: [number, string][] = [[-30, "−30"], [-10, "−10"], [10, "+10"], [30, "+30"]];
  const skipBtn = ([s, label]: [number, string]) => (
    <button key={s} className="p-skip" disabled={off} aria-label={t("Skip {n} seconds", { n: s })} onClick={() => skip(s)}>{label}</button>
  );
  return (
    <div className="p-remote">
      <div className="p-art">{art && <img src={art} alt="" />}</div>
      <h1>{info.title}</h1>
      <p className="p-muted">{info.ep ? info.ep.key : (m?.year ?? "")}</p>

      <input
        className="p-seek"
        type="range"
        min={0}
        max={Math.max(1, Math.round(live?.length ?? 1))}
        value={Math.round(time)}
        disabled={off || !live?.length}
        aria-label={t("Position")}
        aria-valuetext={formatClock(time)}
        style={{ "--at": `${live?.length ? (time / live.length) * 100 : 0}%` } as React.CSSProperties}
        onChange={(e) => setDrag(Number(e.target.value))}
        onPointerUp={() => {
          if (drag === null) return;
          live?.expect({ time: drag });
          send({ action: "seek", value: drag });
          setDrag(null);
        }}
        onPointerCancel={() => setDrag(null)}
        onKeyUp={() => {
          if (drag === null) return;
          live?.expect({ time: drag });
          send({ action: "seek", value: drag });
          setDrag(null);
        }}
      />
      <div className="p-times">
        <span>{formatClock(time)}</span>
        <span>{live?.length ? `−${formatClock(live.length - time)}` : t("Starting…")}</span>
      </div>

      <div className="p-keys">
        {SKIPS.slice(0, 2).map(skipBtn)}
        <button
          className="p-main"
          disabled={off}
          aria-label={live?.paused ? t("Play") : t("Pause")}
          onClick={() => {
            const paused = !live!.paused;
            live!.expect({ paused });
            send({ action: "pause", value: paused });
          }}
        >
          <PIcon name={live?.paused ? "play" : "pause"} size={34} />
        </button>
        {SKIPS.slice(2).map(skipBtn)}
      </div>

      {info.ep && <Episodes info={info} />}

      <label className="p-volume">
        <PIcon name="volume" />
        <input
          type="range"
          min={0}
          max={125}
          step={5}
          value={live?.volume ?? 100}
          disabled={off}
          aria-label={t("Volume")}
          style={{ "--at": `${((live?.volume ?? 100) / 125) * 100}%` } as React.CSSProperties}
          onChange={(e) => {
            const v = Number(e.target.value);
            live!.expect({ volume: v });
            latest(() => phoneApi.remote({ action: "volume", value: v }));
          }}
        />
        <span>{Math.round(live?.volume ?? 100)}%</span>
      </label>

      <div className="p-tracks">
        <TrackPicker label={t("Subtitles")} tracks={live?.subtitles ?? []} canOff onPick={(v) => send({ action: "subtitle", value: v })} />
        <TrackPicker label={t("Audio")} tracks={live?.audio ?? []} onPick={(v) => v !== null && send({ action: "audio", value: v })} />
      </div>

      <div className="p-row">
        <button className="p-ghost" disabled={off} onClick={() => send({ action: "fullscreen" })}><PIcon name="full" size={18} />{t("Full screen")}</button>
        <button className="p-ghost" onClick={() => send({ action: "stop" })}><PIcon name="stop" size={18} />{t("Close player")}</button>
      </div>
      <PhoneAdvanced live={live} />
    </div>
  );
}

/** Dragging the volume sends many values: one at a time, always ending with the last. */
let sending = false;
let waiting: (() => Promise<unknown>) | null = null;
async function latest(f: () => Promise<unknown>) {
  waiting = f;
  if (sending) return;
  sending = true;
  while (waiting) {
    const g: () => Promise<unknown> = waiting;
    waiting = null;
    await g().catch(() => {});
  }
  sending = false;
}

function Episodes({ info }: { info: ReturnType<typeof playingInfo> }) {
  const p = usePhone();
  const { prev, next, ep } = info;
  const showId = info.d!.meta!.tmdbId!;
  // not in the library: is there one that has aired?
  const [aired, setAired] = useState<{ season: number; episode: number } | null>(null);
  useEffect(() => {
    setAired(null);
    if (next || !ep) return;
    let on = true;
    api
      .tmdbTv(showId)
      .then((s) => nextEpisode(s, ep.season, ep.episode))
      .then((n) => on && setAired(n))
      .catch(() => {});
    return () => {
      on = false;
    };
  }, [showId, ep?.key, !!next]);
  const key = aired && `tv:${showId}:${aired.season}:${aired.episode}`;
  const job = key ? p.job(key) : undefined;
  const busy = job?.state === "sent" || job?.state === "working";
  return (
    <div className="p-row p-eps">
      <button className="p-ghost" disabled={!prev?.playable} onClick={() => prev && p.play(prev.hash, prev.fileIndex)}>
        <PIcon name="prev" size={18} />{t("Previous ep.")}
      </button>
      {next ? (
        <button className="p-ghost strong" disabled={!next.playable} onClick={() => p.play(next.hash, next.fileIndex)}>
          {next.playable ? t("Next ep.") : next.etaSec != null ? t("Next: ready in ~{t}", { t: formatDuration(next.etaSec) }) : t("Next: downloading")}
          <PIcon name="next" size={18} />
        </button>
      ) : aired && key ? (
        <button className="p-ghost strong" disabled={busy} onClick={() => p.request({ key, kind: "episode", id: showId, ...aired })}>
          {busy ? t("Finding a release…") : t("Download next")}
        </button>
      ) : (
        <button className="p-ghost" disabled>{t("Next ep.")}<PIcon name="next" size={18} /></button>
      )}
    </div>
  );
}

function TrackPicker({ label, tracks, canOff, onPick }: { label: string; tracks: Track[]; canOff?: boolean; onPick: (id: number | null) => void }) {
  const known = tracks.some((x) => x.selected !== null);
  const current = tracks.find((x) => x.selected);
  // VLC doesn't tell which track is on: show the last choice made here
  const [picked, setPicked] = useState("");
  const value = known ? (current ? String(current.id) : canOff ? "off" : "") : picked;
  if (tracks.length < (canOff ? 1 : 2)) return null;
  return (
    <label>
      {label}
      <select
        value={value}
        onChange={(e) => {
          setPicked(e.target.value);
          onPick(e.target.value === "off" ? null : Number(e.target.value));
        }}
      >
        {!known && <option value="" disabled>{t("Choose…")}</option>}
        {canOff && <option value="off">{t("Off")}</option>}
        {tracks.map((x, i) => (
          <option key={x.id} value={x.id}>{x.label || t("Track {n}", { n: i + 1 })}</option>
        ))}
      </select>
    </label>
  );
}

/** What's on, above the tabs. */
export function MiniPlayer({ onOpen }: { onOpen: () => void }) {
  const p = usePhone();
  const live = useLive();
  if (!p.playing) return null;
  const info = playingInfo(p.playing, p.items);
  return (
    <div className="p-mini">
      <button className="p-mini-open" onClick={onOpen}>
        {info.d?.meta?.posterUrl && <img src={info.d.meta.posterUrl} alt="" />}
        <span>
          <b>{info.title}{info.ep && ` · ${info.ep.key}`}</b>
          <small>{live ? `${formatClock(live.time)} / ${formatClock(live.length)}` : t("Starting…")}</small>
        </span>
      </button>
      <button
        className="p-icon"
        disabled={!live}
        aria-label={live?.paused ? t("Play") : t("Pause")}
        onClick={() => {
          const paused = !live!.paused;
          live!.expect({ paused });
          p.run(() => phoneApi.remote({ action: "pause", value: paused }));
        }}
      >
        <PIcon name={live?.paused ? "play" : "pause"} />
      </button>
    </div>
  );
}
