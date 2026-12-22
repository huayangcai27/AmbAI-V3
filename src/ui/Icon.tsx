import { createContext, useContext, type ReactNode } from "react"
export const LocalIcons = createContext<Record<string, string> | undefined>(undefined)
export function documentIcon(file: string, readOnly?: boolean) {
  if (/\.(c|cc|cpp|cxx|h|hh|hpp|hxx|s|asm|inc)$/i.test(file)) return readOnly ? "sourceLocked" : "sourcePage"
  return readOnly ? "fileLocked" : "file"
}
const p = (d: string, c = "#203b71", f = "none", w = 1) => <path d={d} fill={f} stroke={c} strokeWidth={w} />
const rect = (x: number, y: number, w: number, h: number, c: string, f: string) => (
  <rect x={x} y={y} width={w} height={h} stroke={c} fill={f} />
)
const blue = "#184cb0",
  red = "#c41414",
  ink = "#475572",
  yellow = "#ffdb62",
  green = "#008440"
// 按 16×16 工具栏网格绘制。纸张、文件夹和只读标记也用于工程树与文档页签。
const page = (
  <g shapeRendering="crispEdges">
    {p("M2.5 1.5h8l3 3v10H2.5Z", "#8c9ebb", "#e5edfb")}
    {p("M3 15.5h11V5", "#354b6a")}
    {p("M4 13V2h6v3h3v5l-3 3Z", "none", "#f8fbff")}
    {p("M4 11V3h5v3h2v3l-2 2Z", "none", "white")}
    {p("M3 14h9l1-1V8l-2 4-3 1Z", "none", "#bacbe8")}
    {p("M10.5 1.5v3h3", "#697e99", "#dae6fc")}
  </g>
)
const keyGlyph = (
  <g shapeRendering="crispEdges">
    {p("M5.5 2.5h1v-1h3l1 1h5v2h-1v1h-1v-1h-2v1h-1l-1 1h-3v-1h-1Z", "#181700", "#ffeb00")}
    <rect x="7" y="3" width="1" height="2" fill="black" />
    {p("M6 3h1M8 2h1M11 3h3", "#fffaa0")}
  </g>
)
const floppy = (
  <g shapeRendering="crispEdges">
    {rect(1.5, 1.5, 13, 13, "#4848ac", "#6766c9")}
    {p("M2 14V2h11l-3 6Z", "none", "#9799ee")}
    {p("M2.5 14.5h12V3M4 13.5h10V6", "#2a2d70")}
    {p("M4 2h8v5l-1 1H4Z", "#5256c1", "#dde7fa")}
    {p("M5 3v4h2l3-4Z", "none", "#f7f8ff")}
    {p("M5 14v-3l1-1h6v4", "#252469", "#a5add7")}
    {p("M7.5 11v2", "#202957")}
    {p("M1.5 2v10M2 1.5h9", "#afafff")}
  </g>
)
const closedFolder = (
  <g shapeRendering="crispEdges">
    {p("M1.5 13V4.5h1v-2h5l1 2h5v8Z", "#a49064", "#ffdf80")}
    {p("M2 11V4h5l1 2h5v1H6Z", "none", "#fff4c5")}
    {p("M2 12.5h11v-5", "#9b6a16")}
  </g>
)
const folder = (
  <g shapeRendering="crispEdges">
    {closedFolder}
    {p("M2 13l3-6.5h10.5L12 13Z", "#97712c", "#ffc84b")}
    {p("M3 12L6 7h9l-1 2-7 1Z", "none", "#ffe597")}
    {p("M3 12.5h9l2-3", "#b27f1b")}
    {p("M4 13.5h8l2-3", "#453723")}
    {p("M5 7.5h9M2.5 5v3", "#fff0c2")}
  </g>
)
const component = (
  <g shapeRendering="crispEdges">
    {p("M8 1l7 7-7 7-7-7Z", "#225424", "#00f013")}
    {p("M1 8l7-7 7 7", "#76a277")}
    {p("M2 9l6 6 6-6", "#001b00")}
    {p("M8.5 3v3M7 4.5h3M8.5 10v3M7 11.5h3M3 8.5h3m4 0h3M4.5 7v3m7-3v3", "#002c12")}
  </g>
)
const glasses = (
  <g shapeRendering="crispEdges">
    {p("M1 9V5h1V3h1V1h2v3h2V1h2v2h1v2h1v4H9V7H7V6H5v1H3v2Z", "#454545", "#999")}
    {p("M2 8V6h1V4h1M8 2v3l2 1", "#141414")}
    {p("M3 7v1M9 7v1M5 4h1", "#e6e6e6")}
  </g>
)
const down = (x: number, y: number) => (
  <g transform={"translate(" + x + " " + y + ")"}>
    {p("M3 0v5H0l5 5 5-5H7V0", "#124fa9", "#6dafff")}
    {p("M1 12h9", "#0d2561")}
  </g>
)
const lens = (
  <>
    <circle cx="6" cy="6" r="4.5" fill="#dcf5ff" stroke="#425172" />
    {p("M9 9l6 6", ink, "none", 2)}
    {p("M3 6l2-2", "#fff", "none", 2)}
  </>
)
const chip = (
  <>
    {rect(3, 3, 10, 10, "#224846", "#4c9890")}
    {rect(5, 5, 6, 6, "#344a71", "#1774a1")}
    {p("M1 4h2M1 7h2M1 10h2M13 4h2M13 7h2M13 10h2M5 1v2M8 1v2M11 1v2M5 13v2M8 13v2M11 13v2", "#484e4d")}
  </>
)
const table = (
  <>
    {rect(1, 2, 14, 12, "#46566d", "#eef6ff")}
    {p("M1 5h14M1 8h14M1 11h14M6 5v9M10 5v9", "#6684af")}
    {p("M2 3h12", blue, "none", 2)}
  </>
)
const buildTray = (
  <g shapeRendering="crispEdges">
    {p("M1 5v9h14V5", "#3f5073", "#e9eff7")}
    {p("M2 13.5h13", "#364761")}
    <path d="M2 1.5H15M2 3.5H15M2 10.5H15M2 12.5H15" stroke="#425a83" strokeDasharray="1 1" />
  </g>
)
const littleArrow = (
  <g shapeRendering="crispEdges">
    {p("M1 2h2V0h1v2h2L3.5 5Z", "#375fff", "#518bff")}
    {p("M1 2h2V0", "#739cff")}
  </g>
)
const build = (
  <>
    {buildTray}
    <g transform="translate(4.5 4)">{littleArrow}</g>
  </>
)
const sheets = (
  <g shapeRendering="crispEdges">
    {p("M1 9l5 4 9-5M1 11l5 4 9-5", "#283e6d", "#e6efff")}
    {p("M1 6l8-4 6 4-9 5Z", "#476795", "#cfdef6")}
    {p("M2 6l4 3 8-4", "#fff")}
    <g transform="translate(4 1)">{littleArrow}</g>
  </g>
)
const flag = (
  <>
    {p("M4 1v14", "#26395d", "none", 1.4)}
    {p("M5 2l8-1v7L5 9Z", green, "#43b8ab")}
  </>
)
const ball = (
  <>
    <circle cx="8" cy="8" r="5" fill="#df3632" stroke="#992125" />
    {p("M5 7l2-2", "#ffb3a8", "none", 2)}
  </>
)
const cross = <>{p("M3 3l10 10M3 13L13 3", red, "none", 2.5)}</>
const txt = (v: string, c = blue, size = 9) => (
  <text x="8" y="11.8" fill={c} fontFamily="Arial" fontWeight="bold" textAnchor="middle" fontSize={size}>
    {v}
  </text>
)
const project = (
  <>
    {p("M1 4h14M8 4v8M3 6v5M13 5v6", ink)}
    {rect(5, 1, 6, 4, "#273b91", "#6a91ea")}
    {rect(1, 10, 5, 4, "#06532b", "#4dba60")}
    {rect(10, 10, 5, 4, "#923530", "#e17361")}
  </>
)
const braces = p(
  "M5.5 4q-2 0-2 2v2l-1 1 1 1v2q0 2 2 2M10 4q2 0 2 2v2l1 1-1 1v2q0 2-2 2",
  "currentColor",
  "none",
  1.4
)
const icons: Record<string, ReactNode> = {
  new: page,
  file: page,
  fileLocked: (
    <>
      {page}
      {keyGlyph}
    </>
  ),
  open: (
    <>
      {folder}
      {p("M9 2q4-3 6 2m0-3v3h-3", "#546a96")}
    </>
  ),
  folder,
  closedFolder,
  targetFolder: (
    <>
      {folder}
      <g shapeRendering="crispEdges">
        <rect x="0" y="9" width="6" height="5" fill="#fff" />
        <path
          d="M0 9.5h6M1 10.5h6M0 11.5h6M1 12.5h6M0 13.5h6M1 14.5h4"
          stroke="#161616"
          strokeDasharray="1 1"
        />
      </g>
    </>
  ),
  component,
  save: floppy,
  saveAll: (
    <>
      <g transform="translate(3 0) scale(.8)">{floppy}</g>
      <g transform="translate(0 4) scale(.75)">{floppy}</g>
    </>
  ),
  cut: (
    <>
      <circle cx="4" cy="12" r="2" stroke={blue} fill="none" />
      <circle cx="11" cy="12" r="2" stroke={blue} fill="none" />
      {p("M5 11L12 1M10 11L3 1", ink, "none", 1.6)}
    </>
  ),
  copy: (
    <>
      <g transform="translate(-2 0) scale(.83)">{page}</g>
      <g transform="translate(4 3) scale(.8)">{page}</g>
    </>
  ),
  paste: (
    <>
      {rect(1, 2, 10, 12, "#805e2a", yellow)}
      {rect(4, 1, 4, 3, ink, "#ced7df")}
      <g transform="translate(5 5) scale(.68)">{page}</g>
    </>
  ),
  undo: p("M2 4v6h6L6 8Q13 3 14 12Q15 1 4 6Z", blue, "#68a4ea"),
  back: p("M1 8l6-6v4h8v4H7v4Z", blue, "#65abf7"),
  bookmark: flag,
  nextMark: (
    <>
      {flag}
      {p("M8 12h7l-3-3m3 3-3 3", red)}
    </>
  ),
  clearMarks: (
    <>
      {flag}
      {cross}
    </>
  ),
  comment: txt("//", green, 14),
  uncomment: (
    <>
      {txt("//", green, 14)}
      {p("M1 8h14", red)}
    </>
  ),
  indent: (
    <>
      {p("M1 2h14M7 5h8M7 8h8M7 11h8M1 14h14", ink)}
      {p("M1 5l4 3-4 3Z", blue, blue)}
    </>
  ),
  find: (
    <>
      {page}
      {p("M4 5.5h5M4 7.5h6M4 9.5h4M4 11.5h3", "#5574ca")}
      <g transform="translate(6 7) scale(.88)">{glasses}</g>
    </>
  ),
  incremental: (
    <>
      <g transform="scale(.8)">{down(0, 6)}</g>
      <g transform="translate(5 1) scale(.92)">{glasses}</g>
    </>
  ),
  findFiles: (
    <>
      {folder}
      <g transform="translate(6 .5) scale(.88)">{glasses}</g>
    </>
  ),
  debug: (
    <>
      {lens}
      <text x="2.3" y="11.2" fontFamily="Arial" fontWeight="bold" fontSize="14" fill="#e10000">
        d
      </text>
    </>
  ),
  break: ball,
  enable: <circle cx="8" cy="8" r="5" stroke="#929395" fill="#fafafa" />,
  disableAll: (
    <>
      <circle cx="6" cy="9" r="5" fill="none" stroke="#f2281b" />
      <circle cx="10" cy="6" r="5" fill="none" stroke="#f2281b" />
    </>
  ),
  clearBreaks: (
    <>
      {ball}
      {p("M2 2l12 12M14 2L2 14", "#ae8900", "none", 2)}
    </>
  ),
  manage: project,
  project: (
    <g shapeRendering="crispEdges">
      {rect(1.5, 2.5, 13, 12, "#374e74", "#f6f6fc")}
      {p("M2 3.5h12M2 4.5h12", "#6699ef")}
      {p("M2 3.5h7", "#bad4ff")}
      {p("M4.5 6v6M5 8.5h6M5 10.5h6M5 12.5h6", "#6b7f00")}
      {p("M6 8.5h2M6 10.5h2M6 12.5h2", "#ffff00")}
    </g>
  ),
  registers: (
    <g shapeRendering="crispEdges">
      {[0, 1, 2].map((i) => (
        <g key={i} transform={"translate(0 " + i * 4 + ")"}>
          {rect(1.5, 2.5, 12, 2, "#465470", "#88a5ce")}
          {p("M2 3.5h9", "#c0d4e7")}
          {p("M3.5 3v1M5.5 3v1", "#1e293c")}
        </g>
      ))}
    </g>
  ),
  watch: (
    <>
      {table}
      {p("M0 14l3-3 3 1 3-3 2 1 4-4", "#263961", "none", 1.2)}
      {p("M1 15l3-3M10 12l4-4", "#6aa0dc")}
    </>
  ),
  memory: (
    <g shapeRendering="crispEdges">
      {rect(1.5, 1.5, 13, 13, "#465470", "#e9edf6")}
      {p("M2 2.5h12M2 3.5h12", "#6992dd")}
      <path d="M3 6.5h10M3 8.5h10M3 10.5h10M3 12.5h10" stroke="#606674" strokeDasharray="1 1" />
    </g>
  ),
  assembly: (
    <>
      {page}
      {p("M1 4h8M1 6h6M1 8h5M1 10h6M1 12h7", "#344b65")}
      <g transform="translate(4 4) scale(.78)">{lens}</g>
      {p("M8 7h2M7 10h3", "#394973")}
    </>
  ),
  symbols: (
    <>
      {table}
      {rect(6, 6, 9, 9, "#23499a", "#faff22")}
      <text x="6.5" y="15" fill="#2542d8" fontFamily="Arial" fontWeight="bold" fontSize="12">
        S
      </text>
    </>
  ),
  stack: (
    <g shapeRendering="crispEdges">
      {p("M2 7v6h10M0 11l2 3 3-3", blue)}
      {[0, 1, 2].map((i) => (
        <g key={i} transform={"translate(" + i * 3 + " " + i * 3 + ")"}>
          {rect(3.5, 1.5, 6.5, 7, ink, "#b7caec")}
          {p("M4 2h5L4 7Z", "none", "#fff")}
        </g>
      ))}
    </g>
  ),
  svd: (
    <g shapeRendering="crispEdges">
      {rect(1.5, 1.5, 13, 13, "#33582e", "#cff295")}
      <path d="M2 5.5h12M2 8.5h12M2 11.5h12M4.5 2v12M8.5 2v12M11.5 2v12" stroke="#508500" />
      {p("M7 5v7m0-3h4V5H7m2 4 3 3", "#132934", "none", 1.4)}
    </g>
  ),
  reset: (
    <>
      <circle cx="5" cy="4" r="2.5" stroke="currentColor" strokeWidth="1.4" fill="#bcbcbc" />
      {p("M15 3H11V1L8 4l3 3V5h4Z", red, "#ff1515")}
      <text x="8" y="15" fill="currentColor" fontFamily="Arial" fontSize="7" textAnchor="middle">
        RST
      </text>
    </>
  ),
  history: (
    <>
      <circle cx="8" cy="8" r="6" fill="#fff" stroke={ink} />
      {p("M8 3v5l4 2", blue, "none", 1.5)}
    </>
  ),
  output: (
    <g shapeRendering="crispEdges">
      {rect(1.5, 2.5, 13, 12, "#465470", "#f7f8fd")}
      {p("M2 3.5h12M2 4.5h12", "#648ed9")}
      {p("M3 7l3 3-3 3", "#1b2739", "none", 1.4)}
    </g>
  ),
  table,
  options: (
    <g shapeRendering="crispEdges">
      {p("M7 4l8 8-1 1-8-8Z", "#002761", "#61a2ff")}
      {p("M5 5v3l-3 3m3-3 3 3", "#0c47b9")}
      {rect(1, 12, 2, 2, "#1d52cc", "#9ebfea")}
      {rect(7, 12, 2, 2, "#1d52cc", "#9ebfea")}
      {rect(4, 6, 2, 2, "#1d52cc", "#9ebfea")}
      {p("M7 2h1M9 1v2M12 4h1M14 2v1M14 6h2", "#b83722")}
      {p("M6 3l2 2", "#f9db00")}
    </g>
  ),
  tools: p("M1 2l3 3 2-2-2-2q6-1 5 5l6 6-3 3-6-6Q0 10 1 2Z", ink, "#a6b4c8"),
  translate: sheets,
  build,
  rebuild: (
    <>
      {buildTray}
      <g transform="translate(1 4)">{littleArrow}</g>
      <g transform="translate(7 4)">{littleArrow}</g>
    </>
  ),
  batch: (
    <>
      {sheets}
      {p("M2 10l4 3 8-4", "#008f02")}
      {p("M2 12l4 3 8-4", "#a3ba00")}
    </>
  ),
  stopBuild: (
    <>
      {buildTray}
      <g transform="translate(7 7) scale(.62)">{cross}</g>
    </>
  ),
  flash: (
    <>
      <g transform="translate(0 7) scale(.67)">
        {down(0, 0)}
        {down(13, 0)}
      </g>
      {p("M6 7v3H4l3 3v-3h2v3l3-3h-2V7Z", "#e0c400", "#ffea00")}
      <text
        x="8"
        y="6"
        fill="currentColor"
        textAnchor="middle"
        fontSize="5.5"
        fontFamily="Arial"
        fontWeight="bold"
      >
        LOAD
      </text>
    </>
  ),
  multiProject: (
    <g shapeRendering="crispEdges">
      {[0, 1, 2].map((n) => (
        <g key={n} transform={"translate(" + n * 2 + " " + n * 4 + ")"}>
          {rect(1, 1, 9, 6, "#4a576e", "#f4f7fa")}
          {p("M1 2.5h9", "#577dbf", "none", 2)}
        </g>
      ))}
    </g>
  ),
  rte: component,
  packs: (
    <g shapeRendering="crispEdges">
      <g transform="translate(0 .5) scale(.7)">{component}</g>
      {p("M7 7l4-4 4 4", "#004851", "#05e2eb")}
      {p("M1 7h14l-6 5v3H6v-3Z", "#8c8c8c", "#cbfeff")}
      {p("M3 8h9", "#fff")}
    </g>
  ),
  pack: (
    <g shapeRendering="crispEdges">
      {p("M1 7v8h14V7Z", "#000", "#fff")}
      {p("M1 7l5-6 5 6-5 6Z", "#252600", "#e4fb00")}
      {p("M7 8l5-5 4 5-5 5Z", "#00373b", "#00e2ea")}
      <g transform="translate(1.5 4) scale(.75)">{component}</g>
    </g>
  ),
  chip,
  run: (
    <g shapeRendering="crispEdges">
      {rect(1.5, 1.5, 9, 13, "#394964", "#f8f9ff")}
      {p("M3 4.5h3M4 6.5h5M4 8.5h4M3 10.5h5M4 12.5h4", "#294260")}
      {p("M13.5 2v11m-2-3 2 3 2-3", "#3b78fc", "none", 1.3)}
    </g>
  ),
  pause: (
    <>
      <circle cx="8" cy="8" r="6.5" stroke="#932225" fill="#d5443a" />
      {p("M5 5l6 6m0-6-6 6", "white", "none", 1.7)}
    </>
  ),
  into: (
    <>
      {braces}
      {p("M0 1.5h7l1 1v6m-2-2 2 2 2-2", "#4c78ec", "none", 1.3)}
    </>
  ),
  over: (
    <>
      {braces}
      {p("M0 1.5h11l1 1v6m-2-2 2 2 2-2", "#4c78ec", "none", 1.3)}
    </>
  ),
  out: (
    <>
      {braces}
      {p("M8 8V2l1-1h4l1 1v6m-2-2 2 2 2-2", "#4c78ec", "none", 1.3)}
    </>
  ),
  cursor: (
    <>
      <g transform="translate(2 0)">{braces}</g>
      {p("M0 7h5L3 5m2 2L3 9", "#375ed3", "none", 1.3)}
    </>
  ),
  source: (
    <>
      {p("M3 6h4V3l5 5-5 5v-3H3Z", "#745d26", "#f7ca48")}
      {p("M4 7h4V5l2 2", "#fff1a9")}
    </>
  ),
  group: folder,
  book: (
    <>
      {p("M1 4l5-3 9 3v9l-5 2-9-3Z", "#5857a9", "#9998ea")}
      {p("M2 4l8 3 5-3M10 7v8", "#fff")}
    </>
  ),
  functions: txt("f( )", "#343434", 10),
  templates: txt("T", blue, 13),
  root: (
    <>
      {p("M6 3v9h5M6 6h5", "#7785a7")}
      {p("M0 4l4-4 3 3-4 4Z", "#a97701", yellow)}
      {p("M9 5l3-3 2 2-3 3Z", "#b443ac", "#ffa8e7")}
      {p("M9 12l3-3 2 2-3 3Z", "#2057a5", "#5ca3ff")}
    </>
  ),
  pin: p("M6 2h5v5l2 2H4l2-2ZM8 9v5", "currentColor", "currentColor"),
  cross,
  close: p("M4 4l8 8M4 12l8-8", "currentColor", "none", 2),
  ai: <>{p("M8 1l2 5 5 2-5 2-2 5-2-5-5-2 5-2Z", "#584c9a", "#8775cc")}</>
}
const vectorAlias: Record<string, string> = {
  sourcePage: "file",
  sourceLocked: "fileLocked",
  closedTarget: "targetFolder",
  books: "book"
}
export function Icon({ id, size = 16 }: { id: string; size?: number }) {
  const local = useContext(LocalIcons)
  const key = id === "books" ? "book" : id
  const image = local?.[key]
  if (image)
    return (
      <img
        draggable={false}
        className="k-icon"
        data-uv-icon={key}
        alt=""
        aria-hidden="true"
        width={size}
        src={image}
      />
    )
  id = vectorAlias[id] || id
  const mirror: Record<string, string> = {
    redo: "undo",
    forward: "back",
    prevMark: "nextMark",
    outdent: "indent"
  }
  return (
    <svg
      className="k-icon"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden="true"
      style={{ transform: mirror[id] ? "scaleX(-1)" : undefined }}
    >
      {icons[mirror[id] || id] || icons.table}
    </svg>
  )
}
