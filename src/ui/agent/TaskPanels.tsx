import { type ReactNode, useMemo, useState } from "react"
import type { AgentMessage, AgentTask } from "../../shared/agent"
import { taskInProject } from "../../shared/agent"
import type { KeilResult } from "../../shared/keilDriver"
import type { CheckpointSelection, RollbackResult } from "../../shared/checkpoints"
import { CheckpointPreview } from "./CheckpointPreview"
import { roleLabel } from "../../shared/product"
import { invoke, nameOf, set, target, useIDE } from "../store"
import { Glyph } from "./ComposerIcon"
import { ArtifactIndex } from "./ArtifactIndex"
import { FileChange, Stamp, statusText } from "./Conversation"
import "./task-panels.css"

type Open = (tool: string) => void
import {related} from "../../shared/rounds"
type Round = {
  number: number
  request?: AgentMessage
  steps: AgentMessage[]
  checks: AgentMessage[]
  changes: AgentTask["changes"]
}

// 下一条用户消息之前，执行器会将上轮实际写入的差异放入历史记录。
function taskRounds(task: AgentTask) {
  const rounds: Round[] = []
  let current: Round = { number: 0, steps: [], checks: [], changes: [] }
  for (const m of related(task.messages)) {
    if (m.role === "用户") {
      if (current.request || current.changes.length || current.checks.length) rounds.push(current)
      current = { number: current.number + 1, request: m, steps: [], checks: [], changes: [] }
      continue
    }
    if (m.changes?.length) current.changes.push(...m.changes)
    if (m.role === "验证") current.checks.push(m)
    if (m.evidence && m.role === "验证") continue
    if (current.steps.at(-1)?.role === m.role) current.steps.pop()
    current.steps.push(m)
  }
  current.changes = task.changes
  return { current, history: rounds.reverse() }
}

type PanelProps = { task: AgentTask; open: Open; tool: string }
type ViewProps = ReturnType<typeof taskRounds> & { bound: boolean; open: Open }

function roundTitle(round: Round) {
  return round.number ? "第 " + round.number + " 轮" : "历史记录"
}

// 折叠的历史轮次不计算行级差异，也不把整段编译日志挂到页面上。
function PastRound({ round, children }: { round: Round; children: ReactNode }) {
  const [expanded, toggle] = useState(false)
  return (
    <details className="atp-past" open={expanded} onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>{roundTitle(round)}　{round.request && excerpt(round.request.text)}</summary>
      {expanded && children}
    </details>
  )
}

function excerpt(text: string) {
  const clean = text.trim().replace(/\s+/g, " ")
  return clean.length > 126 ? clean.slice(0, 125) + "…" : clean
}

const prompts = {
  waiting: "请在主对话核对方案，再决定是否执行。",
  copy: "请到主对话查看差异和副本验证结果，验证通过后可确认应用。",
  interrupted: "请先核对已有改动和磁盘状态，点击主对话的“继续”后才会恢复执行。"
}

function Summary({ task, open, current }: Pick<PanelProps, "task" | "open"> & { current: Round }) {
  const { status, queue, changes } = task
  const prompt = status === "waiting" || status === "copy" || status === "interrupted" ? prompts[status] : ""
  const written = changes.filter((c) => c.written).length
  const request = current.request?.text.trim()
  return (
    <>
      <div className="atp-head">
        <h2>{task.title}</h2>
        <span className="atp-status" data-state={status}>{statusText[status]}</span>
      </div>
      {request && request !== task.title && <p>{excerpt(request)}</p>}
      {prompt && <p className="atp-note">{prompt}</p>}
      <h3>本轮进度</h3>
      {current.steps.length === 0 && <p className="atp-muted">暂无执行记录。</p>}
      <ol className="atp-steps" data-state={status}>
        {current.steps.slice(-5).map((m, index) => (
          <li key={index}>
            <div className="atp-head">
              <b>{m.role}{m.evidence ? "记录" : ""}</b>
              <Stamp value={m.time} />
            </div>
            <p>{excerpt(m.text)}</p>
          </li>
        ))}
      </ol>
      {!!changes.length && (
        <p className="atp-muted">本轮共 {changes.length} 个文件，{written} 个有原件写入记录。</p>
      )}
      {queue.length > 0 && (
        <details className="ac-queue">
          <summary>排队消息 · {queue.length}</summary>
          <ol>{queue.map((item, i) => <li key={i}>{excerpt(item)}</li>)}</ol>
        </details>
      )}
      <div className="atp-links">
        <button onClick={() => open("changes")}><Glyph icon="code" />代码变更</button>
        <button onClick={() => open("verification")}><Glyph icon="review" />验证结果</button>
        <button onClick={() => open("sideChat")}>侧边对话</button>
      </div>
    </>
  )
}

function FileList({ changes, title }: { changes: AgentTask["changes"]; title: string }) {
  if (!changes.length) return null
  return (
    <div className="ac-changes">
      <div className="ac-line"><b>{title} · {changes.length}</b></div>
      {changes.map((change, i) => <FileChange change={change} expanded={i === 0} key={change.file} />)}
    </div>
  )
}

function Changes({ current, history, bound, open }: ViewProps) {
  const [query, search] = useState("")
  const needle = query.trim().replaceAll("\\", "/").toLowerCase()
  const matches = (change: AgentTask["changes"][number]) =>
    change.file.replaceAll("\\", "/").toLowerCase().includes(needle)
  const previous = history.filter((r) => r.changes.some(matches))
  const changes = current.changes.filter(matches)
  const hasFiles = current.changes.length > 0 || history.some((r) => r.changes.length)
  return (
    <>
      <h2>本任务的文件变更</h2>
      {hasFiles && (
        <input type="search" aria-label="筛选变更文件" placeholder="搜索文件名或路径" value={query}
          onChange={(e) => search(e.target.value)} />
      )}
      {!changes.length && !previous.length ? (
        <p className="atp-muted">{needle ? "没有匹配的变更文件。" : "本任务暂无文件变更记录。"}</p>
      ) : (
        <>
          {!changes.length && <p className="atp-muted">{needle ? "本轮没有匹配的文件。" : "本轮暂无文件变更。"}</p>}
          <FileList title="本轮候选" changes={changes.filter((c) => !c.written)} />
          <FileList title="本轮已写入" changes={changes.filter((c) => c.written)} />
          {previous.length > 0 && <h3>历史写入记录</h3>}
          {previous.map((round) => (
            <PastRound key={round.number} round={round}>
              <FileList title="已写入" changes={round.changes.filter(matches)} />
            </PastRound>
          ))}
        </>
      )}
      {bound && (
        <>
          <p className="atp-muted">任务记录只反映操作当时的差异。核对当前工作目录请打开本地 SVN。</p>
          <div className="atp-links">
            <button onClick={() => {
              set({ svnMode: "local" })
              open("versions")
            }}>本地 SVN</button>
          </div>
        </>
      )}
    </>
  )
}

function Checks({ items }: { items: AgentMessage[] }) {
  return (
    <>
      {!items.some((m) => !m.evidence) && <p className="atp-muted">本轮暂无验证结论。</p>}
      {items.map((m, i) => m.evidence ? (
        <details className="atp-past" key={i}>
          <summary>验证日志　<Stamp value={m.time} /></summary>
          <pre tabIndex={0}>{m.text}</pre>
        </details>
      ) : (
        <div className="atp-result" key={i}>
          <div className="atp-head"><b>验证结论</b><Stamp value={m.time} /></div>
          <p>{m.text}</p>
        </div>
      ))}
    </>
  )
}

function Verification({ open, bound, current, history }: ViewProps) {
  const previous = history.filter((r) => r.checks.length)
  return (
    <>
      <h2>本轮验证</h2>
      <Checks items={current.checks} />
      {previous.length > 0 && <h3>历史验证记录</h3>}
      {previous.map((r) => (
        <PastRound round={r} key={r.number}>
          <Checks items={r.checks} />
        </PastRound>
      ))}
      {bound && (
        <>
          <h3>工程测试与报告</h3>
          <p className="atp-muted">这里还包含当前任务之外的记录。</p>
          <div className="atp-links">
            <button onClick={() => open("tests")}>测试中心</button>
            <button onClick={() => open("replay")}>软件回归</button>
            <button onClick={() => open("reports")}>报告与记录</button>
          </div>
        </>
      )}
    </>
  )
}

// 本轮写入前检查点的用户入口（仅用户可点；模型工具清单没有回滚工具）。
function TaskCheckpoint({ task }: { task: AgentTask }) {
  const p = useIDE((s) => s.p)
  const info = task.checkpointInfo
  const [result, resultOf] = useState<KeilResult<RollbackResult>>()
  const [busy, lock] = useState(false)
  const [open, expand] = useState(false)
  if (!info) return null
  async function rollback(choice: CheckpointSelection) {
    if (!p || busy || !info) return
    lock(true)
    resultOf(undefined)
    try {
      resultOf(await invoke("checkpointRollback", { taskId: info.taskId, roundId: info.roundId, ...choice }, p.token))
    } catch (e) {
      resultOf({
        ok: false,
        error_code: "INTERNAL_ERROR",
        message: e instanceof Error ? e.message : String(e),
        next_actions: [],
        risk: "project_admin",
        state: "error",
        data: { rolledBackRounds: [], safetyRoundId: "", restoredFiles: [] },
        diagnostics: null
      })
    } finally {
      lock(false)
      expand(false)
    }
  }
  return (
    <section className="atp-result" data-task-checkpoint={info.roundId}>
      <div className="atp-head">
        <b>本轮检查点</b>
        <span className="atp-muted">#{info.roundIndex} · 写入前快照已保存</span>
      </div>
      <p className="atp-muted">
        可先查看本轮差异，再选择要恢复的文件。回滚到本轮之前需要单独确认。
      </p>
      <button
        type="button"
        data-risk="project_admin"
        disabled={busy}
        onClick={() => { expand(!open); resultOf(undefined) }}
      >
        {open ? "收起审阅" : "查看差异与恢复预览"}
      </button>
      {open && p && <CheckpointPreview token={p.token} taskId={info.taskId} roundId={info.roundId}
        busy={busy} apply={rollback} />}
      {result && (
        <p data-checkpoint-result={result.ok ? "ok" : "failed"}>
          {result.ok
            ? "已回滚，恢复文件：" + result.data.restoredFiles.join("、") + "；回滚前安全点：" + result.data.safetyRoundId
            : "回滚失败（" + result.error_code + "）：" + result.message}
        </p>
      )}
    </section>
  )
}

export function TaskPanel({ tool, task, open }: PanelProps) {
  const p = useIDE((s) => s.p)
  const matches = taskInProject(task, p) && task.target === (p?.active || "")
  const t = matches ? target(p) : undefined
  const rounds = useMemo(() => taskRounds(task), [task])
  const props = { ...rounds, bound: !!t, open }
  return (
    <section className="ac-thread atp" data-tool-panel={tool} key={task.id + tool}>
      <div className="ac-scroll" tabIndex={0} role="region" aria-label="任务详情">
        <div className="atp-body">
          <div className="atp-where" title={task.root || task.entry}>
            {!task.entry ? "普通对话" : matches && p ? (
              <>{p.title}{t && "　/　" + roleLabel(p.product, t) + " · " + t.backend}</>
            ) : nameOf(task.root || task.entry) + "　/　历史任务"}
          </div>
          {tool === "summary" && <Summary current={rounds.current} task={task} open={open} />}
          {tool === "changes" && (
            <>
              <Changes {...props} />
              {matches && p && <TaskCheckpoint key={p.token + task.checkpointInfo?.roundId} task={task} />}
            </>
          )}
          {tool === "verification" && <Verification {...props} />}
          {tool === "verification" && matches && p?.active && <ArtifactIndex project={p} task={task.id} record={task} key={p.token+task.status+task.id}/>}
        </div>
      </div>
    </section>
  )
}
