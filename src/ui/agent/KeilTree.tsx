import { useEffect, useState } from "react"
import { invoke, target, useIDE } from "../store"
import type { KeilResult } from "../../shared/keilDriver"

type TargetRow = {
  name?: string
  device?: string
  toolset?: string
  cpu?: string
  outputName?: string
  outputDirectory?: string
  listingPath?: string
  debugger?: string
  flash?: { updateBeforeDebugging?: number | null; driver?: string; algorithm?: string }
}

type Group = { name?: string; files?: { name?: string; path?: string; type?: string }[] }

type TreeData = {
  file?: string
  encoding?: string
  readOnly?: boolean
  targets?: TargetRow[]
  groups?: Group[]
}

/**
 * 只读 Keil 工程树（阶段 4）：展示 uvprojx 的目标摘要与分组/文件清单。
 * 仅调用只读的 keilProjectTree；不提供保存、写 uvprojx 或修改目标选项的入口。
 */
export function KeilTree() {
  const p = useIDE((s) => s.p)
  const [result, setResult] = useState<KeilResult<TreeData>>()
  const [busy, setBusy] = useState(false)
  const token = p?.token || ""

  async function load() {
    if (!p) return
    setBusy(true)
    try {
      setResult(await invoke("keilProjectTree", {}, token))
    } catch (cause) {
      setResult({
        ok: false,
        error_code: "INTERNAL_ERROR",
        message: cause instanceof Error ? cause.message : String(cause),
        next_actions: [],
        risk: "read_only",
        state: "error",
        data: {},
        diagnostics: null
      })
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    setResult(undefined)
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  if (!p || !target(p)) return <p className="notice">请先选择工程和目标。</p>
  const data = result?.ok ? result.data : undefined

  return (
    <div className="tool-doc scroll" data-panel="keil-tree">
      <h3>Keil 工程树（只读）</h3>
      <p>
        以下内容由 Keil 驱动只读解析当前目标的 uvprojx；不能在此修改目标选项、文件清单或保存工程文件，需要修改请在 Keil 中完成。
      </p>
      <div className="actionrow">
        <button type="button" data-keil-tree="refresh" disabled={busy} onClick={() => void load()}>
          刷新工程树
        </button>
        {result && <span data-risk={result.risk}>风险：{result.risk === "read_only" ? "只读" : result.risk}</span>}
      </div>
      {result && !result.ok && (
        <div className="tool-error" role="alert" data-error-code={result.error_code || ""}>
          <span>
            {result.error_code} · {result.message}
            {result.next_actions.length ? "（" + result.next_actions.map((a) => a.label).join("；") + "）" : ""}
          </span>
        </div>
      )}
      {data && (
        <>
          <p className="atp-muted">
            {data.file || "未返回工程路径"}
            {data.encoding ? " · 编码 " + data.encoding : ""}
            {data.readOnly ? " · 只读解析" : ""}
          </p>
          <h4>目标</h4>
          <table>
            <tbody>
              {(data.targets || []).map((row, index) => (
                <tr key={index}>
                  <td>{row.name}</td>
                  <td>{row.device || "—"}</td>
                  <td>{row.toolset || "—"}</td>
                  <td>{row.cpu || "—"}</td>
                  <td>{row.outputName || "—"}</td>
                  <td>{row.debugger || "—"}</td>
                  <td>
                    {row.flash?.updateBeforeDebugging === 1 ? "调试前自动下载" :
                      row.flash?.updateBeforeDebugging === 0 ? "调试前不自动下载" : "自动下载设置未知，需核对"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <h4>{target(p)?.label} · 分组与文件 · {(data.groups || []).length} 组</h4>
          {(data.groups || []).map((group, index) => (
            <details key={index} open={index === 0}>
              <summary>
                {group.name || "（未命名分组）"} · {(group.files || []).length} 个文件
              </summary>
              <table>
                <tbody>
                  {(group.files || []).map((file, fileIndex) => (
                    <tr key={fileIndex}>
                      <td>{file.name}</td>
                      <td>{file.path}</td>
                      <td>{file.type}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          ))}
        </>
      )}
      {!result && busy && <p>正在读取工程树…</p>}
    </div>
  )
}
