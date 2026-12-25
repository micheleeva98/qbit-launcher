/** Icons of the phone page (most paths from Lucide, ISC licence). */
const PATHS = {
  remote: ["M9 2h6a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z", "M12 6v4", "M10 8h4", "M10.5 15h.01", "M13.5 15h.01", "M10.5 18h.01", "M13.5 18h.01"],
  library: ["M4 4h16v16H4Z", "M8 4v16", "M16 4v16", "M4 12h16", "M4 8h4", "M4 16h4", "M16 8h4", "M16 16h4"],
  search: ["M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z", "m21 21-4.3-4.3"],
  phone: ["M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z", "M12 18h.01"],
  back: ["m15 18-6-6 6-6"],
  play: ["M7 4v16l13-8Z"],
  pause: ["M7 4h3v16H7Z", "M14 4h3v16h-3Z"],
  prev: ["M19 20 9 12l10-8Z", "M5 19V5"],
  next: ["m5 4 10 8-10 8Z", "M19 5v14"],
  volume: ["M11 5 6 9H2v6h4l5 4Z", "M15.5 8.5a5 5 0 0 1 0 7", "M19 5a10 10 0 0 1 0 14"],
  full: ["M8 3H5a2 2 0 0 0-2 2v3", "M21 8V5a2 2 0 0 0-2-2h-3", "M3 16v3a2 2 0 0 0 2 2h3", "M16 21h3a2 2 0 0 0 2-2v-3"],
  down: ["m6 9 6 6 6-6"],
  stop: ["M6 6h12v12H6Z"],
  trash: ["M3 6h18", "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6", "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"],
} as const;
export type PIconName = keyof typeof PATHS;
const SOLID: PIconName[] = ["play", "pause", "prev", "next", "stop"];

export function PIcon({ name, size = 24 }: { name: PIconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={SOLID.includes(name) ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={1.8}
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
