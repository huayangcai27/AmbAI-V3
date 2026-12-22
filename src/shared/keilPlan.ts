import type { Project } from "./types"
import { isWatch } from "./registers"

/**
 * Keil 调试计划（阶段 3）：仅允许 capture / pause / run(文件+行+≤8 watch)。
 * 不携带地址、探针参数或命令文本；mode 固定 keil。
 */
export type KeilDebugPlan = { target: string; mode: "keil" } & (
  | { action: "capture" }
  | { action: "pause" }
  | { action: "run"; file: string; line: number; watch: string[] }
)

export const KEIL_PLAN_ACTIONS = ["capture", "pause", "run"] as const
const COMMON_KEYS = new Set(["target", "mode", "action"])
const RUN_KEYS = new Set(["target", "mode", "action", "file", "line", "watch"])

export function keilPlanFiles(p: Pick<Project, "targets" | "files" | "active">): string[] {
  const target = p.targets.find((t) => t.id === p.active)
  const files = new Set(target?.groups.flatMap((g) => g.files) || [])
  return p.files.filter((f) => (!files.size || files.has(f)) && /\.(?:c|cc|cpp|cxx|s|asm)$/i.test(f))
}

export function checkedKeilPlan(raw: unknown, p: Pick<Project, "targets" | "files" | "active">): KeilDebugPlan {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw Error("缺少调试计划")
  const a = raw as Record<string, unknown>
  if (!p.active || a.target !== p.active || !p.targets.some((t) => t.id === p.active))
    throw Error("调试计划的工程目标已变化，请重新选择")
  if (a.mode !== "keil") throw Error("调试计划模式必须为 keil")
  if (a.action === "capture" || a.action === "pause") {
    for (const key of Object.keys(a)) {
      if (!COMMON_KEYS.has(key)) throw Error("调试计划仅允许已列出的操作，不得携带 " + key)
    }
    return { target: p.active, mode: "keil", action: a.action }
  }
  if (a.action !== "run") throw Error("调试计划仅允许 capture / pause / run")
  for (const key of Object.keys(a)) {
    if (!RUN_KEYS.has(key)) throw Error("调试计划仅允许文件、行号与 watch，不得携带 " + key)
  }
  if (typeof a.file !== "string" || !keilPlanFiles(p).includes(a.file)) throw Error("请选择当前目标的源文件")
  const moduleOf = (name: string) => name.split(/[\\/]/).at(-1)?.replace(/\.[^.]+$/, "").toLowerCase()
  const moduleName = moduleOf(a.file)
  if (keilPlanFiles(p).filter(file => moduleOf(file) === moduleName).length !== 1)
    throw Error("当前目标中存在同名模块，无法唯一确定行断点，请在 Keil 手动选择。")
  if (typeof a.line !== "number" || !Number.isSafeInteger(a.line) || a.line < 1 || a.line > 10_000_000)
    throw Error("请输入有效的源文件行号")
  if (
    !Array.isArray(a.watch) ||
    a.watch.length > 8 ||
    a.watch.some((w) => typeof w !== "string" || w.length > 160 || !isWatch(w))
  )
    throw Error("最多指定 8 个变量、字段或固定数组下标")
  return {
    target: p.active,
    mode: "keil",
    action: "run",
    file: a.file,
    line: a.line,
    watch: [...new Set(a.watch as string[])]
  }
}
