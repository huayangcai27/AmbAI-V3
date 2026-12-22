import { useEffect, useState } from "react"
import { invoke, records, safe, target, useIDE } from "../store"
import type { KeilResult } from "../../shared/keilDriver"

type DiagnosticsRow = {
  severity?: string
  file?: string
  line?: number
  message?: string
  code?: string
}

type LogData = {
  path?: string
  text?: string
  diagnostics?: unknown[]
}

function diagnosticRow(value: unknown): DiagnosticsRow {
  return value && typeof value === "object" ? (value as DiagnosticsRow) : {}
}

function failed(message: string): KeilResult<LogData> {
  return {
    ok: false,
    error_code: "INTERNAL_ERROR",
    message,
    next_actions: [],
    risk: "read_only",
    state: "error",
    data: {},
    diagnostics: null
  }
}

/**
 * 构建日志面板（阶段 4）：展示本工程/目标的构建记录，并可经 Keil 驱动读取最近一次 UV4 构建日志。
 * 读取走只读的 keilReadBuildLog，按当前工程与目标隔离。
 */
export function BuildLog() {
  const p = useIDE((s) => s.p)
  const builds = useIDE((s) => s.records.builds)
  const [result, setResult] = useState<KeilResult<LogData>>()
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState("")
  const token = p?.token || ""

  async function readDriverLog() {
    if (!p) return
    setBusy(true)
    try {
      const value: KeilResult<LogData> = await invoke("keilReadBuildLog", {}, token)
      if (useIDE.getState().p?.token === token) setResult(value)
    } catch (cause) {
      if (useIDE.getState().p?.token === token) setResult(failed(cause instanceof Error ? cause.message : String(cause)))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    setResult(undefined)
    setSelected("")
    safe(records)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  if (!p || !target(p)) return <p className="notice">请先选择工程和目标。</p>
  const rows = builds.filter((b) => b.root === p.root && b.uid === p.uid && b.target === p.active).slice(0, 12)
  const current = rows.find((b) => b.id === selected) || rows[0]

  return (
    <div className="tool-doc scroll" data-panel="build-log">
      <h3>构建日志</h3>
      <div className="actionrow">
        <button type="button" data-build-log="read-driver" disabled={busy} onClick={() => void readDriverLog()}>
          {busy ? "正在读取…" : "读取 Keil 最近构建日志"}
        </button>
        <button type="button" disabled={busy} onClick={() => safe(records)}>
          刷新构建记录
        </button>
      </div>
      {result && (
        <div className="keil-result" data-build-log-result={result.ok ? "ok" : "failed"} data-risk={result.risk}>
          <p>
            目标日志：{result.ok ? "已读取" : "失败（" + result.error_code + "）"} · 风险 {result.risk}
            {result.message ? " · " + result.message : ""}
          </p>
          {result.next_actions.length > 0 && (
            <p>下一步：{result.next_actions.map((a) => a.label).join("；")}</p>
          )}
          {result.ok && result.data?.path && <p className="atp-muted">{result.data.path}</p>}
          {result.ok && !!result.data?.diagnostics?.length && (
            <table>
              <tbody>
                {result.data.diagnostics.map((raw, index) => {
                  const row = diagnosticRow(raw)
                  return (
                    <tr key={index}>
                      <td>{row.severity || row.code}</td>
                      <td>
                        {row.file}:{row.line}
                      </td>
                      <td>{row.message}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
          {result.ok && result.data?.text && (
            <details open>
              <summary>日志正文</summary>
              <pre>{result.data.text}</pre>
            </details>
          )}
        </div>
      )}
      <h4>最近构建记录</h4>
      {!rows.length && <p className="atp-muted">暂无构建记录。可在 Keil 操作工具条中执行编译/重建。</p>}
      {!!rows.length && (
        <table>
          <tbody>
            {rows.map((b) => (
              <tr key={b.id} data-build-id={b.id} aria-selected={current?.id === b.id}>
                <td>
                  <button type="button" onClick={() => setSelected(b.id)}>
                    {new Date(b.time).toLocaleString("zh-CN")}
                  </button>
                </td>
                <td>{b.action}</td>
                <td>{b.target}</td>
                <td>{b.passed ? "通过" : b.cancelled ? "已取消" : "未通过"}</td>
                <td>
                  警告 {b.warnings} · 问题 {b.issues.length}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {current && (
        <>
          <h4>
            记录详情 · {current.action} · {current.target}
          </h4>
          {!!current.issues.length && (
            <table>
              <tbody>
                {current.issues.slice(0, 100).map((issue, index) => (
                  <tr key={index}>
                    <td>{issue.rawLine ? "构建" : "诊断"}</td>
                    <td>
                      {issue.file}:{issue.line}
                    </td>
                    <td>{issue.text}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <pre data-build-log="record">{current.log || "本次构建没有日志文本。"}</pre>
        </>
      )}
    </div>
  )
}
