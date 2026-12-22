import { useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import type { AgentExtensions, AgentExtensionsState, AgentTask, TaskSummary } from "../../shared/agent"
import { taskInProject } from "../../shared/agent"
import type { AgentCatalog } from "../../shared/agentCli"
import { attachmentLimits } from "../../shared/attachments"
import { useIDE } from "../store"
import { Glyph } from "./ComposerIcon"
import "./auxiliary.css"

type Catalog = AgentCatalog & AgentExtensionsState
interface Props {
  tool: string
  tasks: TaskSummary[]
  active?: AgentTask
  close: () => void
  transfer: (summary: string, attachments: string[]) => void
  reference: (text: string) => void
  catalog?: Catalog
  save: (e: AgentExtensions) => void
  error: (msg: string) => void
}
const maxText = 12000
const titles = new Map([
  ["extensions", "技能和 MCP"],
  ["transfer", "将对话转入项目"],
  ["reference", "引用其他任务"]
])

function TextPreview({
  title,
  text,
  change
}: {
  title: string
  text: string
  change: (value: string) => void
}) {
  const id = useId()
  return (
    <>
      <div className="ax-line">
        <label htmlFor={id}>{title}</label>
        <span>
          {text.length} / {maxText}
        </span>
        <button type="button" disabled={!text} onClick={() => change("")}>
          清空
        </button>
      </div>
      <textarea
        id={id}
        value={text}
        maxLength={maxText}
        spellCheck={false}
        onChange={(e) => change(e.target.value)}
      />
    </>
  )
}

function Transfer({ active, transfer, close }: Pick<Props, "transfer" | "close"> & { active: AgentTask }) {
  const messages = active.messages.filter((m) => m.role === "用户")
  const files = Array.from(
    new Map(messages.flatMap((m) => m.attachments || []).map((f) => [f.id, f])).values()
  )
  const fullText = messages
    .map((m) => m.text.trim())
    .filter(Boolean)
    .join("\n\n")
  const [summary, edit] = useState(() => fullText.slice(-4000).replace(/^[\uDC00-\uDFFF]/, ""))
  const [selected, select] = useState<string[]>([])
  const excessive = selected.length > attachmentLimits.count
  return (
    <>
      <div className="ax-body">
        <p>原对话会保留。转入时不发送消息，之后在新任务中提问时会带上以下摘要和勾选的附件。</p>
        <TextPreview title="摘要（可留空）" text={summary} change={edit} />
        <p className="ax-note">
          {fullText.length > 4000
            ? "预填了你最近的 4000 字发言，请核对并补充遗漏的条件。"
            : "摘要预填了你的发言，可直接修改。"}
        </p>
        {files.length > 0 && (
          <>
            <div className="ax-line">
              <strong>附件</strong>
              <span>
                已选 {selected.length} / {files.length}
              </span>
            </div>
            <div className="ax-list">
              {files.map((f) => (
                <div className="ax-file" key={f.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={selected.includes(f.id)}
                      onChange={(e) =>
                        select(e.target.checked ? [...selected, f.id] : selected.filter((id) => id !== f.id))
                      }
                    />
                    <strong>{f.name}</strong>
                    <span>{Math.ceil(f.size / 1024)} KB</span>
                  </label>
                  <details>
                    <summary>预览</summary>
                    {f.kind === "text" ? (
                      <pre>{f.preview}</pre>
                    ) : f.preview.startsWith("data:image/png;base64,") ? (
                      <img alt={f.name} src={f.preview} />
                    ) : (
                      "无法预览"
                    )}
                  </details>
                  {f.warning && <div className="ax-warning">{f.warning}</div>}
                </div>
              ))}
            </div>
            {excessive && (
              <p className="ax-warning" role="alert">
                每次最多带入 {attachmentLimits.count} 个附件。
              </p>
            )}
          </>
        )}
      </div>
      <div className="ax-footer">
        <button onClick={close}>取消</button>
        <button className="ax-primary" disabled={excessive} onClick={() => transfer(summary, selected)}>
          选择项目并转入
        </button>
      </div>
    </>
  )
}

function Reference({ tasks, active, reference, close, error }: Props) {
  const p = useIDE((s) => s.p)
  const token = p?.token || ""
  const [id, select] = useState("")
  const [text, edit] = useState("")
  const [warning, warn] = useState("")
  const [loading, wait] = useState(false)
  const options = tasks.filter((t) => t.id !== active?.id && taskInProject(t, p))
  const current = options.find((t) => t.id === id)
  useEffect(() => {
    if (!id) return
    // 快速换任务或关窗后，迟到的预览不能覆盖后选的文本。
    let live = true
    window.ambai
      .call("agentReference", { id }, token)
      .then(
        (value) => {
          if (!live) return
          edit(value)
          if (!value.trim()) warn("这条任务暂无可引用的内容。")
        },
        (e) => {
          if (!live) return
          const msg = String(e).replace(/^Error: Error invoking remote method '[^']+': (Error: )?/, "")
          warn(msg)
          error(msg)
        }
      )
      .finally(() => {
        if (live) wait(false)
      })
    return () => {
      live = false
    }
  }, [id, token])
  return (
    <>
      <div className="ax-body">
        <p>
          {p ? "从项目「" + p.title + "」的其他任务中选择内容。" : "从其他普通对话中选择内容。"}
          添加后仍可在输入框中修改，不会自动发送。
        </p>
        {options.length ? (
          <>
            <label className="ax-select">
              来源任务
              <select
                value={id}
                onChange={(e) => {
                  const next = e.target.value
                  warn("")
                  edit("")
                  wait(!!next)
                  select(next)
                }}
              >
                <option value="">请选择任务</option>
                {options.map((t) => {
                  const target = p?.targets.find((item) => item.id === t.target)?.label || t.target
                  const when = new Date(t.updated)
                  return (
                    <option key={t.id} value={t.id}>
                      {t.title}
                      {target && " · " + target}
                      {!Number.isNaN(when.getTime()) && " · " + when.toLocaleString("zh-CN")}
                    </option>
                  )
                })}
              </select>
            </label>
            {loading && <p role="status">正在读取任务内容…</p>}
            {warning && (
              <p className="ax-warning" role="alert">
                {warning}
              </p>
            )}
            {current && !loading && !warning && <TextPreview title="引用内容" text={text} change={edit} />}
          </>
        ) : (
          <p className="ax-empty">没有其他可引用的任务</p>
        )}
      </div>
      <div className="ax-footer">
        <button onClick={close}>取消</button>
        <button
          className="ax-primary"
          disabled={!current || loading || !!warning || !text.trim() || text.length > maxText}
          onClick={() => reference(text)}
        >
          添加到输入框
        </button>
      </div>
    </>
  )
}

const kinds = ["skills", "mcp"] as const
function Extensions({
  catalog,
  save,
  close,
  title
}: Pick<Props, "save" | "close"> & { catalog: Catalog; title: string }) {
  const [chosen, choose] = useState(catalog.enabled)
  const [kind, show] = useState<keyof AgentExtensions>("skills")
  const [query, search] = useState("")
  const valid = (k: keyof AgentExtensions) =>
    catalog[k].filter((item) => !item.disabled && chosen[k].includes(item.id)).map((item) => item.id)
  const selected = { skills: valid("skills"), mcp: valid("mcp") }
  const missing = kinds.some((k) => chosen[k].length > selected[k].length)
  const changed = kinds.some(
    (k) =>
      selected[k].length !== catalog.enabled[k].length ||
      selected[k].some((id) => !catalog.enabled[k].includes(id))
  )
  const excessive = kinds.some((k) => selected[k].length > 120)
  const items = catalog[kind].filter((item) =>
    (item.name + " " + item.id + " " + item.description).toLowerCase().includes(query.trim().toLowerCase())
  )
  return (
    <>
      <div className="ax-body">
        <p>
          仅为 <strong>{title}</strong> 启用。输入 / 可选择技能，工具仍受项目权限限制。此处不修改本机配置。
        </p>
        {catalog.warning && <p className="ax-warning">{catalog.warning}</p>}
        {missing && <p className="ax-warning">部分已选项目已失效或未能加载，保存会移除这些选择。</p>}
        <div className="ax-filter">
          {kinds.map((k) => (
            <button
              key={k}
              aria-pressed={k === kind}
              onClick={() => {
                show(k)
                search("")
              }}
            >
              {k === "skills" ? "技能" : "MCP"} · {selected[k].length} / {catalog[k].length}
            </button>
          ))}
          <input
            type="search"
            aria-label="搜索技能或 MCP"
            placeholder="搜索名称或说明"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </div>
        {items.length ? (
          <div className="ax-list">
            {items.map((item) => (
              <label className="ax-option" key={item.id} data-disabled={item.disabled || undefined}>
                <input
                  type="checkbox"
                  disabled={item.disabled}
                  checked={selected[kind].includes(item.id)}
                  onChange={(e) =>
                    choose({
                      ...chosen,
                      [kind]: e.target.checked
                        ? [...chosen[kind], item.id]
                        : chosen[kind].filter((id) => id !== item.id)
                    })
                  }
                />
                <span>
                  <strong>
                    {kind === "skills" ? "/" : ""}
                    {item.name}
                  </strong>
                  {item.name !== item.id && (
                    <code title={item.id}>
                      {/^[a-f0-9]{64}$/i.test(item.id) ? item.id.slice(0, 10) + "…" : item.id}
                    </code>
                  )}
                  {item.description && <span className="ax-note">{item.description}</span>}
                </span>
                {item.disabled && <span className="ax-warning">不可用</span>}
              </label>
            ))}
          </div>
        ) : (
          <p className="ax-empty">
            {query ? "没有匹配的内容" : "本机尚未发现可列出的" + (kind === "skills" ? "技能" : " MCP 服务")}
          </p>
        )}
      </div>
      {changed && (
        <div className="ax-consequence" role="status">
          {excessive
            ? "技能和 MCP 各最多启用 120 项。"
            : "保存会停止本项目正在执行的任务，并清空这些任务的排队消息。"}
        </div>
      )}
      <div className="ax-footer">
        <button onClick={close}>取消</button>
        <button className="ax-primary" disabled={!changed || excessive} onClick={() => save(selected)}>
          保存项目设置
        </button>
      </div>
    </>
  )
}

export function Auxiliary(props: Props) {
  const { tool, active, close, catalog } = props
  const p = useIDE((s) => s.p)
  const dialog = useRef<HTMLDialogElement>(null)
  const title = titles.get(tool)
  const heading = useId()
  useLayoutEffect(() => {
    const el = dialog.current
    if (!el) return
    el.showModal()
    return () => el.close()
  }, [title])
  if (!title) return null
  return (
    <dialog
      ref={dialog}
      className="ax-dialog"
      aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault()
          close()
        }
      }}
    >
      <div className="ax-head">
        <h2 id={heading}>{title}</h2>
        <button aria-label="关闭" onClick={close}>
          <Glyph icon="close" />
        </button>
      </div>
      {tool === "extensions" ? (
        !p ? (
          <p className="ax-empty">请先选择项目，再为项目启用技能和 MCP。</p>
        ) : catalog ? (
          <Extensions key={p.token} {...props} title={p.title} catalog={catalog} />
        ) : (
          <p className="ax-empty" role="status">
            正在读取本机配置…
          </p>
        )
      ) : tool === "transfer" ? (
        active && !active.entry ? (
          <Transfer key={active.id} {...props} active={active} />
        ) : (
          <p className="ax-empty">请选择需要转入项目的普通对话。</p>
        )
      ) : (
        <Reference key={(p?.token || "") + active?.id} {...props} />
      )}
    </dialog>
  )
}
