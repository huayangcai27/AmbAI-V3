/** 工具按场景分组与装载（§6.3）：单一清单与 services/keil_driver/schema.json 对齐。 */

import type { ActionId, RiskLevel } from "./permissions"

export type GroupName = "base" | "analysis" | "edit" | "verify" | "hardware" | "project" | "release"

export const GROUP_ORDER: GroupName[] = ["base", "analysis", "edit", "verify", "hardware", "project", "release"]

export type ToolIntent = "chat" | "analyze" | "edit" | "verify" | "debug" | "hardware" | "project" | "release" | "general"

export type PanelId =
  | "knowledge"
  | "permissions"
  | "blueprint"
  | "resources"
  | "versions"
  | "tests"
  | "replay"
  | "simulation"
  | "bench"
  | "trace"
  | "reports"
  | "backups"
  | "settings"
  | "extensions"
  | "device"
  | "build"
  | "debug"
  | "checkpoints"

export interface PanelSpec {
  id: PanelId
  group: GroupName
  label: string
}

export const PANEL_SPECS: PanelSpec[] = [
  { id: "permissions", group: "base", label: "权限与规则" },
  { id: "knowledge", group: "analysis", label: "知识库" },
  { id: "blueprint", group: "analysis", label: "工程蓝图" },
  { id: "resources", group: "analysis", label: "资源中心" },
  { id: "trace", group: "analysis", label: "报文分析" },
  { id: "checkpoints", group: "edit", label: "任务检查点" },
  { id: "tests", group: "verify", label: "测试中心" },
  { id: "replay", group: "verify", label: "软件回归" },
  { id: "simulation", group: "verify", label: "项目模拟测试" },
  { id: "reports", group: "verify", label: "报告与记录" },
  { id: "build", group: "verify", label: "构建日志" },
  { id: "device", group: "hardware", label: "调试计划" },
  { id: "debug", group: "hardware", label: "调试会话" },
  { id: "bench", group: "hardware", label: "实物仪表测试" },
  { id: "versions", group: "project", label: "版本管理" },
  { id: "backups", group: "project", label: "文件备份" },
  { id: "settings", group: "project", label: "设置" },
  { id: "extensions", group: "project", label: "扩展" }
]

export interface KeilToolSpec {
  name: string
  method: string
  group: GroupName
  risk: RiskLevel
  action: ActionId
  description: string
}

export const KEIL_TOOLS: KeilToolSpec[] = [
  { name: "keil_status", method: "status", group: "base", risk: "read_only", action: "project.read", description: "查询驱动/Keil/UVSOCK/工程状态" },
  { name: "keil_read_build_log", method: "readBuildLog", group: "base", risk: "read_only", action: "project.read", description: "读取最近一次 Keil 构建日志与诊断" },
  { name: "keil_build", method: "build", group: "verify", risk: "project_write", action: "project.build", description: "通过 UV4.exe 执行 build/rebuild/clean" },
  { name: "keil_flash", method: "flash", group: "hardware", risk: "hardware_write", action: "keil.flash", description: "通过 UV4.exe -f 执行 Keil Flash Download" },
  { name: "keil_enter_debug", method: "enterDebug", group: "hardware", risk: "hardware_write", action: "keil.enter_debug", description: "进入 Keil 调试会话（可能自动下载 Flash）" },
  { name: "keil_exit_debug", method: "exitDebug", group: "hardware", risk: "debug_control", action: "keil.debug.control", description: "退出 Keil 调试会话" },
  { name: "keil_set_breakpoint", method: "setBreakpoint", group: "hardware", risk: "debug_control", action: "keil.breakpoint", description: "设置断点（基于 Keil 命令窗口 BS/BL 与窗口级校验）" },
  { name: "keil_clear_breakpoint", method: "clearBreakpoint", group: "hardware", risk: "debug_control", action: "keil.breakpoint", description: "清除断点或数据观察点（BK）" },
  { name: "keil_list_breakpoints", method: "listBreakpoints", group: "hardware", risk: "read_only", action: "project.read", description: "列出断点/观察点（BL 真实输出解析）" },
  { name: "keil_run", method: "run", group: "hardware", risk: "debug_control", action: "keil.debug.control", description: "继续运行，可用 waitMs 等待暂停（1..60000 毫秒）" },
  { name: "keil_pause", method: "pause", group: "hardware", risk: "debug_control", action: "keil.debug.control", description: "暂停运行" },
  { name: "keil_reset", method: "reset", group: "hardware", risk: "debug_control", action: "keil.debug.control", description: "复位目标（暂停态）" },
  { name: "keil_step", method: "step", group: "hardware", risk: "debug_control", action: "keil.debug.control", description: "单步（instruction/into/out/hll）" },
  { name: "keil_read_variable", method: "readVariable", group: "hardware", risk: "read_only", action: "project.read", description: "读取变量/只读表达式" },
  { name: "keil_read_registers", method: "readRegisters", group: "hardware", risk: "read_only", action: "project.read", description: "读取 CPU 寄存器" },
  { name: "keil_read_memory", method: "readMemory", group: "hardware", risk: "read_only", action: "project.read", description: "读取内存（只读，单次≤64KB 分块）" }
]

export const MAX_TOOLS_PER_ROUND = 16
export const MAX_SCHEMA_BYTES = 8192

export interface ToolGroupContext {
  intent: ToolIntent
  /** 角色名：主助手 / 实施 / 复核（或对应英文枚举值）。 */
  role: string
  readOnly?: boolean
  discussionOnly?: boolean
  hasDebugSession?: boolean
  /** 联合构建、调试时，装载的仍是同一份工具白名单。 */
  includeBuild?: boolean
  allowTool?: (tool: KeilToolSpec) => boolean
}

export interface LoadedTools {
  groups: GroupName[]
  tools: KeilToolSpec[]
  panelIds: PanelId[]
  prompt: string
  schemaBytes: number
  truncated: boolean
  notes: string[]
}

function isRestrictedRole(role: string): boolean {
  const value = role.trim().toLowerCase()
  return value === "复核" || value === "review" || value === "checker"
}

function groupForIntent(intent: ToolIntent): GroupName | null {
  switch (intent) {
    case "chat":
    case "analyze":
    case "general":
      return "analysis"
    case "edit":
      return "edit"
    case "verify":
      return "verify"
    case "debug":
    case "hardware":
      return "hardware"
    case "project":
      return "project"
    case "release":
    // release 组默认不装载给模型；发布前检查只给工程只读面板。
    default:
      return null
  }
}

export function loadToolGroups(ctx: ToolGroupContext): LoadedTools {
  const notes: string[] = []
  const restricted = isRestrictedRole(ctx.role) || !!ctx.readOnly || !!ctx.discussionOnly
  const selected = new Set<GroupName>(["base"])
  if (restricted) {
    selected.add("analysis")
    notes.push("只读/复核场景：不装载写、验证执行与硬件工具")
  } else {
    const group = groupForIntent(ctx.intent)
    if (group) selected.add(group)
    if (ctx.hasDebugSession) selected.add("hardware")
    if (ctx.includeBuild) selected.add("verify")
    if (ctx.intent === "release") notes.push("发布/归档组默认不装载给模型，仅保留只读/工程面板")
  }

  const groups = GROUP_ORDER.filter((name) => selected.has(name))
  let tools = KEIL_TOOLS.filter((tool) => selected.has(tool.group) && (!ctx.allowTool || ctx.allowTool(tool)))
  const panelIds = PANEL_SPECS.filter((panel) => selected.has(panel.group)).map((panel) => panel.id)
  let truncated = false

  if (tools.length > MAX_TOOLS_PER_ROUND) {
    const baseTools = tools.filter((tool) => tool.group === "base")
    const others = tools.filter((tool) => tool.group !== "base")
    const keep = Math.max(baseTools.length, MAX_TOOLS_PER_ROUND)
    tools = [...baseTools, ...others].slice(0, keep)
    truncated = true
    notes.push(`工具数量超过上限 ${MAX_TOOLS_PER_ROUND}，已截断`)
  }

  const encoder = new TextEncoder()
  while (encoder.encode(JSON.stringify(tools)).length > MAX_SCHEMA_BYTES && tools.some((tool) => tool.group !== "base")) {
    const index = [...tools].reverse().findIndex((tool) => tool.group !== "base")
    if (index < 0) break
    tools.splice(tools.length - 1 - index, 1)
    truncated = true
  }
  if (truncated && !notes.some((note) => note.includes("schema"))) {
    notes.push(`工具 schema 超过上限 ${MAX_SCHEMA_BYTES} 字节，已按规则降级截断`)
  }

  const schemaBytes = encoder.encode(JSON.stringify(tools)).length
  const prompt = tools
    .map((tool) => `- ${tool.name}（组:${tool.group} 风险:${tool.risk} 动作:${tool.action}）：${tool.description}`)
    .join("\n")

  return { groups, tools, panelIds, prompt, schemaBytes, truncated, notes }
}

export function isToolLoaded(loaded: LoadedTools, name: string): boolean {
  return loaded.tools.some((tool) => tool.name === name)
}

export function toolSpecOf(name: string): KeilToolSpec | undefined {
  return KEIL_TOOLS.find((tool) => tool.name === name)
}
