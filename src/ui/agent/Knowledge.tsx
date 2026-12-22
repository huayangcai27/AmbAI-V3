import { useEffect, useRef, useState } from "react"
import type { Project } from "../../shared/types"
import { flashText } from "../../shared/target"
import { materialLabels } from "../../shared/agentKnowledge"
import type {
  Evidence,
  FactNoteView,
  KnowledgeOp,
  KnowledgeView,
  MaterialKind,
  Suggestion
} from "../../shared/agentKnowledge"
import { Glyph } from "./ComposerIcon"
import "./knowledge.css"

type Tab = "knowledge" | "permissions" | "facts" | "notes"
type Common = {
  view: KnowledgeView
  busy: boolean
  send: (op: KnowledgeOp) => Promise<boolean>
}
type Entry = Extract<KnowledgeOp, { action: "confirm" }>
const kinds = Object.keys(materialLabels) as MaterialKind[]
const directoryLabel = (directory: string) => (directory === "." ? "工程根目录" : directory)
const time = (raw: string) => new Date(raw).toLocaleString("zh-CN", { hour12: false })

function Permissions({ view, busy, send }: Common) {
  const [directory, setDirectory] = useState(".")
  const [include, recurse] = useState(false)
  const [types, setTypes] = useState<MaterialKind[]>([])
  const [writes, allowWrites] = useState(false)
  const directories = view.directories.filter(
    (d) =>
      d.directory === directory || (include && (directory === "." || d.directory.startsWith(directory + "/")))
  )
  const count = (kind: MaterialKind) => directories.reduce((n, row) => n + (row.counts[kind] || 0), 0)
  const selected = types.filter((kind) => count(kind) > 0)
  const files = selected.reduce((n, kind) => n + count(kind), 0)
  const grant = async () => {
    if (
      await send({
        action: "grant",
        directory,
        directories: directories.map((d) => d.directory),
        kinds: selected,
        writes: selected.includes("code") && writes
      })
    ) {
      setTypes([])
      allowWrites(false)
    }
  }
  return (
    <>
      <section>
        <label>
          <input type="checkbox" checked={view.autoRead} disabled={busy}
            onChange={e=>send({action:"autoRead",enabled:e.target.checked})}/>
          自动读取当前项目
        </label>
        <p>在本机检索当前目标的源码和项目文档，只将相关内容交给所选模型。关闭后只保留手动授权。修改源码仍需单独授权。</p>
      </section>
      <section>
        <h3>手动授权</h3>
        {view.autoRead && <p>确认后将切换为手动范围，只读取已授权的目录和类型。可随时重新开启自动读取。</p>}
        <p>仅本工程生效。授权后，对话可以引用所选目录中这些类型的文件，包括日后新增的同类文件。</p>
        <label className="kn-field">
          选择目录
          <select
            value={directory}
            onChange={(e) => {
              setDirectory(e.target.value)
              setTypes([])
              recurse(false)
              allowWrites(false)
            }}
          >
            {view.directories.map((d) => (
              <option key={d.directory} value={d.directory}>
                {directoryLabel(d.directory)}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input type="checkbox" checked={include} onChange={(e) => recurse(e.target.checked)} />
          包含现有子目录，新增目录另行授权
        </label>
        <div className="kn-kinds">
          {kinds.map((kind) => {
            const n = count(kind)
            return (
              <label key={kind} className={!n ? "kn-muted" : ""}>
                <input
                  type="checkbox"
                  checked={!!n && types.includes(kind)}
                  disabled={!n}
                  onChange={(e) => {
                    setTypes(e.target.checked ? [...types, kind] : types.filter((k) => k !== kind))
                    if (kind === "code") allowWrites(false)
                  }}
                />
                <span>{materialLabels[kind]}</span>
                <small>{n}</small>
              </label>
            )
          })}
        </div>
        {selected.includes("code") && (
          <label>
            <input type="checkbox" checked={writes} onChange={(e) => allowWrites(e.target.checked)} />
            允许任务修改受本地 SVN 保护的工程源码
          </label>
        )}
        <div className="kn-line">
          <small>
            已选 {directories.length} 个目录 · {files} 个文件
          </small>
          <button className="kn-primary" disabled={!files || busy} onClick={grant}>
            <Glyph icon="shield" size={15} />
            确认授权
          </button>
        </div>
      </section>
      <section>
        <h3>可用资料 · {view.authorized} 个文件</h3>
        {!view.grants.length && <p>未添加手动授权。授权记录只保存在本机。</p>}
        {view.grants.map((g) => (
          <div key={g.id} className="kn-row">
            <div className="kn-line">
              <b>
                {directoryLabel(g.directory)}
                {g.directories.length > 1 ? " 等 " + g.directories.length + " 个目录" : ""}
              </b>
              <button disabled={busy} onClick={() => send({ action: "revoke", id: g.id })}>
                撤销
              </button>
            </div>
            <div>{g.kinds.map((k) => materialLabels[k]).join("、")}</div>
            <small>
              {g.writes ? "可申请修改源码" : "只读"} · {time(g.time)}
            </small>
          </div>
        ))}
        {(view.autoRead || view.grants.length > 0) && (
          <>
            {view.grants.length > 0 && <p>撤销时会一并关闭自动读取，其他手动授权仍有效。已发送的内容无法撤回。</p>}
            <details>
              <summary>核对可用文件</summary>
              <pre>{view.files.join("\n") || "当前没有可用文件"}</pre>
            </details>
          </>
        )}
      </section>
    </>
  )
}
function Citation({ source }: { source: Evidence }) {
  return (
    <small title={source.digest}>
      {source.file} · {source.location} · {source.version}
    </small>
  )
}
function Coverage({ p, view }: { p: Project; view: KnowledgeView }) {
  const [scope, filter] = useState("")
  const [query, search] = useState("")
  const [limit, more] = useState(25)
  const sources = view.coverage || []
  const labels = new Map(p.targets.map((t) => [t.id, t.label]))
  const matching = sources.filter(
    (s) =>
      (!scope || (scope === "common" ? !s.targets.length : s.targets.includes(scope))) &&
      (s.file + " " + s.category).toLowerCase().includes(query.trim().toLowerCase())
  )
  if (!sources.length) return null
  return (
    <details>
      <summary>核查已分析来源 · {sources.length}</summary>
      <p>按上次分析时的内容版本显示，仅列出当前仍授权的文件。</p>
      <label className="kn-field">
        所属目标
        <select
          value={scope}
          onChange={(e) => {
            filter(e.target.value)
            more(25)
          }}
        >
          <option value="">全部</option>
          <option value="common">公共或未指定目标</option>
          {p.targets.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
      </label>
      <input
        type="search"
        aria-label="筛选分析来源"
        placeholder="按目录、文件名或分类筛选"
        value={query}
        onChange={(e) => {
          search(e.target.value)
          more(25)
        }}
      />
      {matching.slice(0, limit).map((s) => (
        <div className="kn-row" key={s.file}>
          <b>{s.file}</b>
          <small>
            {s.category} · {s.targets.map((t) => labels.get(t) || t).join("、") || "公共或未指定目标"}
          </small>
          <small>
            {s.version} · {s.findings ? s.findings + " 条候选" : "未匹配明确数值"}
          </small>
        </div>
      ))}
      {!matching.length && <p>没有匹配的来源。</p>}
      {matching.length > limit && <button onClick={() => more(limit + 25)}>查看更多来源</button>}
    </details>
  )
}
function Scope({ p, view }: { p: Project; view: KnowledgeView }) {
  return (
    <section>
      <div className="kn-line">
        <h3>本机识别</h3>
        <small>
          {p.targets.length} 个目标 · {p.files.length} 个工程文件
        </small>
      </div>
      {p.targets.map((t) => (
        <div key={t.id} className="kn-row">
          <div className="kn-line">
            <b>{t.label}</b>
            {p.active === t.id && <em>当前目标</em>}
          </div>
          <small>{t.project}</small>
          <dl>
            <dt>芯片</dt>
            <dd>{t.device || "未声明"}</dd>
            <dt>编译器</dt>
            <dd>
              {t.backend} {t.toolVersion}
            </dd>
            <dt>Flash</dt>
            <dd>{flashText(t) || "未声明"}</dd>
            {!!t.linker && (
              <>
                <dt>链接配置</dt>
                <dd>{t.linker}</dd>
              </>
            )}
          </dl>
        </div>
      ))}
      {!p.targets.length && <p>尚未找到可构建的目标，可继续查看工程资料。</p>}
      {p.issues.map((msg, i) => (
        <p className="kn-alert" key={i}>
          {msg}
        </p>
      ))}
      <details>
        <summary>资料目录 · {view.directories.length}</summary>
        {view.directories.map(({ directory, counts }) => (
          <div className="kn-line" key={directory}>
            <span>{directoryLabel(directory)}</span>
            <small>{Object.values(counts).reduce((n, v) => n + v, 0)} 个文件</small>
          </div>
        ))}
      </details>
    </section>
  )
}
function Suggestions({
  view,
  edit
}: {
  view: KnowledgeView
  edit: (s: Suggestion, resolve: boolean) => void
}) {
  const [filter, setFilter] = useState("")
  const [limit, more] = useState(20)
  const analysis = view.analysis
  if (!analysis) return null
  const conflicts = new Set(view.conflicts.map((c) => c.key))
  const list = analysis.suggestions.filter(
    (s) => !conflicts.has(s.key) && (s.key + " " + s.source.file).toLowerCase().includes(filter.toLowerCase())
  )
  return (
    <>
      {view.conflicts.length > 0 && (
        <section>
          <h3>待核对的冲突 · {view.conflicts.length}</h3>
          <p>同一项有不同取值。核对来源后按目标确认，在此之前暂停当前目标的自动改动。</p>
          {view.conflicts.map((c) => (
            <div className="kn-row" key={c.key}>
              <b>{c.key}</b>
              <p className="kn-alert">{c.impact}</p>
              <div className="kn-compare">
                {c.evidence.map((s, i) => (
                  <div key={i}>
                    <b>{s.value}</b>
                    <Citation source={s.source} />
                    <button onClick={() => edit(s, true)}>采用此依据</button>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </section>
      )}
      <section>
        <h3>候选知识 · {list.length}</h3>
        <p>
          仅提取明确赋值的宏和表格项。条件编译、别名和表达式需人工核对。未确认的候选不会自动写入项目记忆。
        </p>
        <input
          type="search"
          aria-label="筛选候选"
          placeholder="按名称或来源筛选"
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value)
            more(20)
          }}
        />
        {list.slice(0, limit).map((s, i) => (
          <div key={i} className="kn-row">
            <div className="kn-line">
              <b>
                {s.key} = {s.value}
              </b>
              <button onClick={() => edit(s, false)}>核对</button>
            </div>
            <Citation source={s.source} />
          </div>
        ))}
        {list.length > limit && <button onClick={() => more(limit + 30)}>查看更多</button>}
      </section>
    </>
  )
}
function Facts({
  view,
  p,
  busy,
  send,
  draft,
  setDraft
}: Common & {
  p: Project
  draft: Entry
  setDraft: (entry: Entry) => void
}) {
  const [chosen, select] = useState<string[]>([])
  const [confirm, setConfirm] = useState(false)
  const [remove, setRemove] = useState("")
  const selected = view.facts.filter(
    (f) => chosen.includes(f.id) && !f.stale && !view.conflicts.some((c) => c.key === f.key)
  )
  const update = (data: Partial<Entry>) => setDraft({ ...draft, ...data })
  const submit = async () => {
    if (await send(draft)) setDraft(blank())
  }
  const save = async () => {
    if (await send({ action: "export", ids: selected.map((f) => f.id) })) {
      select([])
      setConfirm(false)
    }
  }
  return (
    <>
      <section>
        <h3>{draft.resolve ? "确认冲突处理结果" : "记录确认知识"}</h3>
        <p>
          {draft.resolve
            ? "本次将记录冲突双方的来源和你确认的取值。任一来源变化后需重新核对。"
            : "新任务只继承来源有效的确认记录。同名内容以当前目标的记录为准。"}
        </p>
        {draft.resolve && !p.active && <p className="kn-alert">请先选择目标，再确认冲突的处理结果。</p>}
        <label className="kn-field">
          名称
          <input
            maxLength={100}
            value={draft.key}
            disabled={draft.resolve}
            placeholder="例如，采样周期"
            onChange={(e) => update({ key: e.target.value })}
          />
        </label>
        <label className="kn-field">
          内容
          <textarea
            rows={2}
            maxLength={1500}
            value={draft.value}
            onChange={(e) => update({ value: e.target.value })}
          />
        </label>
        <label className="kn-field">
          适用范围
          <select
            disabled={draft.resolve}
            value={draft.scope}
            onChange={(e) => update({ scope: e.target.value as Entry["scope"] })}
          >
            <option value="project">工程公共</option>
            <option value="target" disabled={!p.active}>
              仅当前目标
            </option>
          </select>
        </label>
        <label className="kn-field">
          来源文件
          <input
            list="kn-sources"
            placeholder="输入已授权文件的相对路径"
            autoComplete="off"
            value={draft.file}
            disabled={!!draft.digest}
            onChange={(e) => update({ file: e.target.value })}
          />
          <datalist id="kn-sources">
            {view.files
              .filter((f) => f.toLowerCase().includes(draft.file.toLowerCase()))
              .slice(0, 60)
              .map((f) => (
                <option key={f} value={f} />
              ))}
          </datalist>
        </label>
        <label className="kn-field">
          位置
          <input
            maxLength={120}
            value={draft.location}
            placeholder="页码、表名、行号或章节"
            onChange={(e) => update({ location: e.target.value })}
          />
        </label>
        {draft.digest && <small>来源版本 {draft.digest.slice(0, 10)}</small>}
        {view.facts.some(
          (f) =>
            f.key === draft.key.trim().toUpperCase() &&
            f.target === (draft.scope === "target" ? p.active : "")
        ) && <p className="kn-alert">将更新同一范围内的同名记录。</p>}
        <div className="kn-line">
          <button onClick={() => setDraft(blank())}>清空</button>
          <button
            className="kn-primary"
            disabled={
              busy ||
              !draft.key.trim() ||
              !draft.value.trim() ||
              !draft.location.trim() ||
              !view.files.includes(draft.file) ||
              (draft.scope === "target" && !p.active)
            }
            onClick={submit}
          >
            确认并保存在本机
          </button>
        </div>
      </section>
      <section>
        <h3>已确认 · {view.facts.length}</h3>
        {!view.facts.length && <p>暂无记录。可先深度分析，再逐项确认。</p>}
        {view.facts.map((fact) => {
          const pending = fact.stale || (view.conflicts.some((c) => c.key === fact.key) ? "资料冲突" : "")
          return (
            <div className="kn-row" key={fact.id}>
              <div className="kn-line">
                <label>
                  <input
                    type="checkbox"
                    disabled={!!pending}
                    checked={!pending && chosen.includes(fact.id)}
                    onChange={(e) => {
                      select(e.target.checked ? [...chosen, fact.id] : chosen.filter((v) => v !== fact.id))
                      setConfirm(false)
                    }}
                  />
                  <b>{fact.key}</b>
                </label>
                <small>{fact.target ? "当前目标" : "工程公共"}</small>
              </div>
              <div className="kn-value">{fact.value}</div>
              {pending && <p className="kn-alert">{pending} · 待复核，已暂停引用</p>}
              {fact.sources.map((s, i) => (
                <Citation source={s} key={i} />
              ))}
              <div className="kn-line">
                <small>{time(fact.time)}</small>
                <div>
                  <button
                    onClick={() =>
                      setDraft({
                        action: "confirm",
                        file: fact.sources[0].file,
                        location: fact.sources[0].location,
                        value: fact.value,
                        key: fact.key,
                        scope: fact.target ? "target" : "project"
                      })
                    }
                  >
                    复核
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => {
                      if (remove === fact.id) {
                        send({ action: "forget", id: fact.id })
                        setRemove("")
                      } else setRemove(fact.id)
                    }}
                  >
                    {remove === fact.id ? "确认移除" : "移除"}
                  </button>
                </div>
              </div>
            </div>
          )
        })}
        {!!view.facts.length &&
          (!confirm ? (
            <button disabled={busy || !selected.length} onClick={() => setConfirm(true)}>
              保存所选到工程 .ambai（{selected.length}）
            </button>
          ) : (
            <>
              <p>将在工程的 .ambai 目录写入独立 JSON 快照，包含选中内容和来源。不会保存聊天或本机授权。</p>
              <p>{selected.map((f) => f.key).join("、")}</p>
              <div className="kn-line">
                <button onClick={() => setConfirm(false)}>取消</button>
                <button className="kn-primary" disabled={busy || !selected.length} onClick={save}>
                  确认写入工程
                </button>
              </div>
            </>
          ))}
        {view.exported && <p role="status">已保存到 {view.exported}</p>}
      </section>
    </>
  )
}
const noteStatus = {
  verified: "已核实", derived: "已核实·派生", review: "待核实", stale: "已失效",
  edited: "已编辑", conflict: "有冲突", disabled: "已停用"
} satisfies Record<FactNoteView["status"], string>

function NoteRow({ note, busy, send }: Pick<Common,"busy"|"send"> & { note: FactNoteView }) {
  const [pending, setPending] = useState<"disableNote"|"exportNote">()
  const verified = note.status === "verified" || note.status === "derived"
  const exporting = pending === "exportNote"
  return (
    <details className="kn-note" onToggle={e => { if (!e.currentTarget.open) setPending(undefined) }}>
      <summary>
        <b>{note.key}</b>
        <span>{[note.value, note.unit].filter(Boolean).join(" ")}</span>
        <small data-status={note.status}>{noteStatus[note.status]}</small>
      </summary>
      <div className="kn-note-details">
        <div className="kn-value">{note.answer}</div>
        <dl>
          {!!note.sources.length && <>
            <dt>来源</dt>
            <dd>{note.sources.map(({ file, line }, i) => <div key={i}>{file}:{line}</div>)}</dd>
          </>}
          {!!note.aliases.length && <><dt>相关问法</dt><dd>{note.aliases.join("  ·  ")}</dd></>}
          <dt>记录时间</dt><dd>{time(note.time)}</dd>
        </dl>
        {note.body && <details><summary>查看 Markdown 原文</summary><pre>{note.body}</pre></details>}
        <div className="kn-line kn-note-actions">
          {pending ? <>
            <span>{exporting ? "将这条笔记及来源写入当前工程的 .ambai 目录。" : "停用后，A宝 将不再直接引用这条笔记。原文仍保留。"}</span>
            <div>
              <button onClick={() => setPending(undefined)}>取消</button>
              <button className="kn-primary" disabled={busy} onClick={() => {
                void send({action: pending, id: note.id})
                setPending(undefined)
              }}>{exporting ? "确认写入工程" : "确认停用"}</button>
            </div>
          </> : <>
            {!verified && <span>当前不用于直接回答</span>}
            <div>
              {note.status !== "disabled" && <button disabled={busy} onClick={() => setPending("disableNote")}>停用</button>}
              {verified && <button className="kn-primary" disabled={busy} onClick={() => setPending("exportNote")}>导出 Markdown</button>}
            </div>
          </>}
        </div>
      </div>
    </details>
  )
}

export function FactNotes({ view, busy, send }: Common) {
  const [query, setQuery] = useState("")
  const [feedback, setFeedback] = useState("")
  const { notes = [], noteFolder } = view
  const term = query.trim().toLowerCase()
  const matches = !term ? notes : notes.filter(n =>
    [n.key, n.answer, n.value + " " + n.unit, noteStatus[n.status], ...n.aliases, ...n.sources.map(s => s.file), n.body]
      .some(field => field.toLowerCase().includes(term)))
  const copy = async () => {
    if (!noteFolder) return
    try {
      await navigator.clipboard.writeText(noteFolder)
      setFeedback("路径已复制")
    } catch {
      setFeedback("请手动选择路径复制")
    }
  }
  return (
    <section className="kn-notes">
      <div className="kn-line">
        <h3>事实笔记 · {notes.length}</h3>
        {noteFolder && <details className="kn-note-folder">
          <summary>本机目录</summary>
          <div className="kn-line">
            <code>{noteFolder}</code>
            <button onClick={copy}>复制路径</button>
            <span role="status">{feedback}</span>
          </div>
        </details>}
      </div>
      {view.exported?.endsWith(".md") && <p role="status">已保存到 {view.exported}</p>}
      {!notes.length ? <p>暂无笔记。向 A宝 询问当前项目的参数时，有来源的事实会自动记录在本机。</p> : <>
        <input type="search" placeholder="搜索笔记、问法或来源文件" aria-label="搜索事实笔记" value={query}
          onChange={e => setQuery(e.target.value)} />
        {!matches.length && <p>未找到匹配的笔记。</p>}
        {matches.map(note => (
          <NoteRow key={note.id + note.status + note.time} note={note} busy={busy} send={send} />
        ))}
      </>}
    </section>
  )
}

const blank = (): Entry => ({
  action: "confirm",
  key: "",
  value: "",
  location: "",
  file: "",
  scope: "project"
})
export function Knowledge({
  p,
  initial = "knowledge"
}: {
  p: Project
  initial?: "knowledge" | "permissions"
}) {
  return <KnowledgePanel key={JSON.stringify([p.token,p.active,initial])} p={p} initial={initial} />
}
function KnowledgePanel({p,initial}: {p: Project; initial: "knowledge" | "permissions"}) {
  const [tab, setTab] = useState<Tab>(initial)
  const [view, show] = useState<KnowledgeView>()
  const [action, setAction] = useState("")
  const [error, fail] = useState("")
  const [draft, setDraft] = useState<Entry>(blank)
  const scroll = useRef<HTMLDivElement>(null)
  const seq = useRef(0)
  const select = (value: Tab) => {
    setTab(value)
    fail("")
    scroll.current?.scrollTo(0, 0)
  }
  const send = async (op: KnowledgeOp) => {
    const current = ++seq.current
    setAction(op.action)
    fail("")
    try {
      const next = await window.ambai.call("knowledge", op, p.token)
      if (current !== seq.current) return false
      show(next)
      return true
    } catch (e) {
      if (current === seq.current)
        fail(String(e instanceof Error ? e.message : e).replace(/^.*Error:\s*/, ""))
      return false
    } finally {
      if (current === seq.current) setAction("")
    }
  }
  useEffect(() => {
    void send({ action: "inspect" })
  }, [p.token])
  // 重新打开工具时，如果后台分析尚未结束，继续显示进度并在完成后取回结果。
  useEffect(() => {
    if (!view?.progress || action) return
    const timer = window.setTimeout(() => void send({ action: "inspect" }), 3000)
    return () => window.clearTimeout(timer)
  }, [view, action])
  const edit = (s: Suggestion, resolve: boolean) => {
    setDraft({
      action: "confirm",
      key: s.key,
      value: s.value,
      scope: resolve || s.targets.length ? "target" : "project",
      file: s.source.file,
      location: s.source.location,
      digest: s.source.digest,
      resolve
    })
    select("facts")
  }
  const busy = !!action
  const deep = action === "deep" || !!view?.progress
  const analysis = view?.analysis
  return (
    <div className="kn-panel" data-view={tab}>
      <div className="kn-tabs">
        {(["knowledge", "permissions", "facts", "notes"] as const).map((value, i) => (
          <button key={value} aria-pressed={tab === value} onClick={() => select(value)}>
            {["工程分析", "资料授权", "确认知识", "事实笔记"][i]}
          </button>
        ))}
        <button
          className="kn-refresh"
          disabled={busy}
          title="刷新并核对来源"
          aria-label="刷新并核对来源"
          onClick={() => send({ action: "inspect" })}
        >
          <Glyph icon="replay" />
        </button>
      </div>
      {error && (
        <div role="alert" className="kn-error">
          {error}
        </div>
      )}
      {deep && (
        <div className="kn-line kn-running">
          <span role="status">{view?.progress || "正在本机分析授权范围内的资料…"}</span>
          <button disabled={action === "cancel"} onClick={() => send({ action: "cancel" })}>
            停止
          </button>
        </div>
      )}
      <div ref={scroll} className="kn-body">
        {!view && busy && <p>正在识别工程…</p>}
        {view?.warnings.map((w, i) => (
          <p key={i} className="kn-alert">
            {w}
          </p>
        ))}
        {view && tab === "permissions" && <Permissions view={view} send={send} busy={busy} />}
        {view && tab === "notes" && <FactNotes view={view} send={send} busy={busy} />}
        {view && tab === "knowledge" && (
          <>
            <section>
              <div className="kn-line">
                <h3>{view.authorized ? "已授权 " + view.authorized + " 个文件" : "只在本机识别"}</h3>
                <button
                  className="kn-primary"
                  disabled={busy || deep}
                  onClick={() => (view.authorized ? send({ action: "deep" }) : select("permissions"))}
                >
                  <Glyph icon="review" size={15} />
                  深度分析
                </button>
              </div>
              <p>
                {!view.authorized && "首次使用请先选择资料范围。"}
                深度分析在本机检查授权范围内的源码、协议和硬件资料，不调用模型。
              </p>
              {view.conflicts.length > 0 && (
                <p className="kn-alert">
                  有 {view.conflicts.length} 项冲突待核对，已暂停当前目标的自动改动。
                </p>
              )}
              {analysis && (
                <>
                  <small>
                    {time(analysis.time)} · 已分析 {analysis.count} 个，跳过 {analysis.skipped} 个
                  </small>
                  <p>
                    {Object.entries(analysis.categories)
                      .map(([key, count]) => key + " " + count)
                      .join("　")}
                  </p>
                  <Coverage p={p} view={view} />
                  {!!analysis.issues.length && (
                    <details>
                      <summary className="kn-alert">部分内容未完整提取</summary>
                      {analysis.issues.map((msg, i) => (
                        <p key={i}>{msg}</p>
                      ))}
                    </details>
                  )}
                </>
              )}
            </section>
            <Scope view={view} p={p} />
            <Suggestions view={view} edit={edit} />
          </>
        )}
        {view && tab === "facts" && (
          <Facts
            p={p}
            busy={busy}
            view={view}
            send={send}
            draft={draft}
            setDraft={(entry) => {
              if (entry.key && entry.file && entry.key !== draft.key) scroll.current?.scrollTo(0, 0)
              setDraft(entry)
            }}
          />
        )}
      </div>
    </div>
  )
}
