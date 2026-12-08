import { open, TmdbItem } from "./api";
import { Group } from "./TitleStrip";

export default function DetailPanel({ group, onClose }: { group: Group; onClose: () => void }) {
  const t = group.tmdb;
  return (
    <aside className="detail">
      <button className="link close" onClick={onClose}>✕</button>
      {!t ? (
        <div className="muted">
          <h2>{group.title}</h2>
          {group.loading ? "Looking up on TMDB…" : "No TMDB match (or no TMDB key in Settings)."}
        </div>
      ) : (
        <Info t={t} />
      )}
    </aside>
  );
}

function Info({ t }: { t: TmdbItem }) {
  return (
    <>
      {t.backdropUrl && <img className="backdrop" src={t.backdropUrl} alt="" />}
      <div className="detail-head">
        {t.posterUrl && <img className="poster" src={t.posterUrl} alt="" />}
        <div>
          <h2>
            {t.title} {t.year && <span className="muted">({t.year})</span>}
          </h2>
          {t.originalTitle && t.originalTitle !== t.title && <div className="muted small">{t.originalTitle}</div>}
          <div className="small meta">
            {t.voteCount > 0 && <span>★ {t.voteAverage.toFixed(1)} ({t.voteCount})</span>}
            {t.runtime && <span>{t.runtime} min{t.mediaType === "tv" ? "/ep" : ""}</span>}
            <span>{t.mediaType === "tv" ? "TV series" : "Movie"}</span>
          </div>
          <div className="small muted">{t.genres.join(", ")}</div>
        </div>
      </div>
      {t.trailerKey && (
        <button className="trailer" onClick={() => open(`https://www.youtube.com/watch?v=${t.trailerKey}`)}>
          <img src={`https://i.ytimg.com/vi/${t.trailerKey}/hqdefault.jpg`} alt="" onError={(e) => (e.currentTarget.style.visibility = "hidden")} />
          <span>▶ Trailer</span>
        </button>
      )}
      <p className="overview">{t.overview || <span className="muted">No plot available.</span>}</p>
      <div className="links">
        <button className="link" onClick={() => open(t.tmdbUrl)}>TMDB</button>
        {t.imdbId && <button className="link" onClick={() => open(`https://www.imdb.com/title/${t.imdbId}/`)}>IMDb</button>}
      </div>
    </>
  );
}
