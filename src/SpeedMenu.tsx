import { Icon } from "./Icon";
import { useEffect, useRef, useState } from "react";
import { Settings } from "./api";
import { t } from "./i18n";

export const DOWN: number[] = [0, 1000, 2000, 5000, 10000, 20000, 50000];
const UP: number[] = [50, 100, 250, 500, 1000, 0];
export const label = (kbs: number) => (kbs === 0 ? t("Unlimited") : kbs >= 1000 ? `${Math.round(kbs / 100) / 10} MB/s` : `${kbs} KB/s`);

/** Footer popover: qBittorrent's download and upload speed limits. */
export default function SpeedMenu({ settings, onSave }: { settings: Settings; onSave: (s: Settings) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  const down = settings.maxDownloadKbs;
  const up = settings.maxUploadKbs;
  const opts = (list: number[], cur: number) => (list.includes(cur) ? list : [...list, cur]);
  return (
    <div className="speed" ref={ref}>
      <button className={`ghost xs ${down ? "on" : ""}`} title={t("Speed limits")} onClick={() => setOpen(!open)}>
        <Icon name="speed" size={16} />{down ? ` ${label(down)}` : null}
      </button>
      {open && (
        <div className="speed-pop">
          <label>
            {t("Max download speed")}
            <select value={down} onChange={(e) => onSave({ ...settings, maxDownloadKbs: Number(e.target.value) })}>
              {opts(DOWN, down).map((v) => (
                <option key={v} value={v}>{label(v)}</option>
              ))}
            </select>
          </label>
          <label>
            {t("Max upload speed")}
            <select value={up} onChange={(e) => onSave({ ...settings, maxUploadKbs: Number(e.target.value) })}>
              {opts(UP, up).map((v) => (
                <option key={v} value={v}>{label(v)}</option>
              ))}
            </select>
          </label>
          <p className="small muted">
            {t("These are qBittorrent's global limits. Upload can't be 0 (in qBittorrent 0 means unlimited), and peers send less to clients that upload almost nothing, so keep it at 100 KB/s or more.")}
          </p>
        </div>
      )}
    </div>
  );
}
