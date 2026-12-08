import { t } from "./i18n";
import { useEffect, useRef } from "react";
import { open } from "./api";

// Plays a YouTube trailer inside the app. YouTube refuses embeds that arrive
// without a Referer (errors 152/153), so the iframe sends the app's origin.
// If the player still reports an error, we fall back to the browser.
export default function TrailerModal({ videoKey, onClose }: { videoKey: string; onClose: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const watchUrl = `https://www.youtube.com/watch?v=${videoKey}`;
  const origin = window.location.origin;
  const src =
    `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoKey)}` +
    `?autoplay=1&rel=0&enablejsapi=1&origin=${encodeURIComponent(origin)}`;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const onMsg = (e: MessageEvent) => {
      if (!/youtube(-nocookie)?\.com$/.test(new URL(e.origin).hostname)) return;
      try {
        const d = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
        if (d?.event === "onError") {
          open(watchUrl);
          onClose();
        }
      } catch {
        // not a player message
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("message", onMsg);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("message", onMsg);
    };
  }, [videoKey]);

  // Ask the player to send us events (needed to see onError).
  const listen = () =>
    frame.current?.contentWindow?.postMessage(JSON.stringify({ event: "listening", id: 1, channel: "widget" }), "*");

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <iframe
          ref={frame}
          src={src}
          title="Trailer"
          onLoad={listen}
          referrerPolicy="strict-origin-when-cross-origin"
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
        />
        <div className="modal-bar small">
          <button className="link" onClick={() => { open(watchUrl); onClose(); }}>{t("Not playing? Open on YouTube")}</button>
          <button className="ghost sm" onClick={onClose}>{t("Close")} ✕</button>
        </div>
      </div>
    </div>
  );
}
