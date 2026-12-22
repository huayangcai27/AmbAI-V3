const paths = {
  pin: "m14 3 7 7m-6-6-7 5-4 1 10 10 1-4 5-7M9 15l-6 6",
  archive: "M3 4h18v4H3zM5 8v12h14V8m-9 4h4",
  trash: "M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15m-8 5v6m4-6v6",
  pencil: "m15 5 4 4M4 16l-1 5 5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0Z",
  globe: "M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0ZM2 12h20M12 2c-6 5-6 15 0 20 6-5 6-15 0-20Z",
  overview: "M3 3H10V10H3ZM14 3H21V10H14ZM3 14H10V21H3ZM14 14H21V21H14Z",
  branch: "M6 4V15M18 9Q18 14 12 14Q6 14 6 16M9 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0M21 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  refresh: "M20 4v6h-6M4 20v-6h6M20 10A8.3 8.3 0 0 0 5 7M4 14a8.3 8.3 0 0 0 15 3",
  layers: "m2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5",
  memory: "M2 6h20v11H2zM6 17v2m4-2v2m4-2v2m4-2v2M6 10v3m4-3v3m4-3v3m4-3v3",
  sliders: "M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm6 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
  library: "M3 4h4v16H3zM10 4v16m4-15 4-1 4 15-4 1Z",
  chip: "M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3",
  goBack: "M20 12H4m7-7-7 7 7 7",
  rightPanel: "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM15 4v16",
  arrow: "M5 19 19 5M6 5h13v13",
  split: "M4 8h11v12H4zM9 5V3h11v12h-2",
  summary: "M4 6h1m-1 6h1m-1 6h1M9 6h11M9 12h11M9 18h11",
  sideChat: "M4.4 16.7C-1 7 8 1 15.3 4 24 7 23 19 13 20a11 11 0 0 1-5-.7L3 21ZM8 12h.1m3.9 0h.1m3.9 0h.1",
  changes: "M5 6q0-3 3-3h8q3 0 3 3v12q0 3-3 3H8q-3 0-3-3ZM12 6v6M9 9h6m-6 7h6",
  verification: "M20 12v6q0 2-2 2H6q-2 0-2-2V6q0-2 2-2h9M8 11l4 4L21 5",
  more: "M5 12h.1m6.9 0h.1m6.9 0h.1",
  add: "M12 4v16M4 12h16",
  down: "m6 9 6 6 6-6",
  close: "m6 6 12 12M6 18 18 6",
  check: "m4 12 5 5L20 6",
  send: "M12 20V4m-7 7 7-7 7 7",
  stop: "M6 5h12q1 0 1 1v12q0 1-1 1H6q-1 0-1-1V6q0-1 1-1Z",
  shield: "M12 2 4 5v6q0 7 8 11 8-4 8-11V5ZM12 8v5m0 3v.2",
  review: "M12 2 4 5v6q0 7 8 11 8-4 8-11V5Zm-4 9 3 3 5-5",
  at: "M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0Zm0-4v6a2.5 2.5 0 0 0 5 0v-2a9 9 0 1 0-4 7.5",
  slash: "M15 4 9 20",
  computer: "M4 4h16q2 0 2 2v9q0 2-2 2H4q-2 0-2-2V6q0-2 2-2Zm5 13-1 3m7-3 1 3M6 20h12",
  capture: "M6 2v14a2 2 0 0 0 2 2h14M18 22V8a2 2 0 0 0-2-2H2",
  copy: "M8 8h13v13H8ZM4 16H3V3h13v1",
  folder: "M2 7V5q0-1 1-1h6l3 3h8q2 0 2 2v2M2 7v11q0 2 2 2h16l2-9H6l-2 8",
  file: "M5 3h9l5 5v13H5ZM14 3v5h5M9 13h6m-6 4h4",
  code: "m7 7-5 5 5 5M17 7l5 5-5 5M14 4l-4 16",
  trace: "M2 13h4l3-9 5 16 3-10 2 3h3",
  replay: "M5 7a9 9 0 1 1-1 9M5 3v5h5m0 1 5 3-5 3Z",
  skill: "m10 3 2.5 7.5L20 13l-7.5 2.5L10 23l-2.5-7.5L0 13l7.5-2.5ZM19 1v6m-3-3h6",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v6l4 2"
}
export type GlyphName = keyof typeof paths

export function Glyph({ icon, size = 16 }: { icon: GlyphName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={icon === "stop" ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={icon === "more" ? 3 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[icon]} />
    </svg>
  )
}
