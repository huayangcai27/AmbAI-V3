import { useEffect, useState } from "react"
import { get, invoke, target, useIDE } from "../store"
import {
  DEBUG_COMMAND_LABELS,
  debugControlDisabled,
  type KeilDebugCommand,
  type KeilDebugStatus
} from "../../shared/keilDebug"
import { isWatch } from "../../shared/registers"
import type { KeilResult } from "../../shared/keilDriver"

type BreakpointRow = { number: number; type: string; address: string; location: string; enabled: boolean }
type RegisterRow = { name: string; value: string }
type Snapshot = {
  status?: KeilDebugStatus
  breakpoints?: BreakpointRow[]
  registers?: RegisterRow[]
  variables?: { expression?: string; value?: string }[]
  memory?: { address?: string; length?: number; bytes?: string }
  note?: string
}

const CONTROL_BUTTONS: { command: KeilDebugCommand; control: "enter" | "exit" | "run" | "pause" | "reset" | "step" }[] = [
  { command: "enter", control: "enter" },
  { command: "exit", control: "exit" },
  { command: "run", control: "run" },
  { command: "pause", control: "pause" },
  { command: "reset", control: "reset" },
  { command: "step", control: "step" }
]

/** 只读调试会话面板：无写内存/写寄存器/任意命令输入；每个控制按钮按状态机守卫禁用。 */
export function DebugSessionPanel() {
  const token = useIDE((s) => s.p?.token)
  // 目标变更会更换 token。连同地址和监视项一起重置，避免把上一工程的读取请求带过去。
  return <Session key={token} />
}

function Session() {
  const p = useIDE((s) => s.p)
  const [snap, setSnap] = useState<Snapshot>({})
  const [failure, setFailure] = useState<KeilResult<unknown>>()
  const [variables, setVariables] = useState("")
  const [address, setAddress] = useState("")
  const [length, setLength] = useState("16")
  const [busy, setBusy] = useState(false)
  const token = p?.token || ""
  const current = () => get().p?.token === token

  function parseVariables(): string[] {
    const list = variables
      .split(/[,，\s]+/)
      .map((item) => item.trim())
      .filter(Boolean)
    if (list.length > 8) throw Error("最多指定 8 个变量、字段或固定数组下标")
    if (list.some((item) => !isWatch(item))) throw Error("仅支持变量、字段或固定数组下标（只读表达式）")
    return list
  }

  function parseMemory(): { address: string | number; length: number } | undefined {
    const raw = address.trim()
    if (!raw) return undefined
    const len = Number(length)
    if (!Number.isInteger(len) || len < 1 || len > 1024) throw Error("读取长度需在 1..1024 字节之间")
    if (!/^(?:0x[0-9A-Fa-f]{1,8}|\d{1,10})$/.test(raw)) throw Error("地址需为 32 位整数或 0x 十六进制")
    return { address: raw.toLowerCase().startsWith("0x") ? raw : Number(raw), length: len }
  }

  async function refresh() {
    if (!p) return
    setBusy(true)
    try {
      const list = parseVariables()
      const memory = parseMemory()
      const result = await invoke(
        "keilDebugSnapshot",
        { ...(list.length ? { variables: list } : {}), ...(memory ? { memory } : {}) },
        token
      )
      if (!current()) return
      if (!result.ok) {
        setSnap({})
        setFailure(result)
        return
      }
      setFailure(undefined)
      setSnap((result.data || {}) as Snapshot)
    } catch (cause) {
      if (!current()) return
      setSnap({})
      setFailure({
        ok: false,
        error_code: "INVALID_PARAM",
        message: cause instanceof Error ? cause.message : String(cause),
        next_actions: [{ code: "fix_input", label: "修正变量或内存参数后重试" }],
        risk: "read_only",
        state: "ready",
        data: {},
        diagnostics: null
      })
    } finally {
      if (current()) setBusy(false)
    }
  }

  async function control(command: "enter" | "exit" | "run" | "pause" | "reset" | "step") {
    if (!p) return
    setBusy(true)
    try {
      const result = await invoke("keilDebugControl", { command }, token)
      if (!current()) return
      await refresh()
      // 两个面板共用独占驱动，快照结束后再通知工具条拉取状态。
      if (current()) window.dispatchEvent(new Event("ambai:keil-state"))
      if (current() && !result.ok) setFailure(result)
    } catch (cause) {
      if (!current()) return
      setSnap({})
      setFailure({
        ok: false,
        error_code: "INTERNAL_ERROR",
        message: cause instanceof Error ? cause.message : String(cause),
        next_actions: [],
        risk: "debug_control",
        state: "error",
        data: {},
        diagnostics: null
      })
    } finally {
      if (current()) setBusy(false)
    }
  }

  useEffect(() => {
    const receive = (event: Event) => {
      const detail = (event as CustomEvent<{ token: string; status: KeilDebugStatus }>).detail
      if (!current() || detail.token !== token) return
      setSnap((last) => last.status?.state === detail.status.state && last.status?.substate === detail.status.substate
        ? last : { status: detail.status })
    }
    window.addEventListener("ambai:keil-status", receive)
    void refresh()
    return () => window.removeEventListener("ambai:keil-status", receive)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  if (!p || !target(p)) return <p className="notice">请先选择工程和目标。</p>
  const status = snap.status
  const stateText = !status ? "尚未核实" : status.state === "debugging"
    ? status.substate === "running" ? "正在运行" : status.substate === "paused" ? "已暂停" : "等待核实"
    : status?.state === "ready" ? "已连接" : status?.state === "error" ? "连接异常" : "未连接"

  return (
    <div className="tool-doc scroll" data-panel="keil-debug-session">
      <h3>Keil 调试会话（只读）</h3>
      <p>
        当前状态 <b aria-live="polite">{stateText}</b>。暂停后可刷新读数。进入调试可能自动下载固件，需要独立授权。
      </p>
      <div className="actionrow">
        {CONTROL_BUTTONS.map(({ command, control: kind }) => (
          <button
            key={command}
            type="button"
            disabled={busy || debugControlDisabled(status, command)}
            title={DEBUG_COMMAND_LABELS[command]}
            onClick={() => void control(kind)}
          >
            {DEBUG_COMMAND_LABELS[command]}
          </button>
        ))}
        <button type="button" disabled={busy} onClick={() => void refresh()}>
          刷新读数
        </button>
      </div>
      {failure && !failure.ok && (
        <div className="tool-error" role="alert" data-error-code={failure.error_code || ""}>
          <span>
            {failure.error_code} · {failure.message}
            {failure.next_actions.length ? "（" + failure.next_actions.map((a) => a.label).join("；") + "）" : ""}
          </span>
        </div>
      )}
      <label>
        监视变量（最多 8 个，只读表达式）
        <input value={variables} onChange={(e) => setVariables(e.target.value)} maxLength={600} placeholder="例如 g_rxCount, state.value" />
      </label>
      <div className="device-location">
        <label>
          内存地址（只读，可留空）
          <input value={address} onChange={(e) => setAddress(e.target.value)} maxLength={12} placeholder="0x20000000" />
        </label>
        <label>
          字节数
          <input value={length} onChange={(e) => setLength(e.target.value)} maxLength={5} placeholder="16" />
        </label>
      </div>
      {snap.note && <p>{snap.note}</p>}
      {!!snap.registers?.length && (
        <>
          <h4>寄存器</h4>
          <table>
            <tbody>
              {snap.registers.map((row, index) => (
                <tr key={index}>
                  <td>{row.name}</td>
                  <td>{row.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {!!snap.breakpoints?.length && (
        <>
          <h4>断点</h4>
          <table>
            <tbody>
              {snap.breakpoints.map((row) => (
                <tr key={row.number}>
                  <td>{row.number}</td>
                  <td>{row.type}</td>
                  <td>{row.location}</td>
                  <td>{row.address}</td>
                  <td>{row.enabled ? "启用" : "禁用"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {!!snap.variables?.length && (
        <>
          <h4>变量</h4>
          <table>
            <tbody>
              {snap.variables.map((row, index) => (
                <tr key={index}>
                  <td>{row.expression}</td>
                  <td>{row.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {snap.memory?.bytes && (
        <>
          <h4>内存（只读）</h4>
          <pre>
            {snap.memory.address} · {snap.memory.length} B{"\n"}
            {snap.memory.bytes.replace(/(.{32})/g, "$1\n")}
          </pre>
        </>
      )}
      <small>读数以 UVSOCK 结构化结果为准；截图仅作界面核对，不用于精确数值判定。</small>
    </div>
  )
}
