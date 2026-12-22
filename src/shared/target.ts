import type { Target } from "./types"

// 导入工程缺失的开关与“关闭”分开表示。这里只列目标选项实际使用的字段。
type Switch = boolean | null
export interface MemoryArea {
  start?: number | string
  size?: number | string
  enabled?: Switch
  startup?: Switch
  noInit?: Switch
  source?: string
}
interface LanguageOptions {
  defines: string
  undefines: string
  includes: string
  extra: string
  split: Switch
  ropi: Switch
  rwpi: Switch
  noAuto: Switch
}
export interface TargetOptions {
  regions: Record<string, MemoryArea>
  vendor?: string
  packUrl?: string
  svd?: string
  customSvd?: Switch
  microLib?: Switch
  bigEndian?: Switch
  core?: string
  os?: string
  script?: string
  entry?: string
  issue?: string
  output?: Record<"executable" | "library" | "hex" | "debug" | "browse" | "batch", Switch>
  listing?: Record<
    | "assembly"
    | "asmXref"
    | "compiler"
    | "preprocess"
    | "linker"
    | "map"
    | "calls"
    | "symbols"
    | "sizes"
    | "totals"
    | "unused"
    | "veneers"
    | "xref",
    Switch
  >
  commands?: { enabled: Switch; command: string; stopCode: string }[]
  c?: LanguageOptions & {
    executeOnly: Switch
    sections: Switch
    lto: Switch
    warningsAsErrors: Switch
    rtti: Switch
    signedChar: Switch
    shortEnums: Switch
    shortWchar: Switch
    c99: Switch
    optimization: string
    warnings: string
    language: string
    cpp: string
  }
  asm?: LanguageOptions & { thumb: Switch; noWarnings: Switch; assembler: string }
  linker?: {
    targetLayout: Switch
    ropi: Switch
    rwpi: Switch
    noLib: Switch
    errors: Switch
    ro: string
    rw: string
    xo: string
    scatter: string
    extra: string
    disabledWarnings: string
  }
  utilities?: {
    driver: string
    useDriver: Switch
    external: Switch
    updateBeforeDebug: Switch
    image: string
    group: string
    folder: string
    listing: Switch
  }
}

export function flashText(t?: Pick<Target, "flashOrigin" | "flashLength">, bytes = false) {
  const start = t?.flashOrigin,
    size = t?.flashLength
  if (start == null || size == null) return ""
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(size) ||
    start < 0 ||
    size <= 0 ||
    start + size > 0x100000000
  )
    return "范围无效"
  const length = bytes || size % 1024 ? size + " B" : size / 1024 + " KiB"
  return "0x" + start.toString(16).padStart(8, "0").toUpperCase() + " · " + length
}

export interface Layer {
  defines: string[]
  includes: string[]
  optimization: "" | "0" | "g" | "1" | "2" | "3" | "s"
}
export interface ManagedFile extends Layer {
  file: string
  excluded: boolean
}
export interface ManagedGroup extends Layer {
  name: string
  files: ManagedFile[]
}
export interface Profile extends Layer {
  name: string
  groups: ManagedGroup[]
  warnings: "default" | "all" | "extra"
  standard: "c99" | "c11" | "c17"
}
export type Item = { group?: string; file?: string }
export type ItemAction =
  | "options"
  | "manage"
  | "addGroup"
  | "addExisting"
  | "addNew"
  | "remove"
  | "copyTarget"
  | "rte"
  | "packs"
export const blankLayer = (): Layer => ({ defines: [], includes: [], optimization: "" })
export const sourcePattern = /\.(c|cc|cpp|cxx|s)$/i
export const initialProfile = (name: string): Profile => ({
  ...blankLayer(),
  name,
  optimization: "0",
  warnings: "all",
  standard: "c11",
  groups: [
    {
      ...blankLayer(),
      name: "APP",
      files: [{ ...blankLayer(), file: "main.c", excluded: false }]
    }
  ]
})
export function effective(t: Profile, g?: ManagedGroup, f?: ManagedFile) {
  const macros = new Map<string, { value: string; source: string }>()
  const paths = new Map<string, string>()
  let optimization = "0",
    source = "默认"
  for (const [name, layer] of [
    ["目标", t],
    ["组", g],
    ["文件", f]
  ] as const) {
    if (!layer) continue
    for (const value of layer.defines) macros.set(value.split("=")[0], { value, source: name })
    for (const path of layer.includes) if (!paths.has(path)) paths.set(path, name)
    if (layer.optimization) {
      optimization = layer.optimization
      source = name
    }
  }
  const file = f?.file || "main.c"
  const flags = ["-mcpu=cortex-m4", "-mthumb", "-g"]
  if (!/\.s$/i.test(file)) {
    flags.push("-O" + optimization)
    if (/\.c$/i.test(file)) flags.push("-std=" + t.standard)
    if (t.warnings !== "default") flags.push("-Wall")
    if (t.warnings === "extra") flags.push("-Wextra")
  }
  if (!file.endsWith(".s")) for (const { value } of macros.values()) flags.push("-D" + value)
  return { macros, paths, flags, optimization, source }
}
