/** 统一权限模型共享类型：三档模式、动作表、风险等级与项目级规则文件（§6.2）。 */

export type PermissionMode = "ask" | "auto" | "full"

export type RiskLevel =
  | "read_only"
  | "project_write"
  | "project_admin"
  | "debug_control"
  | "hardware_write"
  | "release"

export type ActionId =
  | "project.read"
  | "project.write"
  | "agent.apply"
  | "project.build"
  | "project.migration"
  | "project.standard"
  | "project.copy"
  | "svn.local"
  | "svn.remote"
  | "keil.flash"
  | "keil.eraseAll"
  | "keil.enter_debug"
  | "keil.debug.control"
  | "keil.breakpoint"
  | "release.local"
  | "release.publish"
  | "archive.share"
  | "backup.restore"

export const ACTION_IDS: ActionId[] = [
  "project.read",
  "project.write",
  "agent.apply",
  "project.build",
  "project.migration",
  "project.standard",
  "project.copy",
  "svn.local",
  "svn.remote",
  "keil.flash",
  "keil.eraseAll",
  "keil.enter_debug",
  "keil.debug.control",
  "keil.breakpoint",
  "release.local",
  "release.publish",
  "archive.share",
  "backup.restore"
]

export interface ActionMeta {
  risk: RiskLevel
  reversible: boolean
  requiresCheckpoint?: boolean
  /** auto 档下是否允许自动放行（硬件/调试/外部动作恒为 false）。 */
  autoAllowed: boolean
}

export const ACTION_TABLE: Record<ActionId, ActionMeta> = {
  "project.read": { risk: "read_only", reversible: true, autoAllowed: true },
  "project.write": { risk: "project_write", reversible: true, autoAllowed: true },
  "agent.apply": { risk: "project_write", reversible: true, requiresCheckpoint: true, autoAllowed: true },
  "project.build": { risk: "project_write", reversible: true, autoAllowed: true },
  "project.migration": { risk: "project_admin", reversible: true, autoAllowed: true },
  "project.standard": { risk: "project_admin", reversible: true, autoAllowed: true },
  "project.copy": { risk: "project_admin", reversible: true, autoAllowed: true },
  "svn.local": { risk: "project_admin", reversible: true, autoAllowed: true },
  "svn.remote": { risk: "project_admin", reversible: true, autoAllowed: false },
  "keil.flash": { risk: "hardware_write", reversible: false, autoAllowed: false },
  "keil.eraseAll": { risk: "hardware_write", reversible: false, autoAllowed: false },
  "keil.enter_debug": { risk: "hardware_write", reversible: false, autoAllowed: false },
  "keil.debug.control": { risk: "debug_control", reversible: true, autoAllowed: false },
  "keil.breakpoint": { risk: "debug_control", reversible: true, autoAllowed: false },
  "release.local": { risk: "release", reversible: false, autoAllowed: false },
  "release.publish": { risk: "release", reversible: false, autoAllowed: false },
  "archive.share": { risk: "release", reversible: false, autoAllowed: false },
  "backup.restore": { risk: "project_admin", reversible: false, autoAllowed: false }
}

export interface PermissionRule {
  action: string
  mode: PermissionMode
  requireCheckpoint?: boolean
}

export interface PermissionRuleFile {
  version: 1
  mode?: PermissionMode
  rules?: PermissionRule[]
  never?: string[]
}

export type PermissionSource =
  | "task-limit"
  | "hard-boundary"
  | "project-never"
  | "project-rule"
  | "project-mode"
  | "mode"
  | "default"

export interface PermissionDecision {
  decision: "allow" | "ask" | "deny"
  reason: string
  source: PermissionSource
  action: string
  risk: RiskLevel
  irreversible: boolean
  requireCheckpoint?: boolean
  matchedRule?: string
  effectiveMode: PermissionMode
  ruleFileInvalid?: boolean
}

export interface TaskLimits {
  readOnly?: boolean
  discussionOnly?: boolean
  noEdit?: boolean
}

export interface DecideInput {
  action: string
  projectRoot?: string
  globalMode?: PermissionMode
  rules?: PermissionRuleFile | null
  rulesInvalid?: boolean
  ruleErrors?: string[]
  taskLimits?: TaskLimits
  irreversible?: boolean
  /** 显式告知动作目标在工程之外（硬边界拒绝）。 */
  outsideProject?: boolean
}

export interface ConfirmRequest {
  /** 仅主进程的硬件许可入口可以提供任务级选项。 */
  taskGrant?: boolean
  checkErase?: boolean
  action: string
  risk: RiskLevel
  irreversible: boolean
  reason: string
  effectiveMode: PermissionMode
  requireCheckpoint?: boolean
  details?: Record<string, unknown>
}

export interface EnsureResult {
  allowed: boolean
  decision: PermissionDecision
  confirmed?: boolean
  scope?: "once" | "task"
}

export const PERMISSION_FILE = ".ambai/permissions.json"
export const PERMISSION_MODES: PermissionMode[] = ["ask", "auto", "full"]

/** `.ambai/permissions.json` 的展示/编辑模型（阶段 4 工程页与工具条共用）。 */
export interface PermissionRuleDoc {
  file: string
  exists: boolean
  invalid: boolean
  errors: string[]
  rules: PermissionRuleFile | null
  text: string
  digest: string | null
}

/** 全局档位 + 项目规则文件 + 实际生效档位（规则无效时回退全局档）。 */
export interface PermissionPolicyView {
  mode: PermissionMode
  effectiveMode: PermissionMode
  rule: PermissionRuleDoc
}

export function isActionId(value: string): value is ActionId {
  return (ACTION_IDS as string[]).includes(value)
}

/** 规则/never 中的动作匹配：支持精确、前缀通配（如 keil.*、release.*）与全局 *。 */
export function matchesAction(pattern: string, action: string): boolean {
  if (pattern === "*" || pattern === action) return true
  if (pattern.endsWith(".*")) {
    const prefix = pattern.slice(0, -1)
    return action.startsWith(prefix)
  }
  return false
}

export function isValidActionPattern(pattern: string): boolean {
  if (pattern === "*") return true
  if (pattern.endsWith(".*")) {
    const prefix = pattern.slice(0, -1)
    return ACTION_IDS.some((id) => id.startsWith(prefix))
  }
  return isActionId(pattern)
}

/** 规则优先级：精确匹配 > 最长前缀通配 > 全局 *。 */
export function patternSpecificity(pattern: string): number {
  if (pattern === "*") return 0
  if (pattern.endsWith(".*")) return 1 + pattern.length
  return 1000 + pattern.length
}
