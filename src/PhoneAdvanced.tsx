import { useState } from "react";
import { t } from "./i18n";
import { phoneApi } from "./phoneApi";
import { usePhone } from "./PhoneApp";
import { PIcon } from "./PhoneIcons";
import type { Live } from "./PhoneRemote";

const OPEN = "phoneAdvanced";
const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];
const SLEEP = [15, 30, 45, 60, 90, 120];

/** Remote → Advanced. `live` null: nothing is playing, only the screen can be chosen. */
export default function PhoneAdvanced({ live }: { live: Live | null }) {
  const p = usePhone();
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN) === "1");
  return (
    <details
      className="p-adv"
      open={open}
      onToggle={(e) => {
        const now = e.currentTarget.open;
        setOpen(now);
        localStorage.setItem(OPEN, now ? "1" : "0");
      }}
    >
      <summary>{t("Advanced")}<PIcon name="down" size={20} /></summary>
      <Screens />
      {live && <Speed live={live} />}
      {live && live.subtitles.length > 0 && (
        <Timing label={t("Subtitle timing")} hint={t("+ shows them later")} step={0.25} value={live.subtitleDelay} onChange={(v) => {
          live.expect({ subtitleDelay: v });
          p.run(() => phoneApi.remote({ action: "subtitleDelay", value: v }));
        }} />
      )}
      {live && (
        <Timing label={t("Audio timing")} hint={t("+ plays it later")} step={0.05} value={live.audioDelay} onChange={(v) => {
          live.expect({ audioDelay: v });
          p.run(() => phoneApi.remote({ action: "audioDelay", value: v }));
        }} />
      )}
      {p.playing && <SleepTimer />}
    </details>
  );
}

function Screens() {
  const { pc, playing, run } = usePhone();
  /** tapped, and the PC hasn't answered yet */
  const [moving, setMoving] = useState<string | null>(null);
  const chosen = moving ?? pc.playerScreen;
  const pick = async (id: string) => {
    setMoving(id);
    await run(() => phoneApi.screen(id));
    setMoving(null);
  };
  const option = (id: string, name: string, info: string) => (
    <button key={id} className={chosen === id ? "on" : ""} aria-pressed={chosen === id} disabled={moving !== null} onClick={() => pick(id)}>
      <span>
        <b>{name}</b>
        {info && <small>{info}</small>}
      </span>
      {moving === id && id && playing ? <em>{t("Moving…")}</em> : id && playing?.screen === id && <em>{t("Playing here")}</em>}
    </button>
  );
  return (
    <>
      <h2>{t("Play on this screen")}</h2>
      {pc.screens.length < 2 && !pc.playerScreen ? (
        <p className="p-muted small">{t("Only one screen is on. Connect the TV and extend the desktop to it (Windows key + P → Extend).")}</p>
      ) : (
        <>
          <div className="p-screens">
            {pc.screens.map((s, i) =>
              option(
                s.id,
                s.name || (s.builtIn ? t("Laptop screen") : t("Screen {n}", { n: i + 1 })),
                `${s.width} × ${s.height}${s.primary ? ` · ${t("main screen")}` : ""}`,
              ),
            )}
            {option("", t("Wherever Windows opens it"), "")}
          </div>
          <p className="p-muted small">
            {pc.playerScreen && !pc.screens.some((s) => s.id === pc.playerScreen)
              ? t("The chosen screen is off, so the player opens wherever Windows puts it.")
              : t("Used every time you play from this page. The sound stays on the PC's current speakers.")}
          </p>
        </>
      )}
    </>
  );
}

function Speed({ live }: { live: Live }) {
  const { run } = usePhone();
  // set on the PC to something else: listed too
  const all = SPEEDS.includes(live.speed) ? SPEEDS : [...SPEEDS, live.speed].sort((a, b) => a - b);
  return (
    <label className="p-set">
      <span>{t("Playback speed")}</span>
      <select
        value={live.speed}
        onChange={(e) => {
          const v = Number(e.target.value);
          live.expect({ speed: v });
          run(() => phoneApi.remote({ action: "speed", value: v }));
        }}
      >
        {all.map((s) => (
          <option key={s} value={s}>{s === 1 ? t("Normal") : `${Number(s.toFixed(2))}×`}</option>
        ))}
      </select>
    </label>
  );
}

function Timing({ label, hint, step, value, onChange }: { label: string; hint: string; step: number; value: number; onChange: (v: number) => void }) {
  const add = (d: number) => onChange(Math.round((value + d) * 100) / 100);
  return (
    <div className="p-set" role="group" aria-label={label}>
      <span>
        {label}
        <small>{hint}</small>
      </span>
      <span className="p-step">
        <button aria-label={t("Earlier")} onClick={() => add(-step)}>−</button>
        <output>{value > 0 ? "+" : value < 0 ? "−" : ""}{Math.abs(value)} s</output>
        <button aria-label={t("Later")} onClick={() => add(step)}>+</button>
      </span>
    </div>
  );
}

function SleepTimer() {
  const { pc, run } = usePhone();
  const left = pc.sleepIn === null ? null : Math.max(1, Math.ceil(pc.sleepIn / 60));
  return (
    <label className="p-set">
      <span>
        {t("Sleep timer")}
        <small>{t("Closes the player")}</small>
      </span>
      <select value={left === null ? "0" : "on"} onChange={(e) => run(() => phoneApi.sleepTimer(Number(e.target.value)))}>
        <option value="0">{t("Off")}</option>
        {left !== null && <option value="on" disabled>{t("{n} min left", { n: left })}</option>}
        {SLEEP.map((m) => (
          <option key={m} value={m}>{t("{n} min", { n: m })}</option>
        ))}
      </select>
    </label>
  );
}
