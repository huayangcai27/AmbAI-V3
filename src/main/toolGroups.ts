/** 工具分组装载的 Node 侧桥接：读取 services/keil_driver/schema.json 并校验与共享清单一致（§6.3）。 */

import fs from "node:fs"
import path from "node:path"
import { KEIL_ERROR_CODES, KEIL_STATES } from "../shared/keilDriver"
import { ACTION_IDS, ACTION_TABLE, type ActionId, type RiskLevel } from "../shared/permissions"
import { KEIL_TOOLS, loadToolGroups, type GroupName, type LoadedTools, type ToolGroupContext } from "../shared/toolGroups"

export interface DriverSchema {
  protocol: number
  driverVersion: string
  groups: GroupName[]
  states: string[]
  riskLevels: RiskLevel[]
  errorCodes: string[]
  tools: {
    name: string
    method: string
    group: GroupName
    risk: RiskLevel
    action: ActionId
    description: string
  }[]
  methods: { name: string; group: GroupName; risk: RiskLevel; action: ActionId; internal?: boolean; params: string[] }[]
}

const RISK_LEVELS: RiskLevel[] = ["read_only", "project_write", "project_admin", "debug_control", "hardware_write", "release"]

function defaultSchemaPath(): string {
  // 主进程以 CJS 打包运行（out/main.cjs）：__dirname 指向 out/，开发与安装版都在其上级 services/ 下。
  const candidates: string[] = []
  if (typeof __dirname === "string") {
    candidates.push(
      path.resolve(__dirname, "../services/keil_driver/schema.json"),
      path.resolve(__dirname, "../../services/keil_driver/schema.json")
    )
  }
  candidates.push(
    path.resolve(process.cwd(), "services/keil_driver/schema.json"),
    path.resolve(process.cwd(), "resources/app/services/keil_driver/schema.json")
  )
  return candidates.find((item) => fs.existsSync(item)) ?? candidates[0]
}

export function loadDriverSchema(servicesDir?: string): DriverSchema {
  const file = servicesDir ? path.join(servicesDir, "keil_driver", "schema.json") : defaultSchemaPath()
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as DriverSchema
  return raw
}

export function validateToolCatalog(schema: DriverSchema): string[] {
  const errors: string[] = []
  const sharedByName = new Map(KEIL_TOOLS.map((tool) => [tool.name, tool]))
  const schemaByName = new Map(schema.tools.map((tool) => [tool.name, tool]))
  for (const tool of KEIL_TOOLS) {
    const other = schemaByName.get(tool.name)
    if (!other) {
      errors.push(`schema 缺少工具: ${tool.name}`)
      continue
    }
    for (const key of ["method", "group", "risk", "action", "description"] as const) {
      if (tool[key] !== other[key]) errors.push(`${tool.name}.${key} 不一致: shared=${tool[key]} schema=${other[key]}`)
    }
  }
  for (const tool of schema.tools) {
    if (!sharedByName.has(tool.name)) errors.push(`shared 缺少工具: ${tool.name}`)
  }
  const schemaMethodNames = new Set(schema.methods.map((method) => method.name))
  for (const tool of schema.tools) {
    if (!schemaMethodNames.has(tool.method)) errors.push(`schema.methods 缺少 ${tool.name} 对应的方法 ${tool.method}`)
  }
  for (const method of schema.methods) {
    if (!ACTION_IDS.includes(method.action)) errors.push(`方法 ${method.name} 使用了未定义的 action: ${method.action}`)
    if (!RISK_LEVELS.includes(method.risk)) errors.push(`方法 ${method.name} 使用了未定义的 risk: ${method.risk}`)
    if (ACTION_TABLE[method.action]?.risk !== method.risk && !(method.name === "enterDebug")) {
      // enterDebug 按工程 UpdateFlashBeforeDebugging 可降级为 debug_control，其余必须与动作表一致。
      errors.push(`方法 ${method.name} 的 risk 与 ACTION_TABLE 不一致`)
    }
  }
  if (schema.groups.length !== 7) errors.push("schema.groups 数量应为 7")
  for (const state of KEIL_STATES) {
    if (!schema.states.includes(state)) errors.push(`schema.states 缺少 ${state}`)
  }
  for (const code of KEIL_ERROR_CODES) {
    if (!schema.errorCodes.includes(code)) errors.push(`schema.errorCodes 缺少 ${code}`)
  }
  for (const code of schema.errorCodes) {
    if (!(KEIL_ERROR_CODES as readonly string[]).includes(code)) errors.push(`schema.errorCodes 含未定义错误码 ${code}`)
  }
  return errors
}

export interface RoundToolLoad extends LoadedTools {
  catalogErrors: string[]
}

export function loadForRound(ctx: ToolGroupContext, servicesDir?: string): RoundToolLoad {
  const schema = loadDriverSchema(servicesDir)
  const catalogErrors = validateToolCatalog(schema)
  const loaded = loadToolGroups(ctx)
  return { ...loaded, catalogErrors }
}
