import { useEffect, useMemo, useState } from "react"
import { checkedKeilPlan, keilPlanFiles, type KeilDebugPlan } from "../../shared/keilPlan"
import type { Project } from "../../shared/types"
import type { KeilResult } from "../../shared/keilDriver"
import { get, invoke, safe, target, useIDE } from "../store"
import "../debug-plan.css"

function Setup({ p }: { p: Project }) {
  const files = useMemo(() => keilPlanFiles(p), [p])
  const [file, setFile] = useState(() => files.find((f) => /(^|[\\/])main\.c$/i.test(f)) || files[0] || "")
  const [line, setLine] = useState("")
  const [watch, setWatch] = useState("")
  const [action, setAction] = useState<KeilDebugPlan["action"]>("capture")
  const [source, setSource] = useState<{ file: string; lines: string[] }>()
  const [issue, setIssue] = useState("")
  const [sending, setSending] = useState(false)
  const [result, setResult] = useState<KeilResult<Record<string, unknown>>>()
  const busy = useIDE((s) => !!s.busy)
  useEffect(() => {
    if (action !== "run" || !file) return
    let active = true
    setSource(undefined)
    setIssue("")
    invoke("read", { file }, p.token).then(
      (data) => {
        if (active) setSource({ file, lines: data.text.split(/\r\n?|\n/) })
      },
      (e) => {
        if (active) setIssue(String(e))
      }
    )
    return () => {
      active = false
    }
  }, [p.token, file, action])
  const lines = source?.file === file ? source.lines : undefined
  const selected = /^\d+$/.test(line) ? Number(line) : 0
  const content = lines?.[selected - 1]
  // 本地校验计划后在主进程确认并经 Keil 驱动执行；不再跳转 IDE。
  const prepare = async () => {
    if (get().p?.token !== p.token) throw Error("工程已切换，请重新选择")
    const plan = checkedKeilPlan(
      {
        target: p.active,
        mode: "keil",
        action,
        ...(action === "run"
          ? { file, line: selected, watch: watch.split(/[,，\s]+/).filter(Boolean) }
          : {})
      },
      p
    )
    setSending(true)
    setResult(undefined)
    setIssue("")
    try {
      const answer = await invoke("keilPlanRun", { plan }, p.token)
      if (get().p?.token !== p.token) return
      window.dispatchEvent(new Event("ambai:keil-state"))
      setResult(answer)
      if (!answer.ok) setIssue(answer.error_code + " · " + answer.message)
    } catch (e) {
      setIssue(e instanceof Error ? e.message : String(e))
    } finally {
      setSending(false)
    }
  }
  return (
    <div className="agent-device-plan">
      <p>请先在 AmbAI 的 Keil 工具条进入调试。计划只控制当前已核实的调试会话。</p>
      <label>
        调试器
        <input value="Keil µVision · UVSOCK" readOnly />
      </label>
      <label>
        本次操作
        <select disabled={sending} value={action} onChange={(e) => {
          setAction(e.target.value as KeilDebugPlan["action"])
          setResult(undefined)
          setIssue("")
        }}>
          <option value="capture">摘录当前暂停快照</option>
          <option value="pause">暂停正在运行的程序并采集</option>
          <option value="run" disabled={!files.length}>
            运行至指定断点并采集
          </option>
        </select>
      </label>
      {action === "run" && (
        <>
          <div className="device-location">
            <label>
              当前目标的源文件
              <select
                value={file}
                onChange={(e) => {
                  setFile(e.target.value)
                  setLine("")
                }}
              >
                {files.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </label>
            <label>
              行号
              <input
                type="text"
                inputMode="numeric"
                value={line}
                maxLength={8}
                onChange={(e) => setLine(e.target.value)}
                placeholder={lines ? "1–" + lines.length : "行号"}
              />
            </label>
          </div>
          {lines && line && !issue && <pre>{content?.trim() || "请选择一行可执行代码"}</pre>}
          <label>
            临时监视（可选）
            <input
              value={watch}
              onChange={(e) => setWatch(e.target.value)}
              maxLength={1295}
              placeholder="例如 count, state.value，最多 8 项"
            />
          </label>
          <p>
            从暂停状态运行，最多等待 30 秒。核实停止地址后自动采集最多 8 个变量，保留原有断点。超时不强制暂停。
          </p>
        </>
      )}
      {action === "capture" && <p>目标暂停时读取寄存器和断点列表。</p>}
      {action === "pause" && <p>请求暂停正在运行的目标，确认已暂停后读取寄存器和断点列表。</p>}
      {issue && (
        <p role="alert" className="device-caution">
          {issue}
        </p>
      )}
      <button type="button" disabled={busy || sending || (action === "run" && !content?.trim())} onClick={() => safe(prepare)}>
        {sending ? "正在执行，请稍候…" : "确认并执行"}
      </button>
      {result && (
        <div className="tool-tip" data-plan-result={result.ok ? "ok" : "failed"}>
          结果：{result.ok ? "成功" : "失败（" + result.error_code + "）"} · 状态 {result.state} · 风险 {result.risk}
          {result.next_actions.length ? " · 下一步：" + result.next_actions.map((a) => a.label).join("；") : ""}
          {result.data?.pc ? <p>停止位置 {String(result.data.pc)} · {String(result.data.location)}</p> : null}
          {Array.isArray(result.data?.variables) && result.data.variables.length > 0 &&
            <pre>{result.data.variables.map(item => item.expression + " = " + item.value).join("\n")}</pre>}
          {(result.ok || result.data?.registers != null) && (
            <details><summary>完整读数</summary><pre>{JSON.stringify(result.data, null, 2)}</pre></details>
          )}
        </div>
      )}
      <small>采集结果仅在面板显示，不会自动发给助手。</small>
    </div>
  )
}

export function Device() {
  const p = useIDE((s) => s.p)
  return p && target(p) ? <Setup key={p.token} p={p} /> : <p>请先选择工程和目标。</p>
}
