import { useEffect, useRef, useState } from "react"
import { invoke, useIDE } from "../store"
import type { KeilResult } from "../../shared/keilDriver"
import type { CheckpointSelection, CheckpointSummary, RollbackResult } from "../../shared/checkpoints"
import { CheckpointPreview } from "./CheckpointPreview"

function fail(message: string): KeilResult<RollbackResult> {
  return {
    ok: false,
    error_code: "INTERNAL_ERROR",
    message,
    next_actions: [],
    risk: "project_admin",
    state: "error",
    data: { rolledBackRounds: [], safetyRoundId: "", restoredFiles: [] },
    diagnostics: null
  }
}

/**
 * 任务检查点与逐轮回滚（§6.1，阶段 4 挂入面板与文件备份）。
 * 回滚由主进程经 permissions.ensureAllowed（backup.restore，不可逆）弹确认并先建反向安全点；本面板不自动执行。
 */
export function Checkpoints({ embedded = false, taskId }: { embedded?: boolean; taskId?: string }) {
  const p = useIDE((s) => s.p)
  const [result, setResult] = useState<KeilResult<CheckpointSummary[]>>()
  const [rollback, setRollback] = useState<KeilResult<RollbackResult>>()
  const [busy, setBusy] = useState("")
  const [focus, setFocus] = useState("")
  const token = p?.token || ""
  const key = JSON.stringify([token, taskId])
  const active = useRef(key)
  active.current = key

  async function load() {
    if (!p) return
    try {
      const rows = await invoke("checkpoints", { taskId }, token)
      if (active.current === key) setResult(rows)
    } catch (cause) {
      if (active.current !== key) return
      setResult({
        ok: false,
        error_code: "INTERNAL_ERROR",
        message: cause instanceof Error ? cause.message : String(cause),
        next_actions: [],
        risk: "read_only",
        state: "error",
        data: [],
        diagnostics: null
      })
    }
  }

  useEffect(() => {
    setResult(undefined)
    setRollback(undefined)
    setBusy("")
    setFocus("")
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  async function rollbackTo(item: CheckpointSummary, choice: CheckpointSelection) {
    if (busy) return
    setBusy(item.roundId)
    setRollback(undefined)
    try {
      const result = await invoke("checkpointRollback", { taskId: item.taskId, roundId: item.roundId, ...choice }, token)
      if (active.current === key) setRollback(result)
    } catch (cause) {
      if (active.current !== key) return
      setRollback(fail(cause instanceof Error ? cause.message : String(cause)))
    } finally {
      if (active.current === key) {
        setFocus("")
        setBusy("")
        await load()
      }
    }
  }

  if (!p) return <p className="notice">请先选择工程。</p>
  const items = result?.ok ? result.data || [] : []

  return (
    <section className={embedded ? "keil-checkpoints" : "tool-doc scroll"} data-panel={embedded ? undefined : "checkpoints"} data-checkpoints="panel">
      <h3>任务检查点</h3>
      <p>
        仅显示当前工程和目标的检查点。可按文件查看本轮差异，恢复到本轮之前，并保留文件编码与换行。
      </p>
      <div className="actionrow">
        <button type="button" data-checkpoints="refresh" disabled={!!busy} onClick={() => { setFocus(""); void load() }}>
          刷新检查点
        </button>
        {result?.ok && <span>{items.length} 个检查点</span>}
      </div>
      {result && !result.ok && (
        <div className="tool-error" role="alert" data-error-code={result.error_code || ""}>
          <span>
            {result.error_code} · {result.message}
            {result.next_actions.length ? "（" + result.next_actions.map((a) => a.label).join("；") + "）" : ""}
          </span>
        </div>
      )}
      {result?.ok && !items.length && <p className="atp-muted">当前范围内暂无任务检查点。</p>}
      {!!items.length && (
        <div>
          {items.slice().reverse().map(item => {
            const id = item.taskId + "/" + item.roundId
            return (
              <section key={id} className="keil-result" data-checkpoint-round={item.roundId}>
                <strong>第 {item.roundIndex} 轮 · {item.kind === "edit" ? "A 宝修改" : "回滚安全点"} · {
                  {prepared:"待核对", applied:"已应用", verified:"已验证", partial:"部分回滚", rolledBack:"已回滚"}[item.status]
                }</strong>
                <p className="atp-muted">{new Date(item.createdAt).toLocaleString("zh-CN")} · {item.files.length} 个文件</p>
                {!taskId && <div className="atp-muted">任务 {item.taskId}</div>}
                <button type="button" data-checkpoint-rollback={item.roundId} data-risk="project_admin" disabled={!!busy}
                  onClick={() => { setFocus(id === focus ? "" : id); setRollback(undefined) }}>
                  {id === focus ? "收起审阅" : item.status === "rolledBack" ? "查看本轮差异" : "审阅修改与恢复"}
                </button>
                {id === focus && <CheckpointPreview token={token} taskId={item.taskId} roundId={item.roundId}
                  busy={!!busy} apply={choice => rollbackTo(item, choice)} />}
              </section>
            )
          })}
        </div>
      )}
      {rollback && (
        <div className="keil-result" data-checkpoint-result={rollback.ok ? "ok" : "failed"} data-risk={rollback.risk}>
          <p>
            回滚结果：{rollback.ok ? "成功" : "失败（" + rollback.error_code + "）"} · 风险 {rollback.risk}
            {rollback.message ? " · " + rollback.message : ""}
          </p>
          {rollback.ok && (
            <p>
              已回滚轮次：{rollback.data.rolledBackRounds.join("、") || "—"} · 回滚前安全点：{rollback.data.safetyRoundId} · 恢复文件：
              {rollback.data.restoredFiles.join("、") || "—"}
            </p>
          )}
          {rollback.next_actions.length > 0 && <p>下一步：{rollback.next_actions.map((a) => a.label).join("；")}</p>}
        </div>
      )}
    </section>
  )
}
