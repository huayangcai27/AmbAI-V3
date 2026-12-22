/**
 * Keil 驱动 sidecar 客户端（阶段 2）：spawn 常驻 Python 进程，stdio JSON Lines 通信。
 * 统一返回封套（§6.4）：传输层错误（超时/崩溃/协议不符）也归一成同一封套。
 */

import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { stopChild } from "./tools"
import { checkDriverDispatch,markUncertain } from "./coreRuntime"
import {
  DRIVER_PROTOCOL_VERSION,
  isValidKeilEnvelope,
  type KeilBreakpoint,
  type KeilBuildData,
  type KeilErrorCode,
  type KeilResult,
  type KeilState,
  type KeilStatusData,
  type NextAction
} from "../shared/keilDriver"
import type { RiskLevel } from "../shared/permissions"

export interface KeilDriverOptions {
  /** 应用根目录（services/keil_driver/main.py 所在工程根）。 */
  base: string
  /** 每次启动时读取当前配置的 Python 与 UV4 路径（设置变更后调用 reset() 生效）。 */
  resolvePython: () => string
  resolveUv4: () => string
  defaultTimeoutMs?: number
  maxRestarts?: number
}

interface Pending {
  method: string
  detached: boolean
  resolve: (value: KeilResult<unknown>) => void
  timer: NodeJS.Timeout
}

export type KeilBinding = { project: string; target: string; connectionId?: string }
export type VerifiedTarget = KeilBinding & { connectionId: string }
export type StopEvidence = { pc: string; registers: { name: string; value: string }[] }

const PROTOCOL_METHODS = new Set([
  "startup",
  "status",
  "connect",
  "projectTree",
  "build",
  "flash",
  "readBuildLog",
  "enterDebug",
  "exitDebug",
  "run",
  "pause",
  "reset",
  "step",
  "setBreakpoint",
  "clearBreakpoint",
  "listBreakpoints",
  "readVariable",
  "readRegisters",
  "readMemory",
  "cancel",
  "shutdown"
])

export function failEnvelope<T = unknown>(
  errorCode: KeilErrorCode,
  message: string,
  options: {
    risk?: RiskLevel
    state?: KeilState
    nextActions?: NextAction[]
    data?: T
    diagnostics?: Record<string, unknown> | null
  } = {}
): KeilResult<T> {
  const risk = options.risk ?? "read_only"
  const state = options.state ?? "error"
  let nextActions = options.nextActions ?? []
  if (nextActions.length === 0 && errorCode === "DRIVER_UNAVAILABLE") {
    nextActions = [
      { code: "check_python", label: "检查 Python 与 services/keil_driver 是否完整", tool: "settings" },
      { code: "retry", label: "重试后仍失败请重启 AmbAI" }
    ]
  }
  if (nextActions.length === 0 && errorCode === "DRIVER_PROTOCOL_MISMATCH") {
    nextActions = [{ code: "update_driver", label: "驱动与主程序版本不一致，请更新到同一版本" }]
  }
  if (nextActions.length === 0 && (errorCode === "UV4_TIMEOUT" || errorCode === "CANCELLED")) {
    nextActions = [{ code: "retry", label: "确认 Keil 无模态弹窗后重试", tool: "keil_status" }]
  }
  return {
    ok: false,
    error_code: errorCode,
    message,
    next_actions: nextActions,
    risk,
    state,
    data: (options.data ?? {}) as T,
    diagnostics: options.diagnostics ?? null
  }
}

export function okEnvelope<T>(data: T, risk: RiskLevel = "read_only", state: KeilState = "ready"): KeilResult<T> {
  return { ok: true, error_code: null, message: "", next_actions: [], risk, state, data, diagnostics: null }
}

/** UV4 退出码映射：0/1 成功、2 错误、>=3 不完整、-1 超时。 */
export function uv4ExitOutcome(
  kind: "build" | "flash",
  exitCode: number,
  timedOut: boolean
): { passed: boolean; error_code: "UV4_TIMEOUT" | "UV4_BUILD_FAILED" | "UV4_FLASH_FAILED" | null } {
  if (timedOut || exitCode === -1) return { passed: false, error_code: "UV4_TIMEOUT" }
  if (exitCode === 0 || exitCode === 1) return { passed: true, error_code: null }
  return { passed: false, error_code: kind === "build" ? "UV4_BUILD_FAILED" : "UV4_FLASH_FAILED" }
}

const DIAG_PATTERNS: RegExp[] = [
  /^(?<file>.+?)\((?<line>\d+)\):\s*(?<severity>error|warning|note)\s*:\s*(?<code>#\d+-[A-Z]:)?\s*(?<message>.*)$/i,
  /^(?<file>.+?):(?<line>\d+):(?<column>\d+):\s*(?<severity>error|warning|note):\s*(?<message>.*)$/i
]

/** 解析 armcc / armclang 日志诊断（与 sidecar builder.parse_diagnostics 同构）。 */
export function parseKeilDiagnostics(logText: string): {
  severity: "error" | "warning" | "note"
  file: string
  line: number
  column?: number
  code?: string
  message: string
}[] {
  const rows: {
    severity: "error" | "warning" | "note"
    file: string
    line: number
    column?: number
    code?: string
    message: string
  }[] = []
  for (const raw of logText.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    for (const pattern of DIAG_PATTERNS) {
      const match = pattern.exec(line)
      if (!match?.groups) continue
      const severity = match.groups.severity.toLowerCase() as "error" | "warning" | "note"
      const row: (typeof rows)[number] = {
        severity,
        file: match.groups.file.trim(),
        line: Number(match.groups.line),
        message: match.groups.message.trim()
      }
      if (match.groups.column) row.column = Number(match.groups.column)
      if (match.groups.code) row.code = match.groups.code.replace(/:$/, "")
      rows.push(row)
      break
    }
  }
  return rows
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

/** 裁剪 sidecar 响应：去掉 id 并校验封套；非法响应归为 DRIVER_PROTOCOL_MISMATCH。 */
export function normalizeDriverResponse(raw: unknown): KeilResult<unknown> {
  if (!isPlainObject(raw)) {
    return failEnvelope("DRIVER_PROTOCOL_MISMATCH", "驱动响应不是 JSON 对象")
  }
  const { id: _id, ...rest } = raw
  const value = rest as unknown as KeilResult<unknown>
  if (
    typeof value.ok !== "boolean" ||
    !Array.isArray(value.next_actions) ||
    typeof value.message !== "string" ||
    !isPlainObject(value.data) ||
    typeof value.risk !== "string" ||
    typeof value.state !== "string" ||
    !(value.error_code === null || typeof value.error_code === "string")
  ) {
    return failEnvelope("DRIVER_PROTOCOL_MISMATCH", "驱动响应封套字段不完整")
  }
  if (!isValidKeilEnvelope(value)) {
    return failEnvelope("DRIVER_PROTOCOL_MISMATCH", "驱动响应不符合统一封套契约", {
      state: "error",
      diagnostics: { received: { ok: value.ok, error_code: value.error_code } }
    })
  }
  return value
}

export class KeilDriverClient {
  private child: ChildProcess | null = null
  private pending = new Map<number, Pending>()
  private nextId = 1
  private buffer = ""
  private stderrTail = ""
  private starting: Promise<KeilResult<unknown>> | null = null
  private consecutiveFailures = 0
  private disposed = false
  private listeners = new Map<string, Set<(payload: unknown) => void>>()

  constructor(private options: KeilDriverOptions) {}

  /** 订阅 sidecar 异步事件（无 id 的 `{event, payload}` 行）；返回取消订阅函数。 */
  on(event: string, listener: (payload: unknown) => void): () => void {
    let set = this.listeners.get(event)
    if (!set) this.listeners.set(event, (set = new Set()))
    set.add(listener)
    return () => set?.delete(listener)
  }

  /** 设置变更（uv4/python 路径）后调用，使下一次请求按新配置重启 sidecar。 */
  reset(): void {
    this.killChild("配置已更新，驱动将重启")
  }

  dispose(): void {
    this.disposed = true
    if (this.child) {
      try {
        this.child.stdin?.write(JSON.stringify({ id: this.nextId++, method: "shutdown", params: {} }) + "\n")
      } catch {
        // 子进程已退出时忽略
      }
    }
    this.killChild("驱动已关闭")
    this.child = null
    this.starting = null
  }

  private scriptPath(): string {
    return path.join(this.options.base, "services", "keil_driver", "main.py")
  }

  private safeEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {
      USERPROFILE: os.homedir(),
      PYTHONIOENCODING: "utf-8",
      AMBIA_UV4_PATH: this.options.resolveUv4() || ""
    }
    for (const key of ["SystemRoot", "WINDIR", "LOCALAPPDATA", "APPDATA", "TEMP", "TMP", "PATH", "PATHEXT"]) {
      if (process.env[key]) env[key] = process.env[key]
    }
    return env
  }

  private killChild(reason: string): void {
    const child = this.child
    this.child = null
    this.buffer = ""
    for (const item of this.pending.values()) {
      item.resolve(
        failEnvelope("DRIVER_UNAVAILABLE", reason, { state: "error", diagnostics: { reason } })
      )
    }
    if (child) stopChild(child)
  }

  private spawnChild(): KeilResult<unknown> | null {
    if (this.disposed) return failEnvelope("CANCELLED", "驱动已关闭")
    if (this.consecutiveFailures > (this.options.maxRestarts ?? 2)) {
      return failEnvelope("DRIVER_UNAVAILABLE", "Keil 驱动多次启动失败，请检查 Python 安装与安装包完整性")
    }
    const script = this.scriptPath()
    if (!fs.existsSync(script)) {
      this.consecutiveFailures++
      return failEnvelope("DRIVER_UNAVAILABLE", "缺少 Keil 驱动脚本：" + script)
    }
    const python = this.options.resolvePython()
    if (!python || !path.isAbsolute(python) || !fs.existsSync(python)) {
      this.consecutiveFailures++
      return failEnvelope("DRIVER_UNAVAILABLE", "未找到 Python 3.12+，请在设置中心配置")
    }
    this.stderrTail = ""
    this.buffer = ""
    let child: ChildProcess
    try {
      child = spawn(python, ["-I", "-B", "-X", "utf8", script], {
        cwd: path.join(this.options.base, "services"),
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: this.safeEnv()
      })
    } catch (error) {
      this.consecutiveFailures++
      return failEnvelope("DRIVER_UNAVAILABLE", "无法启动 Keil 驱动：" + (error as Error).message)
    }
    this.child = child
    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", (chunk: string) => { if (this.child === child) this.onData(chunk) })
    child.stdin?.on("error", (error) => {
      if (this.child === child) this.killChild("Keil 驱动输入已关闭：" + error.message)
    })
    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-8192)
    })
    child.on("error", (error) => {
      if (this.child === child) this.killChild("Keil 驱动进程错误：" + error.message)
    })
    child.on("close", (code) => {
      if (this.child === child) this.killChild("Keil 驱动进程已退出（" + code + "）")
    })
    return null
  }

  private onData(chunk: string): void {
    this.buffer += chunk
    if (this.buffer.length > 4 * 1024 * 1024) {
      this.killChild("Keil 驱动输出过大")
      return
    }
    const lines = this.buffer.split(/\r?\n/)
    this.buffer = lines.pop() ?? ""
    for (const line of lines) {
      if (!line.trim()) continue
      let message: unknown
      try {
        message = JSON.parse(line)
      } catch {
        continue
      }
      if (!isPlainObject(message)) continue
      const id = message.id
      if (typeof id !== "number") {
        // 异步事件流（如状态/调试事件）：不影响请求-响应关联。
        if (typeof message.event === "string") {
          for (const listener of this.listeners.get(message.event) ?? []) {
            try {
              listener(message.payload)
            } catch {
              // 单个监听器异常不影响后续事件
            }
          }
        }
        continue
      }
      const item = this.pending.get(id)
      if (!item) continue
      // 只能由 settle 清理 pending，否则它会误认为请求已结束，悬挂调用方。
      this.consecutiveFailures = 0
      item.resolve(normalizeDriverResponse(message))
    }
  }

  private advertised=new Set<string>()
  async discover(){
    const error=await this.ensureStarted()
    if(error)throw Error(error.message)
    return new Set(this.advertised)
  }
  private async ensureStarted(): Promise<KeilResult<unknown> | null> {
    if (this.starting) {
      const started = await this.starting
      return started.ok ? null : started
    }
    if (this.child && this.child.exitCode === null && !this.child.killed) return null
    const failure = this.spawnChild()
    if (failure) return failure
    this.starting = this.request("startup", {}, { timeoutMs: 15000 }).then((result) => {
      this.starting = null
      if (!result.ok) {
        if (this.child) this.killChild("驱动握手失败")
        return result
      }
      const data = result.data as { protocol?: unknown; methods?:unknown }
      if (data?.protocol !== DRIVER_PROTOCOL_VERSION) {
        this.killChild("驱动协议版本不一致")
        return failEnvelope("DRIVER_PROTOCOL_MISMATCH",
          `驱动协议版本 ${String(data?.protocol)} 与主程序 ${DRIVER_PROTOCOL_VERSION} 不一致`)
      }
      this.advertised=Array.isArray(data.methods)?new Set(data.methods.filter(m=>typeof m==="string")):new Set()
      return result
    })
    const started = await this.starting
    return started.ok ? null : started
  }

  hasUnfinishedCommand(){return [...this.pending.values()].some(item=>item.detached||item.method!=="status")}
  /** 发送一条 JSON Lines 请求并等待对应 id 的响应（统一封套，永不 reject）。 */
  async request(
    method: string,
    params: Record<string, unknown> = {},
    options: { timeoutMs?: number; risk?: RiskLevel; signal?: AbortSignal } = {}
  ): Promise<KeilResult<unknown>> {
    if (!PROTOCOL_METHODS.has(method)) {
      return failEnvelope("INVALID_PARAM", "主进程拒绝未知驱动方法：" + method)
    }
    if (options.signal?.aborted) {
      return failEnvelope("CANCELLED", "操作已取消", { risk: options.risk })
    }
    if (method !== "startup" && method !== "shutdown") {
      const ready = await this.ensureStarted()
      if (ready) return ready
    } else if (method === "startup") {
      if (!this.child || this.child.exitCode !== null) {
        const failure = this.spawnChild()
        if (failure) return failure
      }
    }
    const child = this.child
    if (options.signal?.aborted) return failEnvelope("CANCELLED", "操作已取消", { risk: options.risk })
    if (!child || child.exitCode !== null) {
      return failEnvelope("DRIVER_UNAVAILABLE", "Keil 驱动进程不可用")
    }
    // Python 串行处理，不能把操作排到尚未确认结束的命令后面，否则取消后仍可能写板。
    if ([...this.pending.values()].some(item => item.detached || method !== "status" || item.method !== "status")) {
      return failEnvelope("STATE_CONFLICT", "上一条 Keil 命令尚未完成，请稍后刷新状态。", { risk: options.risk })
    }
    const id = this.nextId++
    const timeoutMs = options.timeoutMs ?? this.options.defaultTimeoutMs ?? 60000
    try{checkDriverDispatch(method)}catch(e){return failEnvelope("PERMISSION_DENIED",(e as Error).message)}
    const result=await new Promise<KeilResult<unknown>>((resolve) => {
      const settle = (value: KeilResult<unknown>) => {
        const item = this.pending.get(id)
        if (!item) return
        this.pending.delete(id)
        clearTimeout(item.timer)
        options.signal?.removeEventListener("abort", onAbort)
        resolve(value)
      }
      const onAbort = () => {
        // 已写入的请求可能已被 Keil 接受。不能把停止等待说成目标已停止。
        const item = this.pending.get(id)
        if (!item) return
        item.detached = true
        resolve(failEnvelope("CANCELLED", "已停止等待，已发出的操作可能仍在执行，请核实 Keil 状态。", { risk: options.risk }))
      }
      const timer = setTimeout(() => {
        settle(
          failEnvelope("UV4_TIMEOUT", `驱动请求超时（${method}，${Math.round(timeoutMs / 1000)}s）`, {
            risk: options.risk,
            diagnostics: { method, stderrTail: this.stderrTail }
          })
        )
        if (this.child === child) this.killChild("驱动超时，连接已失效，请核实 Keil 当前状态")
      }, timeoutMs)
      this.pending.set(id, { method, detached: false, resolve: settle, timer })
      options.signal?.addEventListener("abort", onAbort, { once: true })
      try {
        child.stdin?.write(JSON.stringify({ id, method, params }) + "\n")
      } catch (error) {
        settle(
          failEnvelope("DRIVER_UNAVAILABLE", "写入驱动失败：" + (error as Error).message, {
            diagnostics: { method, stderrTail: this.stderrTail }
          })
        )
      }
    })
    // 上层构建器会把错误归并为编译失败，先保留失联事实，不能提前释放写锁。
    if(!result.ok&&(/TIMEOUT|LOST|DRIVER_UNAVAILABLE|PARSE_FAILED|CANCELLED/.test(result.error_code??"")||
      (result.data as {timedOut?:boolean})?.timedOut))markUncertain()
    return result
  }

  // ---- 类型化封装（阶段 2 使用 status/build/flash/readBuildLog/projectTree） ----

  async status(signal?: AbortSignal): Promise<KeilResult<KeilStatusData>> {
    return (await this.request("status", {}, { signal, timeoutMs: 15000 })) as KeilResult<KeilStatusData>
  }

  async connect(host?: string, port?: number, signal?: AbortSignal): Promise<KeilResult<unknown>> {
    return this.request("connect", { ...(host ? { host } : {}), ...(port ? { port } : {}) }, { signal, timeoutMs: 15000 })
  }

  async projectTree(project: string, signal?: AbortSignal, target?: string): Promise<KeilResult<Record<string, unknown>>> {
    return (await this.request("projectTree", { path: project, target }, { signal, timeoutMs: 15000 })) as KeilResult<
      Record<string, unknown>
    >
  }

  /** 绑定前只查当前会话，不打开工程、不切换目标。连接标识不能代替设备身份。 */
  async verifyTarget(binding: KeilBinding, signal?: AbortSignal): Promise<KeilResult<VerifiedTarget>> {
    const result = await this.request("connect", { ...binding }, { signal, timeoutMs: 20000 })
    if (result.ok && (!isPlainObject(result.data) || result.data.project !== binding.project ||
        result.data.target !== binding.target || typeof result.data.connectionId !== "string" ||
        !result.data.connectionId || (binding.connectionId && result.data.connectionId !== binding.connectionId))) {
      return failEnvelope("STATE_CONFLICT", "Keil 未确认当前工程、目标和连接，请重新核对。")
    }
    return result as KeilResult<VerifiedTarget>
  }

  async build(
    params: {
      project: string
      target: string
      action?: "build" | "rebuild" | "clean" | "clean_rebuild"
      timeout?: number
      logPath?: string
    },
    signal?: AbortSignal
  ): Promise<KeilResult<KeilBuildData>> {
    const seconds = Math.max(1, Math.round(params.timeout ?? 900))
    return (await this.request(
      "build",
      {
        project: params.project,
        target: params.target,
        action: params.action ?? "build",
        timeout: seconds,
        ...(params.logPath ? { logPath: params.logPath } : {})
      },
      { signal, timeoutMs: (seconds + 30) * 1000, risk: "project_write" }
    )) as KeilResult<KeilBuildData>
  }

  async flash(
    params: { project: string; target: string; timeout?: number; logPath?: string },
    signal?: AbortSignal
  ): Promise<KeilResult<KeilBuildData>> {
    const seconds = Math.max(1, Math.round(params.timeout ?? 180))
    return (await this.request(
      "flash",
      {
        project: params.project,
        target: params.target,
        timeout: seconds,
        ...(params.logPath ? { logPath: params.logPath } : {})
      },
      { signal, timeoutMs: (seconds + 30) * 1000, risk: "hardware_write" }
    )) as KeilResult<KeilBuildData>
  }

  async readBuildLog(
    logPath?: string,
    signal?: AbortSignal
  ): Promise<KeilResult<{ path: string; text: string; diagnostics: unknown[] }>> {
    return (await this.request(
      "readBuildLog",
      logPath ? { path: logPath } : {},
      { signal, timeoutMs: 15000 }
    )) as KeilResult<{ path: string; text: string; diagnostics: unknown[] }>
  }

  // ---- 调试（阶段 3 工具与面板接入；此处提供统一封套入口） ----

  async enterDebug(timeoutSeconds?: number, signal?: AbortSignal, binding?: KeilBinding): Promise<KeilResult<unknown>> {
    if (!binding) return failEnvelope("INVALID_PARAM", "进入调试需要明确工程与目标", { risk: "hardware_write" })
    const gate = await this.verifyTarget(binding, signal)
    if (!gate.ok) return gate
    const seconds = timeoutSeconds ?? 6
    return this.request(
      "enterDebug",
      { timeout: seconds, project: binding.project, target: binding.target, connectionId: gate.data.connectionId },
      { signal, timeoutMs: (seconds + 45) * 1000, risk: "hardware_write" }
    )
  }

  async exitDebug(signal?: AbortSignal): Promise<KeilResult<unknown>> {
    return this.request("exitDebug", {}, { signal, risk: "debug_control" })
  }

  async run(signal?: AbortSignal): Promise<KeilResult<unknown>> {
    return this.request("run", {}, { signal, risk: "debug_control" })
  }

  async pause(signal?: AbortSignal): Promise<KeilResult<unknown>> {
    return this.request("pause", {}, { signal, risk: "debug_control" })
  }

  /** 刚暂停时可能混入上次读数。PC 和可用的 LR/SP 连续两次一致且复核仍暂停才交付。 */
  async waitForStop(timeoutMs: number, signal?: AbortSignal): Promise<KeilResult<StopEvidence>> {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 120000)
      return failEnvelope("INVALID_PARAM", "等待时间必须在 1 到 120000 毫秒之间")
    const deadline = AbortSignal.timeout(Math.ceil(timeoutMs))
    const watch = signal ? AbortSignal.any([signal, deadline]) : deadline
    let previous = ""
    while (!watch.aborted) {
      const status = await this.status(watch)
      if (watch.aborted) break
      if (!status.ok) return status as unknown as KeilResult<StopEvidence>
      if (status.data.keil.state !== "debugging")
        return failEnvelope("STATE_CONFLICT", "调试会话已结束或连接已失效，未确认断点命中。")
      if (status.data.keil.substate === "paused") {
        const reading = await this.readRegisters(watch)
        if (watch.aborted) break
        if (!reading.ok) return reading as KeilResult<StopEvidence>
        const registers = (reading.data as StopEvidence).registers
        const pc = registers?.find((r) => /^(PC|R15)$/i.test(r.name))?.value
        if (!pc || !/^(0x[0-9a-f]+|\d+)$/i.test(pc) || Number(pc) < 2 || Number(pc) > 0xffffffff)
          return failEnvelope("PARSE_FAILED", "未取得可信的程序计数器，无法确认当前停止位置。")
        const signature = JSON.stringify(registers)
        if (signature === previous) {
          const confirmed = await this.status(watch)
          if (watch.aborted) break
          if (!confirmed.ok) return confirmed as unknown as KeilResult<StopEvidence>
          if (confirmed.data.keil.state === "debugging" && confirmed.data.keil.substate === "paused")
            return okEnvelope({ pc, registers }, "read_only", "debugging")
          previous = ""
        } else previous = signature
      } else previous = ""
      await delay(100, undefined, { signal: watch }).catch(() => undefined)
    }
    if (signal?.aborted) return failEnvelope("CANCELLED", "已取消采集，目标可能仍在运行。")
    return failEnvelope("UVSOCK_TIMEOUT", "等待目标稳定暂停超时，未确认断点命中。", {
      state: "debugging", nextActions: [{ code: "check_status", label: "核对调试状态和断点位置", tool: "keil_status" }]
    })
  }

  async resetTarget(signal?: AbortSignal): Promise<KeilResult<unknown>> {
    return this.request("reset", {}, { signal, risk: "debug_control" })
  }

  async step(kind: "instruction" | "into" | "out" | "hll" = "instruction", signal?: AbortSignal): Promise<KeilResult<unknown>> {
    return this.request("step", { kind }, { signal, risk: "debug_control" })
  }

  async setBreakpoint(location: string, hardware = false, signal?: AbortSignal): Promise<KeilResult<{ breakpoint: KeilBreakpoint }>> {
    return (await this.request("setBreakpoint", { location, hardware }, { signal, risk: "debug_control" })) as KeilResult<{
      breakpoint: KeilBreakpoint
    }>
  }

  async clearBreakpoint(identifier: string | number, signal?: AbortSignal): Promise<KeilResult<unknown>> {
    return this.request("clearBreakpoint", { identifier }, { signal, risk: "debug_control" })
  }

  async listBreakpoints(signal?: AbortSignal): Promise<KeilResult<{ breakpoints: KeilBreakpoint[] }>> {
    return (await this.request("listBreakpoints", {}, { signal })) as KeilResult<{ breakpoints: KeilBreakpoint[] }>
  }

  async readVariable(expression: string, signal?: AbortSignal): Promise<KeilResult<unknown>> {
    return this.request("readVariable", { expression }, { signal })
  }

  async readRegisters(signal?: AbortSignal): Promise<KeilResult<unknown>> {
    return this.request("readRegisters", {}, { signal })
  }

  async readMemory(address: string | number, length: number, signal?: AbortSignal): Promise<KeilResult<unknown>> {
    return this.request("readMemory", { address, length }, { signal })
  }
}

/** 便于测试与调用方的轻量端口：build.ts 仅依赖此接口。 */
export interface KeilBuildPort {
  build(
    params: { project: string; target: string; action?: "build" | "rebuild" | "clean" | "clean_rebuild"; timeout?: number; logPath?: string },
    signal?: AbortSignal
  ): Promise<KeilResult<KeilBuildData>>
  flash(
    params: { project: string; target: string; timeout?: number; logPath?: string },
    signal?: AbortSignal
  ): Promise<KeilResult<KeilBuildData>>
}
