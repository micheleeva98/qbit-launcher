import { t } from "./i18n";

/** A page that couldn't load: what went wrong, and a way to try again. */
export default function LoadError({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <div className="notice">
      <p className="error">{error}</p>
      <button className="secondary" onClick={onRetry}>↻ {t("Try again")}</button>
    </div>
  );
}
