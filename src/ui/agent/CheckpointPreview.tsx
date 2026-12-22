import { useEffect, useRef, useState } from "react"
import type { CheckpointReview, CheckpointSelection } from "../../shared/checkpoints"
import { invoke } from "../store"
import "./checkpoint-preview.css"

const states = {
  confirmed: "已核对写入记录", unconfirmed: "与候选吻合，缺少回执",
  external: "用户或其他程序改动", unchanged: "未发现写入"
}
const restore = { none: "无需恢复", remove: "移除新增文件", replace: "还原原件", create: "重建原件" }

interface Props {
  token: string
  taskId: string
  roundId: string
  busy: boolean
  apply: (choice: CheckpointSelection) => Promise<void>
}

export function CheckpointPreview({ token, taskId, roundId, busy, apply }: Props) {
  const [preview, show] = useState<CheckpointReview>()
  const [loading, load] = useState(false)
  const [error, warn] = useState("")
  const [selected, choose] = useState<string[]>([])
  const request = useRef(0)

  async function open(file?: string) {
    const id = ++request.current
    load(true)
    warn("")
    try {
      const result = await invoke("checkpointReview", { taskId, roundId, file }, token)
      if (request.current !== id) return
      if (!result.ok) throw Error(result.message)
      if (preview && result.data.ticket !== preview.ticket) {
        choose([])
        warn("现场已变化，已清空选择。请重新核对。")
      }
      show(result.data)
    } catch (e) {
      if (request.current !== id) return
      show(undefined)
      choose([])
      warn(e instanceof Error ? e.message : String(e))
    } finally {
      if (request.current === id) load(false)
    }
  }

  useEffect(() => {
    show(undefined)
    choose([])
    void open()
    return () => { ++request.current }
  }, [token, taskId, roundId])

  const detail = preview?.detail
  const candidates = preview?.files.filter(f => f.restore !== "none" && !f.blocked) ?? []
  const missing = [...new Set(candidates.filter(f => selected.includes(f.file))
    .flatMap(f => f.requires.filter(name => !selected.includes(name))))]
  const locked = busy || loading

  return (
    <section className="checkpoint-preview" aria-label="逐文件审阅" data-review-round={roundId}>
      <div className="cp-heading">
        <strong>变更审阅与恢复预览</strong>
        <button type="button" disabled={locked} onClick={() => void open(detail?.file)}>重新核对</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {loading && <p role="status">正在核对原件、后续写入和当前磁盘…</p>}
      {preview && <>
        <div className="cp-heading">
          <span>本轮及后续修改 · 点文件名看差异，勾选要恢复的文件</span>
          {!!candidates.length && <button type="button" disabled={locked}
            onClick={() => choose(selected.length === candidates.length ? [] : candidates.map(f => f.file))}>
            {selected.length === candidates.length ? "清空选择" : "全选可恢复项"}
          </button>}
        </div>
        <ul>
          {preview.files.map(f => (
            <li key={f.file} data-file={f.file} data-state={f.state} data-current={f.file === detail?.file}>
              <input type="checkbox" aria-label={"恢复 " + f.file} checked={selected.includes(f.file)}
                disabled={locked || !!f.blocked || f.restore === "none"}
                onChange={e => choose(e.target.checked ? [...selected, f.file] : selected.filter(x => x !== f.file))} />
              <div>
                <button type="button" onClick={() => void open(f.file)} disabled={locked}>{f.file}</button>
                <small>{f.own ? "本轮" : "后续轮次"} · {states[f.state]} · {f.blocked || restore[f.restore]}</small>
                {!!f.requires.length && <small>需要一并选择 {f.requires.join("、")}</small>}
              </div>
            </li>
          ))}
        </ul>
        {detail && !loading && (
          <div className="cp-diff">
            <b>{detail.file}</b>
            {([["本轮修改", detail.round], ["外部修改", detail.external], ["恢复预览", detail.rollback]] as const)
              .map(([title, value]) => value && (
                <details key={detail.file + title} open={title !== "本轮修改" || !detail.rollback}>
                  <summary>{title}</summary>
                  <pre tabIndex={0}>{value.split("\n").map((line, i) =>
                    <span key={i} data-sign={line[0]}>{line + "\n"}</span>)}</pre>
                </details>
              ))}
          </div>
        )}
        {!!missing.length && <p role="alert">存在关联文件，请同时选择 {missing.join("、")}。若相关文件受保护，请先人工核对。</p>}
        {!!candidates.length && <>
          <small>按文件原始字节恢复。仅核对本批文件的包含关系，恢复后须重新构建验证。回滚前会创建安全点，设备固件不变。</small>
          <div className="cp-heading">
            <span>已选 {selected.length} 个文件</span>
            <button type="button" data-risk="project_admin" className="cp-restore"
              disabled={locked || !selected.length || !!missing.length}
              onClick={() => void apply({ files: selected, ticket: preview.ticket })}>
              {busy ? "正在恢复…" : "确认恢复所选文件"}
            </button>
          </div>
        </>}
      </>}
    </section>
  )
}

