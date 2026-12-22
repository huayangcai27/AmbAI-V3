import { useEffect, useState } from "react"
import { get, invoke, target, useIDE } from "../store"
import type { KeilResult, KeilState, KeilStatusData, NextAction } from "../../shared/keilDriver"
import type { PermissionPolicyView, RiskLevel } from "../../shared/permissions"
import { debugControlDisabled, type KeilDebugStatus } from "../../shared/keilDebug"
import { openTool } from "./session"
import { toolItems } from "./toolItems"
import "./keil-panels.css"

const STATE_LABELS: Record<string, string> = {
  disconnected: "未连接",
  ready: "已连接",
  building: "编译中",
  flashing: "烧录中",
  entering: "进入调试中",
  debugging: "调试中",
  exiting: "退出调试中",
  error: "异常"
}

const RISK_LABELS: Record<RiskLevel, string> = {
  read_only: "只读",
  project_write: "工程写入",
  project_admin: "工程管理",
  debug_control: "调试控制",
  hardware_write: "硬件写入",
  release: "发布"
}

const MODE_LABELS: Record<string, string> = { ask: "Ask（每次确认）", auto: "自动", full: "完全访问" }

// 面板导航类 next_actions 只跳转安全入口，不自动执行写/硬件动作。
const PANEL_FOR_TOOL: Record<string, string> = {
  keil_read_build_log: "build",
  keil_build_log: "build",
  settings: "settings",
  read_log: "build",
  keil_debug: "debug"
}

type Status = KeilResult<KeilStatusData>

function failed(message: string, risk: RiskLevel): KeilResult<unknown> {
  return {
    ok: false,
    error_code: "INTERNAL_ERROR",
    message,
    next_actions: [],
    risk,
    state: "error",
    data: {},
    diagnostics: null
  }
}

/**
 * Keil 操作工具条（阶段 4 去 IDE 化）：连接状态灯、只读目标、编译/重建/清理/烧录/进入与退出调试。
 * 所有副作用动作都经主进程 permissions.decide/ensureAllowed 判定并在此展示封套结果，不提供绕过入口。
 */
export function KeilBar() {
  const p = useIDE((s) => s.p)
  const [status, setStatus] = useState<Status>()
  const [policy, setPolicy] = useState<PermissionPolicyView>()
  const [result, setResult] = useState<KeilResult<unknown>>()
  const [busy, setBusy] = useState("")
  const [expanded, setExpanded] = useState(false)
  const [error, setError] = useState("")
  const token = p?.token || ""
  const activeTarget = target(p)

  async function refresh() {
    if (!p) return
    try {
      const [nextStatus, nextPolicy] = await Promise.all([
        invoke("keilStatus", {}, token),
        invoke("permissionRules", {}, token)
      ])
      if (get().p?.token !== token) return
      setStatus(nextStatus)
      setPolicy(nextPolicy)
      setError("")
      if (nextStatus.ok)
        window.dispatchEvent(new CustomEvent("ambai:keil-status", { detail: { token, status: nextStatus.data.keil } }))
    } catch (cause) {
      if (get().p?.token !== token) return
      setStatus(undefined)
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  useEffect(() => {
    setStatus(undefined)
    setPolicy(undefined)
    setExpanded(false)
    setResult(undefined)
    setBusy("")
    setError("")
    void refresh()
    const onPermissions = () => void refresh()
    window.addEventListener("ambai:permissions", onPermissions)
    window.addEventListener("ambai:keil-state", onPermissions)
    return () => {
      window.removeEventListener("ambai:permissions", onPermissions)
      window.removeEventListener("ambai:keil-state", onPermissions)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  if (!p || !activeTarget) return null

  const keil = status?.ok ? status.data?.keil : undefined
  const state: KeilState | string = keil?.state ?? "disconnected"
  const substate = keil?.substate ?? null
  const displayState = !status ? "等待读取状态" : !status.ok ? "状态读取失败" :
    state === "debugging" && substate ? (substate === "paused" ? "调试中 · 已暂停" : "调试中 · 运行") : STATE_LABELS[state] || state
  const guardStatus: KeilDebugStatus = { state, substate }
  const transitional = ["building", "flashing", "entering", "debugging", "exiting"].includes(state)
  const disabled = !!busy || !status?.ok || transitional
  const channel = status?.ok ? status.data?.channel : undefined
  const mode = policy?.effectiveMode ?? "ask"

  async function run(label: string, risk: RiskLevel, call: () => Promise<KeilResult<unknown>>) {
    if (busy) return
    setBusy(label)
    setResult(undefined)
    try {
      const value = await call()
      if (get().p?.token === token) setResult(value)
    } catch (cause) {
      if (get().p?.token === token) setResult(failed(cause instanceof Error ? cause.message : String(cause), risk))
    } finally {
      if (get().p?.token === token) {
        setBusy("")
        void refresh()
      }
    }
  }

  function build(action: "build" | "rebuild" | "clean") {
    void run(action, "project_write", () => invoke("keilBuild", { action }, token))
  }

  function flash() {
    void run("flash", "hardware_write", () => invoke("keilFlash", {}, token))
  }

  function debug(command: "enter" | "exit") {
    void run(command, command === "enter" ? "hardware_write" : "debug_control", () =>
      invoke("keilDebugControl", { command }, token)
    )
  }

  function followNext(action: NextAction) {
    const panel = action.tool ? PANEL_FOR_TOOL[action.tool] : undefined
    if (panel && (panel === "settings" || toolItems.some((item) => item.id === panel))) {
      openTool(panel)
      return
    }
    void refresh()
  }

  return (
    <section className="keil-bar" data-keil-bar="root" data-keil-state={state} aria-label="Keil 操作工具条">
      <div className="keil-bar-main">
        <button type="button" className="keil-toggle" data-keil-action="toggle" aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}>Keil 操作 <span aria-hidden="true">{expanded ? "▴" : "▾"}</span></button>
        <span className="keil-light" data-state={state} data-substate={substate || ""}
          data-working={!!busy || (transitional && state !== "debugging" && !!status?.ok)} title={displayState} />
        <b data-keil-status="state" aria-live="polite">{busy ? ({
          build: "编译中", rebuild: "重建中", clean: "清理中", flash: "请求烧录", enter: "请求调试", exit: "退出调试中"
        } as Record<string, string>)[busy] : displayState}</b>
        <label className="keil-bar-target">
          目标
          <select aria-label="当前目标（只读）" value={p.active} disabled>
            {p.targets.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label || item.name}
              </option>
            ))}
          </select>
        </label>
        <div className="fill" />
        <nav aria-label="Keil 工具">
          {([["keilTree","工程树"],["build","构建日志"],["debug","调试会话"],["checkpoints","检查点"]] as const).map(([id,label]) =>
            <button key={id} type="button" data-keil-panel={id} disabled={!!busy} onClick={() => openTool(id)}>{label}</button>)}
        </nav>
        <button
          type="button"
          data-keil-action="refresh"
          disabled={!!busy}
          title="读取 Keil 驱动状态（只读）"
          onClick={() => void refresh()}
        >
          刷新状态
        </button>
      </div>
      {expanded && <>
      {channel && state === "disconnected" && (
        <small title={"UVSOCK " + channel.host + ":" + channel.port}>
          本地编译无需连接。调试请在 Keil 打开当前工程并启用 UVSOCK。
        </small>
      )}
      <div className="keil-bar-actions">
        <button
          type="button"
          data-keil-action="build"
          data-risk="project_write"
          disabled={disabled}
          title={"编译 · 风险：工程写入 · 由权限模型判定（当前档位 " + mode + "）"}
          onClick={() => build("build")}
        >
          编译
        </button>
        <button
          type="button"
          data-keil-action="rebuild"
          data-risk="project_write"
          disabled={disabled}
          title={"重建 · 风险：工程写入 · 由权限模型判定（当前档位 " + mode + "）"}
          onClick={() => build("rebuild")}
        >
          重建
        </button>
        <button
          type="button"
          data-keil-action="clean"
          data-risk="project_write"
          disabled={disabled}
          title={"Keil 将清理工程内所有目标的构建输出 · 工程写入（当前档位 " + mode + "）"}
          onClick={() => build("clean")}
        >
          清理全部目标
        </button>
        <button
          type="button"
          className="keil-danger"
          data-keil-action="flash"
          data-risk="hardware_write"
          disabled={disabled}
          title="烧录将写入目标板 Flash，须独立授权"
          onClick={flash}
        >
          烧录
        </button>
        <button
          type="button"
          className="keil-danger"
          data-keil-action="enter"
          data-risk="hardware_write"
          disabled={!!busy || !status?.ok || debugControlDisabled(guardStatus, "enter")}
          title="进入调试 · 风险：硬件写入 · 若 Update Target before Debugging 开启会自动下载 Flash · 需经权限确认"
          onClick={() => debug("enter")}
        >
          进入调试
        </button>
        <button
          type="button"
          data-keil-action="exit"
          data-risk="debug_control"
          disabled={!!busy || !status?.ok || debugControlDisabled(guardStatus, "exit")}
          title="退出调试 · 风险：调试控制 · 由权限模型判定并可能弹出确认"
          onClick={() => debug("exit")}
        >
          退出调试
        </button>
        <small className="keil-risk-note">
          烧录和硬件调试须独立授权，完全访问也适用。全片擦除每次单独确认。
        </small>
      </div>
      <div className="keil-bar-meta" data-permission-mode={mode}>
        权限档位：{MODE_LABELS[mode] || mode}
        {policy?.rule?.exists && (
          <span data-rule-state={policy.rule.invalid ? "invalid" : "valid"}>
            {" "}
            · 项目规则 .ambai/permissions.json {policy.rule.invalid ? "无效（写入需逐项确认）" : "已生效"}
          </span>
        )}
        {!policy?.rule?.exists && <span> · 未设置项目规则</span>}
      </div>
      </>}
      {error && (
        <div className="tool-error" role="alert">
          <span>{error}</span>
        </div>
      )}
      {status && !status.ok && (
        <div className="tool-error" role="alert" data-error-code={status.error_code || ""}>
          <span>
            {status.error_code} · {status.message}
            {status.next_actions.length ? "（" + status.next_actions.map((a) => a.label).join("；") + "）" : ""}
          </span>
        </div>
      )}
      {result && (
        <div className="keil-result" data-keil-result={result.ok ? "ok" : "failed"} data-risk={result.risk}>
          <p>
            结果：{result.ok ? "成功" : "失败（" + result.error_code + "）"} · 状态 {result.state} · 风险{" "}
            {RISK_LABELS[result.risk] || result.risk}
            {result.message ? " · " + result.message : ""}
          </p>
          {result.next_actions.length > 0 && (
            <div className="actionrow">
              {result.next_actions.map((action) => (
                <button key={action.code} type="button" data-next-action={action.code} onClick={() => followNext(action)}>
                  {action.label}
                </button>
              ))}
            </div>
          )}
          {result.diagnostics && (
            <details>
              <summary>诊断信息</summary>
              <pre>{JSON.stringify(result.diagnostics, null, 2)}</pre>
            </details>
          )}
        </div>
      )}
    </section>
  )
}
