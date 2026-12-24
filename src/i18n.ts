// UI translations. Keys are the English text; a missing translation shows English.
// `{name}` placeholders are filled from `vars`.
import { IT } from "./i18n.it";

export type UiLang = "en" | "it";
const DICTS: Record<UiLang, Record<string, string>> = { en: {}, it: IT };

let lang: UiLang = systemLang();

export function systemLang(): UiLang {
  const l = (typeof navigator !== "undefined" && navigator.language) || "en";
  return l.toLowerCase().startsWith("it") ? "it" : "en";
}

/** "" = follow the system language. */
export function setUiLang(l: string) {
  lang = l === "it" || l === "en" ? l : systemLang();
  if (typeof document !== "undefined") document.documentElement.lang = lang;
}

export function uiLang(): UiLang {
  return lang;
}

/** TMDB date ("2022-06-23") in the UI language: "23 Jun 2022". */
export function day(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric" });
}

/** BCP 47 locale for dates/numbers in the UI language. */
export function locale() {
  return lang === "it" ? "it-IT" : "en-GB";
}

export function t(key: string, vars?: Record<string, string | number>): string {
  let s = DICTS[lang][key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  return s;
}

/** Plural helper: t1(n, "{n} result", "{n} results"). */
export function tn(n: number, one: string, many: string, vars?: Record<string, string | number>) {
  return t(n === 1 ? one : many, { n, ...vars });
}
