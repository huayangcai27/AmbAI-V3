/** 统一权限判定（§6.2）：Ask / 自动 / 完全访问 + 项目级规则文件 `.ambai/permissions.json`。 */

import fs from "node:fs"
import path from "node:path"
import type {
  ConfirmRequest,
  DecideInput,
  EnsureResult,
  PermissionDecision,
  PermissionMode,
  PermissionRule,
  PermissionRuleFile,
  PermissionSource,
  RiskLevel,
  TaskLimits
} from "../shared/permissions"
import {
  ACTION_TABLE,
  PERMISSION_FILE,
  PERMISSION_MODES,
  isActionId,
  isValidActionPattern,
  matchesAction,
  patternSpecificity
} from "../shared/permissions"

const MAX_RULE_FILE_BYTES = 65536
const IRREVERSIBLE_ACTIONS = new Set(["keil.eraseAll", "release.publish", "archive.share", "backup.restore"])

export interface LoadedRuleFile {
  file: string
  exists: boolean
  invalid: boolean
  errors: string[]
  rules: PermissionRuleFile | null
}

export interface ValidationResult {
  ok: boolean
  errors: string[]
  value?: PermissionRuleFile
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function isMode(value: unknown): value is PermissionMode {
  return typeof value === "string" && (PERMISSION_MODES as string[]).includes(value)
}

export function validateRuleFile(raw: unknown): ValidationResult {
  const errors: string[] = []
  if (!isPlainObject(raw)) return { ok: false, errors: ["规则文件根节点必须是对象"] }
  const allowed = new Set(["version", "mode", "rules", "never"])
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) errors.push(`未知字段: ${key}`)
  }
  if (raw.version !== 1) errors.push("version 必须为 1")
  if (raw.mode !== undefined && !isMode(raw.mode)) errors.push("mode 必须是 ask/auto/full")
  const rules: PermissionRule[] = []
  if (raw.rules !== undefined) {
    if (!Array.isArray(raw.rules)) {
      errors.push("rules 必须是数组")
    } else {
      raw.rules.forEach((item, index) => {
        if (!isPlainObject(item)) {
          errors.push(`rules[${index}] 必须是对象`)
          return
        }
        const itemKeys = Object.keys(item)
        for (const key of itemKeys) {
          if (!new Set(["action", "mode", "requireCheckpoint"]).has(key)) errors.push(`rules[${index}] 未知字段: ${key}`)
        }
        if (typeof item.action !== "string" || !isValidActionPattern(item.action)) {
          errors.push(`rules[${index}].action 不是合法的动作或通配模式`)
        }
        if (!isMode(item.mode)) errors.push(`rules[${index}].mode 必须是 ask/auto/full`)
        if (item.requireCheckpoint !== undefined && typeof item.requireCheckpoint !== "boolean") {
          errors.push(`rules[${index}].requireCheckpoint 必须是布尔值`)
        }
        if (typeof item.action === "string" && isMode(item.mode)) {
          const requireCheckpoint = typeof item.requireCheckpoint === "boolean" ? item.requireCheckpoint : undefined
          rules.push({
            action: item.action,
            mode: item.mode,
            ...(requireCheckpoint === undefined ? {} : { requireCheckpoint })
          })
        }
      })
    }
  }
  const never: string[] = []
  if (raw.never !== undefined) {
    if (!Array.isArray(raw.never)) {
      errors.push("never 必须是数组")
    } else {
      raw.never.forEach((item, index) => {
        if (typeof item !== "string" || !isValidActionPattern(item)) {
          errors.push(`never[${index}] 不是合法的动作或通配模式`)
        } else {
          never.push(item)
        }
      })
    }
  }
  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    errors: [],
    value: {
      version: 1,
      ...(raw.mode === undefined ? {} : { mode: raw.mode as PermissionMode }),
      rules,
      never
    }
  }
}

export function ruleFilePath(projectRoot: string): string {
  return path.join(projectRoot, ...PERMISSION_FILE.split("/"))
}

export function loadRuleFile(projectRoot: string): LoadedRuleFile {
  const file = ruleFilePath(projectRoot)
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(file)
  } catch {
    return { file, exists: false, invalid: false, errors: [], rules: null }
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return { file, exists: true, invalid: true, errors: ["规则文件必须是普通文件（禁止符号链接）"], rules: null }
  }
  if (stat.size > MAX_RULE_FILE_BYTES) {
    return { file, exists: true, invalid: true, errors: [`规则文件超过 ${MAX_RULE_FILE_BYTES} 字节`], rules: null }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"))
  } catch (err) {
    return { file, exists: true, invalid: true, errors: [`规则文件 JSON 解析失败: ${(err as Error).message}`], rules: null }
  }
  const validation = validateRuleFile(parsed)
  if (!validation.ok) return { file, exists: true, invalid: true, errors: validation.errors, rules: null }
  return { file, exists: true, invalid: false, errors: [], rules: validation.value ?? null }
}

export function saveRuleFile(projectRoot: string, raw: unknown): LoadedRuleFile {
  const validation = validateRuleFile(raw)
  if (!validation.ok || !validation.value) {
    return {
      file: ruleFilePath(projectRoot),
      exists: fs.existsSync(ruleFilePath(projectRoot)),
      invalid: true,
      errors: validation.errors,
      rules: null
    }
  }
  const file = ruleFilePath(projectRoot)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(temp, `${JSON.stringify(validation.value, null, 2)}\n`, "utf8")
  fs.renameSync(temp, file)
  return loadRuleFile(projectRoot)
}

function baseSource(hasProjectMode: boolean, hasGlobalMode: boolean): PermissionSource {
  if (hasProjectMode) return "project-mode"
  if (hasGlobalMode) return "mode"
  return "default"
}

function selectRule(rules: PermissionRule[] | undefined, action: string): PermissionRule | undefined {
  if (!rules || rules.length === 0) return undefined
  return rules
    .filter((rule) => matchesAction(rule.action, action))
    .sort((a, b) => patternSpecificity(b.action) - patternSpecificity(a.action))[0]
}

function taskLimited(limits: TaskLimits | undefined, action: string): boolean {
  if (!limits) return false
  if (action === "project.read") return false
  return !!(limits.readOnly || limits.discussionOnly || limits.noEdit)
}

export function decide(input: DecideInput): PermissionDecision {
  let ruleFile: PermissionRuleFile | null = input.rules ?? null
  let ruleInvalid = input.rulesInvalid === true
  const ruleErrors: string[] = [...(input.ruleErrors ?? [])]
  if (input.rules === undefined && input.projectRoot) {
    const loaded = loadRuleFile(input.projectRoot)
    ruleFile = loaded.rules
    ruleInvalid = loaded.invalid
    ruleErrors.push(...loaded.errors)
    if (input.globalMode === undefined) {
      // 仅从调用方显式传入的 globalMode 取档位；读盘不隐式改变全局档。
    }
  }
  const globalMode: PermissionMode = isMode(input.globalMode) ? input.globalMode : "ask"
  const action = input.action
  const meta = isActionId(action) ? ACTION_TABLE[action] : undefined
  const baseRisk: RiskLevel = meta?.risk ?? "read_only"

  const deny = (
    reason: string,
    source: PermissionSource,
    mode: PermissionMode,
    risk: RiskLevel = baseRisk,
    extra: Partial<PermissionDecision> = {}
  ): PermissionDecision => ({
    decision: "deny",
    reason,
    source,
    action,
    risk,
    irreversible: input.irreversible ?? IRREVERSIBLE_ACTIONS.has(action),
    effectiveMode: mode,
    ...(ruleInvalid ? { ruleFileInvalid: true } : {}),
    ...extra
  })

  // 1) 硬边界：未知动作、任务当次只读/先讨论、工程外写入。
  if (!meta) {
    return deny("未知权限动作，按硬边界拒绝", "hard-boundary", globalMode)
  }
  if (taskLimited(input.taskLimits, action)) {
    return deny("任务当次限制为只读/先讨论/不可修改", "task-limit", globalMode)
  }
  if (input.outsideProject) {
    return deny("动作目标位于工程范围之外（硬边界）", "hard-boundary", globalMode)
  }

  // 2) 项目规则文件：损坏/缺失时忽略规则，回退全局档（默认 ask），绝不按 full。
  if (ruleInvalid) ruleFile = null
  if (ruleFile?.never?.some((pattern) => matchesAction(pattern, action))) {
    return deny("命中项目规则 never 红线", "project-never", ruleFile.mode ?? globalMode)
  }
  const matched = selectRule(ruleFile?.rules, action)
  const projectMode = isMode(ruleFile?.mode) ? ruleFile.mode : undefined
  const effectiveMode: PermissionMode = matched?.mode ?? projectMode ?? globalMode
  const source: PermissionSource = matched
    ? "project-rule"
    : baseSource(projectMode !== undefined, isMode(input.globalMode))
  const irreversible = IRREVERSIBLE_ACTIONS.has(action) || input.irreversible === true
  const requireCheckpoint = matched?.requireCheckpoint ?? meta.requiresCheckpoint
  const common = {
    irreversible,
    requireCheckpoint,
    ...(matched ? { matchedRule: matched.action } : {}),
    ...(ruleInvalid ? { ruleFileInvalid: true } : {})
  }

  // 3) 只读动作始终放行。
  if (meta.risk === "read_only") {
    return {
      decision: "allow",
      reason: "只读操作",
      source,
      action,
      risk: "read_only",
      effectiveMode,
      ...common
    }
  }

  // 4) 按档位与动作风险判定。
  if (ruleInvalid) {
    // 保留全局设置，规则损坏期间不静默执行原本可能被禁止的写入。
    return {
      decision: "ask", reason: `项目规则文件无效，本次逐项确认：${ruleErrors.join("；")}`,
      source: "default", action, risk: meta.risk, effectiveMode: "ask", ...common
    }
  }
  if (meta.risk === "hardware_write" || meta.risk === "debug_control") {
    return {
      decision: "ask", reason: action === "keil.eraseAll" ? "全片擦除每次都需要单独确认" : "硬件操作需要独立授权",
      source, action, risk: meta.risk, effectiveMode, ...common
    }
  }
  if (effectiveMode === "full") {
    if (irreversible) {
      return {
        decision: "ask",
        reason: "完全访问档下不可逆动作仍需展示摘要并确认",
        source,
        action,
        risk: meta.risk,
        effectiveMode,
        ...common
      }
    }
    return {
      decision: "allow",
      reason: "完全访问档放行（仍受硬边界与项目 never 约束）",
      source,
      action,
      risk: meta.risk,
      effectiveMode,
      ...common
    }
  }

  if (effectiveMode === "auto") {
    const autoOk =
      meta.autoAllowed &&
      (meta.risk === "project_write" || meta.risk === "project_admin") &&
      meta.reversible &&
      !irreversible
    if (autoOk) {
      return {
        decision: "allow",
        reason: "自动档放行工程内可逆动作",
        source,
        action,
        risk: meta.risk,
        effectiveMode,
        ...common
      }
    }
    return {
      decision: "ask",
      reason: meta.risk === "project_write" || meta.risk === "project_admin"
        ? "自动档下不可逆/外部动作仍需确认"
        : "自动档下硬件/调试/发布动作需确认",
      source,
      action,
      risk: meta.risk,
      effectiveMode,
      ...common
    }
  }

  return {
    decision: "ask",
    reason: "Ask 档：有副作用的动作需逐次确认",
    source: source === "project-rule" && !matched ? "default" : source,
    action,
    risk: meta.risk,
    effectiveMode: "ask",
    ...common
  }
}

type Choice = boolean | "task" | "erase"
export type Confirmer = (request: ConfirmRequest) => Promise<Choice> | Choice

let confirmHandler: Confirmer | null = null

export function setConfirmHandler(handler: Confirmer | null): void {
  confirmHandler = handler
}

export async function ensureAllowed(input: DecideInput, details?: Record<string, unknown>,
  hardware?: { taskGrant: boolean; checkErase: boolean }): Promise<EnsureResult> {
  const decision = decide(input)
  if (decision.decision === "allow") return { allowed: true, decision, confirmed: false }
  if (decision.decision === "deny") return { allowed: false, decision, confirmed: false }
  if (!confirmHandler) {
    return {
      allowed: false,
      decision: { ...decision, decision: "deny", reason: "未配置确认处理器，默认拒绝" },
      confirmed: false
    }
  }
  const choice = await confirmHandler({
    taskGrant: !!hardware?.taskGrant && !decision.irreversible,
    checkErase: !!hardware?.checkErase,
    action: decision.action,
    risk: decision.risk,
    irreversible: decision.irreversible,
    reason: decision.reason,
    effectiveMode: decision.effectiveMode,
    requireCheckpoint: decision.requireCheckpoint,
    details
  })
  if (choice === "erase" && hardware?.checkErase) {
    return ensureAllowed({ ...input, action: "keil.eraseAll", irreversible: true }, {
      ...details, summary: "此次下载可能擦除整片 Flash，包括原固件、引导区和参数。确认仅本次执行？"
    })
  }
  const task = choice === "task" && hardware?.taskGrant && !decision.irreversible
  const confirmed = choice === true || !!task
  return { allowed: confirmed, decision, confirmed, scope: task ? "task" : "once" }
}

/** 复用唯一的确认渲染器（main.ts 注册的 confirmHandler），供尚未迁入 decide 的旧业务流程使用。 */
export async function requestConfirm(request: ConfirmRequest): Promise<boolean> {
  if (!confirmHandler) return false
  return (await confirmHandler(request)) === true
}

export function auditEntry(decision: PermissionDecision, userChoice?: boolean): Record<string, unknown> {
  return {
    at: new Date().toISOString(),
    action: decision.action,
    risk: decision.risk,
    decision: decision.decision,
    source: decision.source,
    effectiveMode: decision.effectiveMode,
    reason: decision.reason,
    matchedRule: decision.matchedRule ?? null,
    irreversible: decision.irreversible,
    userChoice: userChoice ?? null
  }
}
