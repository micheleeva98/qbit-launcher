import { t } from "./i18n";
import { useEffect, useState } from "react";
import { api, Person } from "./api";
import { Poster, SuggestionActions } from "./Posters";

export default function PersonView({ id }: { id: number }) {
  const [p, setP] = useState<Person | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "acting" | "crew">("all");
  useEffect(() => {
    setP(null);
    setError(null);
    let alive = true;
    api
      .tmdbPerson(id)
      .then((x) => alive && setP(x))
      .catch((e) => alive && setError(String(e)));
    return () => {
      alive = false;
    };
  }, [id]);

  if (error) return <div className="notice error">{error}</div>;
  if (!p) return <div className="notice muted">{t("Loading…")}</div>;
  const isCrew = (role: string) => /\b(Director|Writer|Screenplay|Producer|Novel|Composer|Photography|Editor|Story)\b/.test(role);
  const movies = p.movies.filter((m) => filter === "all" || (filter === "crew" ? isCrew(m.role) : !isCrew(m.role) || m.role.includes(",")));
  const life = [p.birthday, p.deathday].filter(Boolean).join(" – ");

  return (
    <div className="person">
      <div className="person-head">
        {p.profileUrl ? <img className="person-photo" src={p.profileUrl} alt="" /> : <div className="person-photo noposter">👤</div>}
        <div>
          <h1>{p.name}</h1>
          <div className="muted small">
            {p.knownFor}
            {life && ` · ${life}`}
          </div>
          {p.biography && <p className="bio">{p.biography}</p>}
        </div>
      </div>
      <div className="person-filter">
        <h2>{t("Movies")} ({movies.length})</h2>
        {(["all", "acting", "crew"] as const).map((f) => (
          <button key={f} className={`chip ${filter === f ? "on" : ""}`} onClick={() => setFilter(f)}>
            {f === "all" ? t("All") : f === "acting" ? t("Acting") : t("Directing / writing")}
          </button>
        ))}
      </div>
      <div className="poster-grid">
        {movies.map((m) => (
          <Poster key={m.id} m={m} sub={m.role}>
            {m.media !== "tv" && <SuggestionActions m={m} keepSeen />}
          </Poster>
        ))}
      </div>
    </div>
  );
}
