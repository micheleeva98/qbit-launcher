import { useEffect, useState } from "react";
import { api, MovieHit } from "./api";

const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => iso(new Date(Date.now() - n * 86400_000));

const ROWS = [
  { title: "New on digital & Blu-ray", from: 90, minVotes: 20 },
  { title: "Popular on digital & Blu-ray", from: 3 * 365, minVotes: 300 },
];

export default function HomeView({
  hasTmdbKey,
  onOpen,
  onOpenSettings,
}: {
  hasTmdbKey: boolean;
  onOpen: (id: number) => void;
  onOpenSettings: () => void;
}) {
  const [rows, setRows] = useState<(MovieHit[] | null)[]>(ROWS.map(() => null));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!hasTmdbKey) return;
    const today = iso(new Date());
    ROWS.forEach((r, i) =>
      api
        .tmdbDiscover(daysAgo(r.from), today, r.minVotes)
        .then((hits) => setRows((x) => x.map((v, j) => (j === i ? hits : v))))
        .catch((e) => setError(String(e))),
    );
  }, [hasTmdbKey]);

  if (!hasTmdbKey)
    return (
      <div className="home">
        <h1>What do you want to watch?</h1>
        <p>
          First, add your free TMDB key in <button className="link" onClick={onOpenSettings}>Settings</button>.
        </p>
      </div>
    );

  return (
    <div className="discover">
      <p className="muted small">
        Movies already released for streaming, digital purchase or Blu-ray in your region (TMDB release dates), so a
        good-quality release is likely to exist. Or type any title above.
      </p>
      {error && <div className="error">{error}</div>}
      {ROWS.map((r, i) => (
        <section key={r.title}>
          <h2>{r.title}</h2>
          <div className="row">
            {rows[i] === null ? (
              <div className="muted small">Loading…</div>
            ) : (
              rows[i]!.map((m) => (
                <button key={m.id} className="poster-btn" onClick={() => onOpen(m.id)} title={m.overview}>
                  {m.posterUrl ? <img src={m.posterUrl} alt="" loading="lazy" /> : <div className="noposter">?</div>}
                  <span className="pt">{m.title}</span>
                  <span className="muted small">{m.year ?? ""}</span>
                </button>
              ))
            )}
          </div>
        </section>
      ))}
    </div>
  );
}
