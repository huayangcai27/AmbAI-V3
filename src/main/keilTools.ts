/**
 * A宝 Keil 白名单工具执行层（阶段 2：status/build/read_build_log/flash）。
 * 模型只能提议白名单内且本轮已装载的工具；主进程校验参数、走 permissions.decide 确认后
 * 经 keilDriver 执行，并统一返回封套（§6.3、§6.4）。
 */

import path from "node:path"
import { randomUUID } from "node:crypto"
import { ensure } from "./files"
import type { KeilErrorCode, KeilResult } from "../shared/keilDriver"
import { KEIL_TOOLS, isToolLoaded, toolSpecOf, type LoadedTools } from "../shared/toolGroups"
import type { PermissionMode, TaskLimits } from "../shared/permissions"
import type { Project } from "../shared/types"
import { sameProject } from "../shared/agent"
import { failEnvelope, okEnvelope, type KeilBuildPort, type KeilBinding, type VerifiedTarget, type StopEvidence } from "./keilDriver"
import type { Store } from "./store"
import type { Worker } from "./tools"
import { buildProduct } from "./productBuild"
import { usingResource } from "./resources"
import { dispatchCore, guardedOperation, RecoveryRequired } from "./coreRuntime"
import { checkedTarget, hardwareAccess, revokeHardware, type TargetPort } from "./hardwareGrant"
import { buildKey, current, currentBuildLog } from "./build"
import { ensureAllowed } from "./permissions"
import { safe } from "./files"
import { isWatch } from "../shared/registers"

const STEP_KINDS = new Set(["instruction", "into", "out", "hll"])
const BREAKPOINT_LOCATION = /^(?:0x[0-9A-Fa-f]+|[A-Za-z_]\w*|[A-Za-z_][\w.-]*:[1-9]\d{0,7})$/
const CLEAR_IDENTIFIER = /^(?:0x[0-9A-Fa-f]+|\d+)$/
const HEX_OR_DECIMAL = /^(?:0x[0-9A-Fa-f]{1,8}|\d{1,10})$/

export interface KeilToolRunContext {
  binding?: KeilBinding
  project: Project
  loaded: LoadedTools
  signal?: AbortSignal
  globalMode?: PermissionMode
  taskLimits?: TaskLimits
}

export interface KeilDriverPort extends KeilBuildPort {
  discover?():Promise<Set<string>>
  status(signal?: AbortSignal): Promise<KeilResult<unknown>>
  readBuildLog(logPath?: string, signal?: AbortSignal): Promise<KeilResult<unknown>>
  enterDebug(timeoutSeconds?: number, signal?: AbortSignal, binding?: KeilBinding): Promise<KeilResult<unknown>>
  verifyTarget?(binding: KeilBinding, signal?: AbortSignal): Promise<KeilResult<VerifiedTarget>>
  waitForStop?(timeoutMs: number, signal?: AbortSignal): Promise<KeilResult<StopEvidence>>
  exitDebug(signal?: AbortSignal): Promise<KeilResult<unknown>>
  run(signal?: AbortSignal): Promise<KeilResult<unknown>>
  pause(signal?: AbortSignal): Promise<KeilResult<unknown>>
  resetTarget(signal?: AbortSignal): Promise<KeilResult<unknown>>
  step(kind?: "instruction" | "into" | "out" | "hll", signal?: AbortSignal): Promise<KeilResult<unknown>>
  setBreakpoint(location: string, hardware?: boolean, signal?: AbortSignal): Promise<KeilResult<unknown>>
  clearBreakpoint(identifier: string | number, signal?: AbortSignal): Promise<KeilResult<unknown>>
  listBreakpoints(signal?: AbortSignal): Promise<KeilResult<unknown>>
  readVariable(expression: string, signal?: AbortSignal): Promise<KeilResult<unknown>>
  readRegisters(signal?: AbortSignal): Promise<KeilResult<unknown>>
  readMemory(address: string | number, length: number, signal?: AbortSignal): Promise<KeilResult<unknown>>
}

const BUILD_ACTIONS = new Set(["build", "rebuild", "clean"])
// 阶段 2 首次接入的工具（调试工具在阶段 3 接入工具协议；白名单仍以 shared/toolGroups 为准）。
export const STAGE2_KEIL_TOOLS = ["keil_status", "keil_build", "keil_read_build_log", "keil_flash"]

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function reject(code: KeilErrorCode, message: string, nextActions: { code: string; label: string; tool?: string | null }[]) {
  return failEnvelope(code, message, { nextActions })
}

/** 校验工具参数；返回错误封套或规范化后的参数。 */
export function validateToolArgs(
  name: string,
  raw: unknown
): { ok: true; args: Record<string, unknown> } | { ok: false; result: KeilResult<unknown> } {
  const spec = toolSpecOf(name)
  if (!spec) {
    return {
      ok: false,
      result: reject("INVALID_PARAM", "未知 Keil 工具：" + name, [
        { code: "list_tools", label: "仅允许使用本轮已装载的 keil_* 白名单工具" }
      ])
    }
  }
  if (raw === undefined || raw === null) raw = {}
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      result: reject("INVALID_PARAM", "工具参数必须是 JSON 对象", [
        { code: "retry", label: "按工具参数结构重新提交" }
      ])
    }
  }
  const args = { ...raw }
  const invalid = (message: string) => ({
    ok: false as const,
    result: reject("INVALID_PARAM", message, [{ code: "retry", label: "核对参数后重试" }])
  })
  switch (name) {
    case "keil_status":
      return Object.keys(args).length ? invalid("keil_status 不接受参数") : { ok: true, args }
    case "keil_read_build_log": {
      for (const key of Object.keys(args)) if (key !== "path") return invalid("未知参数 " + key)
      if (args.path !== undefined && (typeof args.path !== "string" || !args.path.trim() || args.path.length > 512))
        return invalid("path 必须是非空相对路径字符串（可省略以读取最近一次构建日志）")
      return { ok: true, args }
    }
    case "keil_build": {
      for (const key of Object.keys(args)) if (key !== "action") return invalid("未知参数 " + key)
      const action = args.action === undefined ? "build" : args.action
      if (typeof action !== "string" || !BUILD_ACTIONS.has(action))
        return invalid("action 只能是 build / rebuild / clean")
      return { ok: true, args: { action } }
    }
    case "keil_flash":
      return Object.keys(args).length ? invalid("keil_flash 不接受参数") : { ok: true, args }
    case "keil_enter_debug": {
      for (const key of Object.keys(args)) if (key !== "timeout") return invalid("未知参数 " + key)
      if (
        args.timeout !== undefined &&
        (typeof args.timeout !== "number" || !Number.isFinite(args.timeout) || args.timeout < 1 || args.timeout > 60)
      )
        return invalid("timeout 需在 1..60 秒之间")
      return { ok: true, args }
    }
    case "keil_run":
      if (Object.keys(args).some(k => k !== "waitMs") || (args.waitMs !== undefined &&
          (typeof args.waitMs !== "number" || !Number.isSafeInteger(args.waitMs) || args.waitMs < 1 || args.waitMs > 60000)))
        return invalid("waitMs 应为 1..60000 毫秒的整数")
      return { ok: true, args }
    case "keil_exit_debug":
    case "keil_pause":
    case "keil_reset":
    case "keil_list_breakpoints":
    case "keil_read_registers":
      return Object.keys(args).length ? invalid(name + " 不接受参数") : { ok: true, args }
    case "keil_step": {
      for (const key of Object.keys(args)) if (key !== "kind") return invalid("未知参数 " + key)
      const kind = args.kind === undefined ? "instruction" : args.kind
      if (typeof kind !== "string" || !STEP_KINDS.has(kind)) return invalid("kind 只能是 instruction / into / out / hll")
      return { ok: true, args: { kind } }
    }
    case "keil_set_breakpoint": {
      for (const key of Object.keys(args)) if (key !== "location" && key !== "hardware") return invalid("未知参数 " + key)
      if (typeof args.location !== "string" || !BREAKPOINT_LOCATION.test(args.location.trim()))
        return invalid("location 只能是函数名、文件:行（ASCII 标识符）或十六进制地址")
      if (args.hardware !== undefined && typeof args.hardware !== "boolean") return invalid("hardware 必须是布尔值")
      return { ok: true, args: { location: args.location.trim(), hardware: args.hardware === true } }
    }
    case "keil_clear_breakpoint": {
      for (const key of Object.keys(args)) if (key !== "identifier") return invalid("未知参数 " + key)
      const id = args.identifier
      if (typeof id === "number") {
        if (!Number.isSafeInteger(id) || id < 0) return invalid("identifier 必须是非负整数")
        return { ok: true, args: { identifier: id } }
      }
      if (typeof id !== "string" || !CLEAR_IDENTIFIER.test(id.trim()))
        return invalid("identifier 必须是断点编号或十六进制地址")
      return { ok: true, args: { identifier: id.trim() } }
    }
    case "keil_read_variable": {
      for (const key of Object.keys(args)) if (key !== "expression") return invalid("未知参数 " + key)
      if (typeof args.expression !== "string" || args.expression.length > 120 || !isWatch(args.expression))
        return invalid("expression 只能是变量、字段或固定数组下标（只读表达式）")
      return { ok: true, args }
    }
    case "keil_read_memory": {
      for (const key of Object.keys(args)) if (key !== "address" && key !== "length") return invalid("未知参数 " + key)
      const { address, length } = args
      let addr: number
      if (typeof address === "number") addr = address
      else if (typeof address === "string" && HEX_OR_DECIMAL.test(address.trim())) addr = Number(address.trim())
      else return invalid("address 必须是 32 位地址（整数或 0x 十六进制）")
      if (!Number.isSafeInteger(addr) || addr < 0 || addr > 0xffffffff) return invalid("address 超出 0..0xFFFFFFFF")
      if (typeof length !== "number" || !Number.isInteger(length) || length < 1 || length > 65536)
        return invalid("length 需在 1..65536 字节之间")
      if (addr + length - 1 > 0xffffffff) return invalid("读取范围越界")
      return { ok: true, args: { address: addr, length } }
    }
    default:
      return invalid("未支持的 Keil 工具：" + name)
  }
}

/** 只取有限诊断和日志尾部，目标机路径、进程列表及内部字段不进入下一轮。 */
export function clipToolResult(result: KeilResult<unknown>, projectRoot?: string): KeilResult<unknown> {
  const data = isPlainObject(result.data) ? result.data : {}
  const clipped: Record<string, unknown> = {}
  function redact(s: string) {
    const local = projectRoot ? s.replaceAll(projectRoot + "\\", "").replaceAll(projectRoot.replaceAll("\\", "/") + "/", "") : s
    return local.replace(/(?:[A-Za-z]:[\\/]|\\\\)[^\r\n"<>|]*[\\/]/g, "[目录]/")
  }
  for (const [key, value] of Object.entries(data)) {
    if (["diagnostics","issues","log","logTail","instances","root","tool","logFile","outputs","generation","uid","source","config"].includes(key)) continue
    if (/Path$/i.test(key) && typeof value === "string") {
      clipped[key] =
        projectRoot && path.isAbsolute(value) && !path.relative(projectRoot,value).startsWith("..")
          ? path.relative(projectRoot, value).replaceAll("\\", "/")
          : path.basename(value)
      continue
    }
    if (typeof value === "string" && value.length > 4000) {
      clipped[key] = value.slice(-4000)
      continue
    }
    clipped[key] = value
  }
  if (typeof data.bytes === "string" && data.bytes.length > 4000) {
    // 只保留从起始地址开始的完整字节，绝不把尾部数据标为原地址。
    clipped.bytes = data.bytes.slice(0, 4000)
    clipped.requestedLength = data.length
    clipped.length = 2000
    clipped.truncated = true
  }
  const rows = Array.isArray(data.issues) ? data.issues : data.diagnostics
  if (Array.isArray(rows)) {
    clipped.diagnosticCount = rows.length
    clipped.problems = rows.filter(isPlainObject).slice(0, 16).map(d => ({
      file: typeof d.file === "string" ? redact(d.file) : undefined, line: d.line, severity: d.severity,
      message: redact(String(d.message ?? d.text ?? "")).slice(0, 480), code: d.code
    }))
  }
  const log = data.log ?? data.logTail
  if (typeof log === "string") clipped.buildExcerpt = redact(log).slice(-3500)
  if (isPlainObject(data.channel)) clipped.channel = { port: data.channel.port, portListening: data.channel.portListening }
  if (isPlainObject(data.keil)) clipped.keil = { state: data.keil.state, substate: data.keil.substate }
  return {
    ok: result.ok,
    error_code: result.error_code,
    message: redact(result.message),
    next_actions: result.next_actions,
    risk: result.risk,
    state: result.state,
    data: JSON.parse(JSON.stringify(clipped, (_, value) => typeof value === "string" ? redact(value) : value)),
    diagnostics: null
  }
}

export class KeilTools {
  constructor(
    private driver: KeilDriverPort,
    private hooks: {
      store?: Store
      worker?: Worker
      currentProject?: () => Project | undefined
      audit?: (entry: Record<string, unknown>) => void
      log?: (message: string) => void
    } = {}
  ) {}

  /** 当前工程与目标解析出的 Keil 工程路径。 */
  private targetInfo(project: Project) {
    const target = current(project)
    return { target, projectPath: safe(project.root, target.project) }
  }

  private assertSelection(p: Project, signal: AbortSignal) {
    signal.throwIfAborted()
    if (!this.hooks.currentProject) return
    const now = this.hooks.currentProject()
    // 切换后即使再切回同一目标，原选择令牌也已失效。
    if (!now || !sameProject(p, now) || p.active !== now.active || !p.token || p.token !== now.token) {
      revokeHardware(signal)
      throw Error("工作台已切换工程或目标，原任务授权失效，请核对后重新操作")
    }
  }

  async execute(
    name: string,
    rawArgs: Record<string, unknown> | undefined,
    ctx: KeilToolRunContext
  ): Promise<KeilResult<unknown>> {
    const spec = toolSpecOf(name)
    if (!spec || !KEIL_TOOLS.some((row) => row.name === name)) {
      return reject("INVALID_PARAM", "未知 Keil 工具：" + name, [
        { code: "list_tools", label: "仅允许使用本轮已装载的 keil_* 白名单工具" }
      ])
    }
    if (!isToolLoaded(ctx.loaded, name)) {
      return reject("TOOL_NOT_LOADED", `工具 ${name} 未在本轮装载（场景：${ctx.loaded.groups.join("/") || "无"}）`, [
        { code: "reload_tools", label: "切换到包含该工具的场景后再调用" }
      ])
    }
    const parsed = validateToolArgs(name, rawArgs)
    if (!parsed.ok) return parsed.result
    const args = parsed.args
    ctx.signal?.throwIfAborted()
    if ((this.hooks.worker || this.hooks.store) && !this.driver.verifyTarget && name !== "keil_status")
      return failEnvelope("DRIVER_UNAVAILABLE", "当前驱动缺少目标核验能力，无法安全执行")
    const guarded=()=>guardedOperation(name,{args,build:name==="keil_build",
      hardware:spec.risk!=="read_only"&&name!=="keil_build",debug:!["keil_build","keil_status","keil_read_build_log"].includes(name),
      defer:true},()=>this.executeAuthorized(name,args,{...ctx,binding:undefined}))
    if (this.driver.verifyTarget && !["keil_status","keil_read_build_log"].includes(name)) {
      try {
        return await usingResource("Build " + ctx.project.root, ctx.project, guarded)
      } catch (e) {
        if(e instanceof RecoveryRequired)throw e
        ctx.signal?.throwIfAborted()
        return failEnvelope("STATE_CONFLICT", (e as Error).message, { risk: spec.risk })
      }
    }
    return guarded()
  }

  private async executeAuthorized(name: string, args: Record<string, unknown>, ctx: KeilToolRunContext): Promise<KeilResult<unknown>> {
    const spec = toolSpecOf(name)!
    const at = new Date().toISOString()
    let result: KeilResult<unknown>
    try {
      const real = this.driver.verifyTarget && this.driver as TargetPort
      const signal = ctx.signal ?? new AbortController().signal
      this.assertSelection(ctx.project, signal)
      if (spec.risk !== "read_only") {
        const input = { action: spec.action, projectRoot: ctx.project.root, globalMode: ctx.globalMode, taskLimits: ctx.taskLimits }
        const details = { tool: name, risk: spec.risk, project: ctx.project.title, target: current(ctx.project).label,
          summary: name === "keil_build" && args.action === "clean" ?
            "清理该 Keil 工程所有目标的构建输出。" : spec.description, args }
        let decision
        if (real && name !== "keil_build") {
          const { worker, store } = this.hooks
          if (!worker || !store) throw Error("缺少工程校验环境，已阻止硬件操作")
          const access = await hardwareAccess(real, store, worker, ctx.project, signal, input, !!ctx.signal, details)
          decision = access.decision
          ctx.binding = access.binding
        } else {
          decision = await ensureAllowed(input, details)
        }
        this.hooks.audit?.({
          at,
          tool: name,
          action: spec.action,
          decision: decision.decision.decision,
          source: decision.decision.source,
          allowed: decision.allowed,
          confirmed: decision.confirmed
        })
        if (!decision.allowed) {
          const denied = decision.decision.decision === "deny"
          result = failEnvelope(
            denied ? "PERMISSION_DENIED" : "CANCELLED",
            denied ? "权限拒绝：" + decision.decision.reason : "用户取消或未配置确认处理器",
            {
              risk: spec.risk,
              nextActions: [
                { code: "permissions", label: "在权限设置或项目规则文件中调整 " + spec.action, tool: "permissions" }
              ]
            }
          )
          this.hooks.log?.(`${name} 未执行：${decision.decision.reason}`)
          this.hooks.audit?.({ at, tool: name, executed: false })
          return result
        }
      } else if (real && name !== "keil_status" && name !== "keil_read_build_log") {
        await checkedTarget(real, ctx.project, signal)
      }
      this.assertSelection(ctx.project, signal)
      await dispatchCore()
      this.assertSelection(ctx.project, signal)
      result = await this.runDriver(name, args, ctx)
      if (!result.ok && ["STATE_CONFLICT","DRIVER_UNAVAILABLE","CANCELLED"].includes(result.error_code || "")) revokeHardware(signal)
    } catch (error) {
      if (ctx.signal) revokeHardware(ctx.signal)
      ctx.signal?.throwIfAborted()
      result = failEnvelope("INTERNAL_ERROR", "工具执行异常：" + (error as Error).message)
    }
    this.hooks.log?.(
      `${name} ${result.ok ? "完成" : "失败(" + (result.error_code || "UNKNOWN") + ")"} · 状态 ${result.state}`
    )
    this.hooks.audit?.({
      at,
      tool: name,
      ok: result.ok,
      error_code: result.error_code,
      risk: result.risk,
      state: result.state,
      elapsedMs: Date.now() - new Date(at).getTime()
    })
    return result
  }

  private async runDriver(
    name: string,
    args: Record<string, unknown>,
    ctx: KeilToolRunContext
  ): Promise<KeilResult<unknown>> {
    if (name === "keil_status") return this.driver.status(ctx.signal)
    if (name === "keil_read_build_log") {
      if (this.hooks.store) {
        const data = currentBuildLog(ctx.project, this.hooks.store.lastBuild(ctx.project), args.path)
        return okEnvelope(data, "read_only", "ready")
      }
      let logPath: string | undefined
      if (typeof args.path === "string") {
        // 模型侧只允许工程内相对路径，不能读取任意磁盘文件。
        try {
          logPath = safe(ctx.project.root, args.path)
        } catch {
          return reject("INVALID_PARAM", "构建日志路径必须位于工程目录内", [
            { code: "fix_path", label: "省略 path 以读取最近一次构建日志" }
          ])
        }
      }
      return this.driver.readBuildLog(logPath, ctx.signal)
    }
    if (name === "keil_build") {
      if (this.driver.verifyTarget) {
        const { worker, store } = this.hooks
        if (!worker || !store) throw Error("缺少构建校验环境")
        const p = ctx.project, signal = ctx.signal ?? new AbortController().signal
        const trustedKey = await buildKey(worker, p, signal)
        const record = await buildProduct({ p, worker, signal, trustedKey, dir: store.folder(p),
          driver: this.driver, emit: line => this.hooks.log?.(line), previous: store.lastBuild(p) },
          store, args.action as "build" | "rebuild" | "clean")
        return record.passed ? okEnvelope(record, "project_write", "ready") :
          failEnvelope("UV4_BUILD_FAILED", "构建未通过，请根据本次诊断检查源码", { data: record, risk: "project_write" })
      }
      const { target, projectPath } = this.targetInfo(ctx.project)
      return this.driver.build(
        {
          project: projectPath,
          target: target.name,
          action: (args.action as "build" | "rebuild" | "clean") || "build",
          timeout: 900
        },
        ctx.signal
      )
    }
    if (name === "keil_flash") {
      const { target, projectPath } = this.targetInfo(ctx.project)
      const logPath=this.hooks.store?path.join(ensure(path.join(this.hooks.store.folder(ctx.project),"logs")),randomUUID()+".uv4"):undefined
      return this.driver.flash({ project: projectPath, target: target.name, timeout: 180,...(logPath?{logPath}:{}) }, ctx.signal)
    }
    // 调试工具（阶段 3）：所有状态守卫与只读/写约束由 sidecar 状态机与驱动方法执行。
    switch (name) {
      case "keil_enter_debug":
        return this.driver.enterDebug(typeof args.timeout === "number" ? args.timeout : undefined, ctx.signal, ctx.binding)
      case "keil_exit_debug":
        return this.driver.exitDebug(ctx.signal)
      case "keil_run": {
        if (args.waitMs !== undefined && !this.driver.waitForStop)
          return failEnvelope("DRIVER_UNAVAILABLE", "驱动无法等待停止，不启动运行")
        const running = await this.driver.run(ctx.signal)
        if (!running.ok || typeof args.waitMs !== "number") return running
        return this.driver.waitForStop!(args.waitMs, ctx.signal)
      }
      case "keil_pause":
        return this.driver.pause(ctx.signal)
      case "keil_reset":
        return this.driver.resetTarget(ctx.signal)
      case "keil_step":
        return this.driver.step((args.kind as "instruction" | "into" | "out" | "hll") || "instruction", ctx.signal)
      case "keil_set_breakpoint":
        return this.driver.setBreakpoint(String(args.location), args.hardware === true, ctx.signal)
      case "keil_clear_breakpoint":
        return this.driver.clearBreakpoint(args.identifier as string | number, ctx.signal)
      case "keil_list_breakpoints":
        return this.driver.listBreakpoints(ctx.signal)
      case "keil_read_variable":
        return this.driver.readVariable(String(args.expression), ctx.signal)
      case "keil_read_registers":
        return this.driver.readRegisters(ctx.signal)
      case "keil_read_memory":
        return this.driver.readMemory(args.address as string | number, Number(args.length), ctx.signal)
    }
    return reject("INVALID_PARAM", "未支持的 Keil 工具：" + name, [
      { code: "reload_tools", label: "仅支持白名单中的 keil_* 工具" }
    ])
  }
}

/** 组合主进程直接调用（workspace IPC）与 A宝 的公共校验：只读工具始终放行。 */
export function stage2Loaded(loaded: LoadedTools, names: string[]): LoadedTools {
  const tools = loaded.tools.filter((tool) => names.includes(tool.name))
  return { ...loaded, tools, prompt: tools.map((tool) => `- ${tool.name}：${tool.description}`).join("\n") }
}
