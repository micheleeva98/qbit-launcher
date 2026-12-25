// The phone page's connection to the launcher (src-tauri/src/phone.rs). It
// stands in for Tauri's bridge, so the page uses the same api.ts as the main
// window; the server only answers the commands a phone needs.
import { invoke } from "@tauri-apps/api/core";
import type { DownloadsSnapshot } from "./api";
import { translateError } from "./errors";
import type { PhoneRequest } from "./usePhoneRequests";

export interface Track {
  id: number;
  label: string;
  /** null: the player doesn't say which one is on (VLC) */
  selected: boolean | null;
}

export interface NowPlaying {
  hash: string;
  /** file name inside the torrent */
  name: string;
  status: {
    time: number;
    length: number;
    paused: boolean;
    volume: number;
    /** 1 = normal */
    speed: number;
    /** seconds; positive = later than the picture */
    subtitleDelay: number;
    audioDelay: number;
    audio: Track[];
    subtitles: Track[];
  } | null;
  /** id of the screen the player's window is on, if known */
  screen: string | null;
}

export interface Screen {
  id: string;
  /** can be empty */
  name: string;
  /** a laptop's own */
  builtIn: boolean;
  width: number;
  height: number;
  /** Windows' main screen */
  primary: boolean;
}

export interface PhoneJob {
  id: number;
  key: string;
  state: "sent" | "working" | "done" | "failed";
  text: string;
}

export interface PhoneState {
  downloads: DownloadsSnapshot | null;
  error: string | null;
  playing: NowPlaying | null;
  jobs: PhoneJob[];
  language: string;
  /** the PC's screens that are on, left to right */
  screens: Screen[];
  /** the chosen one's id; "" = wherever Windows opens the player */
  playerScreen: string;
  /** seconds until the sleep timer closes the player */
  sleepIn: number | null;
}

export type Remote =
  | { action: "pause"; value: boolean }
  | { action: "skip" | "seek" | "volume" | "audio" | "speed" | "subtitleDelay" | "audioDelay"; value: number }
  | { action: "subtitle"; value: number | null }
  | { action: "fullscreen" | "stop" };

/** The PC didn't answer at all (off, launcher closed, other Wi-Fi). */
export class Unreachable extends Error {}
/** The key in the address is missing or no longer valid. */
export class WrongKey extends Error {}

const KEY = "phoneKey";

/** The key from the address. It stays there, so a home-screen shortcut keeps it. */
function readKey(): string {
  const k = window.location.hash.slice(1);
  if (k) localStorage.setItem(KEY, k);
  return k || localStorage.getItem(KEY) || "";
}

export function connectPhone() {
  let key = readKey();
  // a new code scanned while the page is open only changes the part after #
  window.addEventListener("hashchange", () => (key = readKey()));
  const send = async (cmd: string, args: unknown) => {
    let r: Response;
    try {
      r = await fetch(`/api/${cmd}`, {
        method: "POST",
        headers: { "x-key": key, "content-type": "application/json" },
        body: JSON.stringify(args ?? {}),
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new Unreachable();
    }
    if (r.status === 401) throw new WrongKey();
    if (!r.ok) throw (await r.text()) || `HTTP ${r.status}`;
    return r.json();
  };
  (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = { invoke: send };
}

const call = <T,>(cmd: string, args?: Record<string, unknown>) =>
  invoke<T>(cmd, args).catch((e) => {
    throw typeof e === "string" ? translateError(e) : e;
  });

export const phoneApi = {
  state: () => call<PhoneState>("phone_state"),
  request: (r: PhoneRequest) => call<number>("phone_request", { ...r }),
  remote: (c: Remote) => call<void>("player_command", { ...c }),
  /** also moves what's playing */
  screen: (id: string) => call<void>("player_screen", { screen: id }),
  /** 0 = off */
  sleepTimer: (minutes: number) => call<void>("sleep_timer", { minutes }),
};
