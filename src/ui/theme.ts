import {useSkin} from "./skin"
import { create } from "zustand"
import { z } from "zod"
import { put, readLocal } from "./store"
const color = z.string().regex(/^#[0-9A-Fa-f]{6}$/)
const font = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[\p{L}\d _,-]+$/u)
export const scheme = z.object({
  name: z.string().max(60),
  bg: color,
  fg: color,
  accent: color,
  chrome: color,
  bar: color,
  gutter: color,
  line: color,
  keyword: color,
  comment: color,
  number: color,
  string: color,
  ui: font,
  code: font,
  content: font,
  uiSize: z.number().int().min(10).max(22),
  contentSize: z.number().int().min(10).max(26),
  codeSize: z.number().int().min(10).max(36),
  contrast: z.number().min(0).max(100),
  dense: z.boolean(),
  dark: z.boolean()
})
export type Theme = z.infer<typeof scheme>
export const classic: Theme = {
  name: "µVision 5",
  bg: "#ffffff",
  fg: "#000000",
  accent: "#2676bf",
  chrome: "#f0f0f0",
  bar: "#c0d0e0",
  gutter: "#e8e8e8",
  line: "#defee6",
  keyword: "#0000ff",
  comment: "#008000",
  number: "#009eba",
  string: "#bc00bc",
  ui: "Segoe UI, Microsoft YaHei UI",
  content: "Segoe UI, Microsoft YaHei UI",
  code: "Courier New, SimSun",
  uiSize: 12,
  contentSize: 12,
  codeSize: 14,
  contrast: 50,
  dense: true,
  dark: false
}
const dark: Theme = {
  ...classic,
  name: "深色石墨",
  dark: true,
  bg: "#1e1e1e",
  fg: "#d4d4d4",
  accent: "#4aa4e8",
  chrome: "#2d2d30",
  bar: "#3f4855",
  gutter: "#252526",
  line: "#283a32",
  keyword: "#72b7fa",
  comment: "#72b866",
  number: "#b5cea8",
  string: "#e6a68f",
  code: "Consolas, Microsoft YaHei UI"
}
export const themes: Theme[] = [
  classic,
  { ...classic, name: "浅色蓝灰", chrome: "#edf2f8", bar: "#c5d8f2", code: "Consolas, Microsoft YaHei UI" },
  {
    ...classic,
    name: "暖纸",
    bg: "#f7f5ee",
    fg: "#141413",
    accent: "#cc7d5e",
    chrome: "#ede8db",
    bar: "#ded4be",
    gutter: "#eeeadd",
    line: "#e7ebce"
  },
  {
    ...classic,
    name: "护眼绿",
    bg: "#e7f4e9",
    chrome: "#d9eadd",
    gutter: "#d3e4d5",
    bar: "#b4cdbc",
    line: "#ccf1d7"
  },
  dark,
  {
    ...dark,
    name: "午夜蓝",
    bg: "#111e30",
    chrome: "#19293c",
    gutter: "#122438",
    bar: "#29415d",
    line: "#203650"
  },
  {
    ...dark,
    name: "高对比",
    bg: "#000000",
    fg: "#ffffff",
    accent: "#ffdc51",
    chrome: "#181818",
    gutter: "#181818",
    bar: "#343434",
    keyword: "#83e8ff",
    comment: "#83ff9c",
    line: "#303030",
    contrast: 100
  }
]
export const config = z.object({
  mode: z.enum(["light", "dark", "system"]),
  light: scheme,
  dark: scheme,
  iconStyle: z.enum(["auto", "original", "vector"]).optional()
})
export type Config = z.infer<typeof config>
export const defaults: Config = { mode: "light", light: classic, dark }
const loaded = config.safeParse(readLocal("appearance", defaults))
const mq = matchMedia("(prefers-color-scheme:dark)")
export const modeOf = (c: Config) => (c.mode === "system" ? (mq.matches ? "dark" : "light") : c.mode)
const initial = loaded.success ? loaded.data : defaults
export const useTheme = create<{ settings: Config; t: Theme }>(() => ({
  settings: initial,
  t: initial[modeOf(initial)]
}))
export function apply(settings: Config, persist = false) {
  const base = settings[modeOf(settings)]
  const skin=useSkin.getState().skin
  const palette={
    cat:["#fffcf6","#262d28","#346953","#efe9dd","#e1ebe0","#faf7ef"],
    dog:["#fffcf8","#352820","#97492b","#f5e7dc","#f6e1d0","#fff8f1"],
    white:["#ffffff","#1c2523","#206e58","#f4f5f5","#e6f2ee","#ffffff"],
    black:["#2a2d30","#ecedee","#9fd8c3","#1a1b1d","#2b443c","#222426"]
  }[skin]
  const [bg,fg,accent,chrome,bar,gutter]=palette
  const t = document.documentElement.dataset.ide==="modern"?
    {...settings[skin==="black"?"dark":"light"],bg,fg,accent,chrome,bar,gutter}:base
  if (persist) put("appearance", config.parse(settings))
  const style = document.documentElement.style
  Object.entries(t).forEach(([k, v]) =>
    style.setProperty("--" + k, typeof v === "number" && k.endsWith("Size") ? v + "px" : String(v))
  )
  style.setProperty("--edge", "color-mix(in srgb, var(--fg) " + (12 + t.contrast * 0.36) + "%, var(--bg))")
  style.setProperty("--row", Math.max(20, t.contentSize + 8) + (t.dense ? 0 : 6) + "px")
  style.setProperty("--head", Math.max(20, t.uiSize + 7) + (t.dense ? 0 : 5) + "px")
  style.setProperty("--tool", Math.max(23, t.uiSize + 11) + (t.dense ? 0 : 5) + "px")
  style.colorScheme = t.dark ? "dark" : "light"
  useTheme.setState({ settings, t })
}
// Agent 也引用工具对话框，不能让编辑器的行高亮色等内联变量覆盖工作台主题。
if(document.documentElement.dataset.mode!=="agent"){
  apply(initial)
  if(document.documentElement.dataset.ide==="modern")useSkin.subscribe(()=>apply(useTheme.getState().settings))
  mq.addEventListener("change", () => apply(useTheme.getState().settings))
}
