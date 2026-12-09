/** Small line icons (paths from Lucide, ISC licence) so ratings look the same everywhere. */
const PATHS = {
  up: ["M7 10v12", "M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"],
  down: ["M17 14V2", "M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"],
  x: ["M18 6 6 18", "m6 6 12 12"],
  check: ["M20 6 9 17l-5-5"],
} as const;
export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 15, filled = false }: { name: IconName; size?: number; filled?: boolean }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled && name !== "x" && name !== "check" ? "currentColor" : "none"}
      fillOpacity={0.22}
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

/** Square icon button: 👍 / 👎 / ✕, same size everywhere. `on` = the current rating. */
export function IconButton({
  name,
  title,
  on = false,
  onClick,
  size = "sm",
}: {
  name: IconName;
  title: string;
  on?: boolean;
  onClick: () => void;
  size?: "sm" | "md";
}) {
  return (
    <button type="button" className={`icon-btn ${size} ic-${name} ${on ? "on" : ""}`} title={title} aria-label={title} aria-pressed={on} onClick={onClick}>
      <Icon name={name} size={size === "md" ? 18 : 15} filled={on} />
    </button>
  );
}

/** Read-only rating badge on a poster. */
export function RatingBadge({ v }: { v: "liked" | "disliked" }) {
  return (
    <span className={`rating-badge ${v}`}>
      <Icon name={v === "liked" ? "up" : "down"} size={13} filled />
    </span>
  );
}
