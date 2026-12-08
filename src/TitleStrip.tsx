import { TmdbItem } from "./api";

export interface Group {
  /** all titleKeys merged into this group (same TMDB id) */
  keys: string[];
  title: string;
  year?: number;
  isTv: boolean;
  count: number;
  seeds: number;
  tmdb?: TmdbItem | null;
  loading: boolean;
}

export default function TitleStrip({
  groups,
  selected,
  onSelect,
}: {
  groups: Group[];
  selected: string | null;
  onSelect: (g: Group | null) => void;
}) {
  if (!groups.length) return null;
  return (
    <div className="strip">
      <button className={`chip-card all ${selected === null ? "active" : ""}`} onClick={() => onSelect(null)}>
        All titles
      </button>
      {groups.map((g) => {
        const id = g.keys[0];
        const t = g.tmdb;
        return (
          <button
            key={id}
            className={`chip-card ${selected === id ? "active" : ""}`}
            onClick={() => onSelect(selected === id ? null : g)}
            title={t?.title ?? g.title}
          >
            {t?.posterUrl ? (
              <img src={t.posterUrl} alt="" loading="lazy" />
            ) : (
              <div className="noposter">{g.loading ? "…" : g.isTv ? "TV" : "?"}</div>
            )}
            <div className="cap">
              <div className="t">{t?.title ?? g.title}</div>
              <div className="muted small">
                {t?.year ?? g.year ?? ""} · {g.count}
              </div>
            </div>
          </button>
        );
      })}
    </div>
  );
}
