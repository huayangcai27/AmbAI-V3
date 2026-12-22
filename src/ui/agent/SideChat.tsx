import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { create } from "zustand"
import { taskInProject, type AgentTask, type SideConversation } from "../../shared/agent"
import { confirmAction, get, invoke, useIDE } from "../store"
import { Glyph } from "./ComposerIcon"
import { MessageText } from "./Conversation"
import { change, closePanel, current, openAccount, update, useAgent } from "./session"
import "./side-chat.css"

// 只暂存本窗口的未发送文字。问答记录由主进程按任务保存，不能混入主任务消息或草稿。
const useDrafts = create<Record<string, { text: string }>>(() => ({}))
function draft(id: string, value: string) {
  useDrafts.setState((old) => {
    const next = { ...old }
    if (value) next[id] = { text: value }
    else delete next[id]
    return next
  }, true)
}

function active(task: AgentTask) {
  const p = get().p
  return current().task?.id === task.id && taskInProject(task, p) && task.target === (p?.active || "")
}

export function quoteFromChat(task:AgentTask,text:string,side:boolean){
  if (!active(task) || current().opening || current().sending) return "请等待当前操作结束。"
  if(!side)return quote(task,text,"对话选段")
  return appendSide(task.id,"【对话选段】\n> "+text.replace(/\r\n?|\n/g,"\n> ")+"\n\n")
}
export function appendSide(id:string,block:string){
  const value=[useDrafts.getState()[id]?.text,block].filter(Boolean).join("\n\n")
  if(value.length>64000)return "加入后超过 64,000 字，请缩短选段。"
  draft(id,value)
  requestAnimationFrame(()=>document.querySelector<HTMLTextAreaElement>(".side-chat textarea")?.focus())
  return ""
}
function quote(task: AgentTask, text: string,label="侧边对话引用") {
  if (!active(task) || current().opening || current().sending) return
  const before = current().draft.text
  // 与主任务的引用解析一致，正文每行都明确标记为资料，另留空行供用户写入指令。
  const block = "【"+label+"】\n> " + text.replace(/\r\n?|\n/g, "\n> ") + "\n\n"
  const value = before ? before + "\n\n" + block : block
  if (value.length > 64000) return "引用后主任务将超过 64,000 字，请选择需要的文字复制。"
  change({ text: value })
  update({ maximized: false })
  requestAnimationFrame(() => {
    if (!active(task) || current().settings || current().dialog || current().accountOpen) return
    const field = document.querySelector<HTMLTextAreaElement>(".aw-talk .ac-compose textarea")
    if (!field) return
    if (!field.checkVisibility()) closePanel()
    requestAnimationFrame(() => {
      if (!field.isConnected || !active(task) || !field.checkVisibility()) return
      field.focus()
      field.setSelectionRange(value.length, value.length)
      field.scrollTop = field.scrollHeight
    })
  })
  return ""
}

type Operation = "ask" | "stop" | "clear" | "get"

export function SideChat({ task }: { task: AgentTask }) {
  const { id } = task
  const p = useIDE((s) => s.p)
  const inScope = taskInProject(task, p) && task.target === (p?.active || "")
  const { draft: main, catalog, opening, sending } = useAgent()
  const local = useDrafts((d) => d[id])
  const text = local?.text || ""
  const [chat, show] = useState<SideConversation>()
  const [busy, mark] = useState<Operation>()
  const [error, report] = useState("")
  const [question, asking] = useState("")
  const ticket = useRef(0)
  const waiting = useRef(false)
  const scroller = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const follow = useRef(true)
  const pending = question || chat?.pending
  const { model, effort } = main.options
  const account = catalog?.account
  const needsLogin = catalog?.company && !account?.models.length
  const service = account?.external
    ? "外网" + (account.baseUrl ? " · " + new URL(account.baseUrl).host : "")
    : account ? "内网" : ""
  const label = [service, model || catalog?.defaultModel || "默认模型"].filter(Boolean).join(" · ")

  async function run(action: Operation) {
    if (!active(task)) return
    const serial = ++ticket.current
    const ask = action === "ask"
    const prompt = ask ? text.trim() : ""
    waiting.current = action === "get"
    if (ask) {
      follow.current = true
      asking(prompt)
    }
    report("")
    mark(action)
    try {
      const result = await invoke("agentSide", ask ? { id, action, text: prompt, model, effort } : { id, action })
      // 收起面板不丢问题。只清除已成功回答的那份草稿，不能覆盖重开后输入的新内容。
      if (ask && !result.error && useDrafts.getState()[id] === local) draft(id, "")
      if (serial !== ticket.current) return
      waiting.current = !!result.pending
      show(result)
      report(result.error || "")
    } catch (cause) {
      if (serial !== ticket.current) return
      waiting.current = false
      report(String(cause).replace(/^Error: (?:Error invoking remote method '[^']+': (?:Error: )?)?/, ""))
    } finally {
      if (serial === ticket.current) {
        mark(undefined)
        asking("")
      }
    }
  }

  useEffect(() => {
    if (!inScope) return
    // 面板重开时主进程可能仍在回答。仅在等待这条回复时补读，忽略主任务的其他进展事件。
    const off = window.ambai.subscribe((e) => {
      if (waiting.current && e.type === "agent" && e.message === id) void run("get")
    })
    void run("get")
    return () => {
      off()
      ++ticket.current
    }
  }, [id, inScope, p?.token])

  useLayoutEffect(() => {
    const pane = scroller.current
    if (pane && follow.current) pane.scrollTop = pane.scrollHeight
  }, [chat, pending])

  function send() {
    if (!chat || busy || pending || opening || !active(task) || !text.trim()) return
    if (needsLogin) return openAccount(true)
    void run("ask")
  }

  function clear() {
    confirmAction("清空侧边对话", "仅删除这个任务的侧边问答记录。主任务、已引用的文字和未发出的草稿都会保留。", "清空", () => {
      if (active(task)) void run("clear")
    })
  }

  return (
    <section className="side-chat" data-tool-panel="sideChat">
      {!inScope ? (
        <p className="side-note">请重新打开原工程和目标，再查看该任务的侧边对话。</p>
      ) : (
        <>
          <div className="side-head">
            <span title={task.title}>{task.title}</span>
            <button data-side-chat="clear" disabled={!!busy || !!pending || opening || !(chat?.messages.length || chat?.error)} onClick={clear}>
              清空记录
            </button>
          </div>
          <div className="side-thread ac-thread">
            <div
              className="ac-scroll"
              role="log"
              aria-label="侧边对话记录"
              ref={scroller}
              tabIndex={0}
              onScroll={({ currentTarget: el }) => {
                follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 60
              }}
            >
              {!chat && !error && <p className="side-note">正在读取侧边对话…</p>}
              {chat && !chat.messages.length && !pending && (
                <div className="side-intro">
                  <strong>围绕当前任务追问</strong>
                  <p>侧边对话只回答问题，不会改动工程或打断主任务。需要带回某条回答时，点击“引用到主任务”，检查草稿后再发送。</p>
                </div>
              )}
              {chat?.messages.map((m, i) => (
                <article key={m.time + i} className={m.role === "用户" ? "ac-user" : "side-answer"}>
                  {m.role === "助手" && <strong>AmbAI</strong>}
                  <div className="ac-body">
                    <MessageText text={m.text} />
                  </div>
                  {m.role === "助手" && (
                    <button
                      data-side-chat="quote"
                      disabled={opening || sending}
                      title="只添加到主任务草稿"
                      onClick={() => report(quote(task, m.text) || "")}
                    >
                      <Glyph icon="add" size={14} /> 引用到主任务
                    </button>
                  )}
                </article>
              ))}
              {pending && (
                <>
                  <article className="ac-user">
                    <div className="ac-body ac-prose">{pending}</div>
                  </article>
                  <p className="side-note" role="status">{busy === "stop" ? "正在停止…" : "正在回答…"}</p>
                </>
              )}
            </div>
          </div>
          {error && (
            <div className="side-error" role="alert">
              <span>{error}</span>
              {!chat && <button disabled={!!busy} onClick={() => void run("get")}>重试</button>}
            </div>
          )}
          <p className="side-note">只读问答，会发送本任务近期对话文字，不自动附带文件。</p>
          <div className="side-input">
            <textarea
              ref={input}
              data-side-chat="input"
              aria-label="侧边追问"
              aria-keyshortcuts="Enter Shift+Enter"
              placeholder={pending ? "回答中…" : "输入追问，Shift+Enter 换行"}
              value={pending ? "" : text}
              readOnly={!chat || !!pending}
              rows={2}
              maxLength={64000}
              onChange={(e) => draft(id, e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return
                e.preventDefault()
                if (!e.repeat) send()
              }}
            />
            <div className="side-controls">
              {needsLogin ? (
                <button onClick={() => openAccount(true)}>{account ? "检查模型服务" : "登录模型服务"}</button>
              ) : (
                <span className={account?.external ? "external" : ""} title={label + "，沿用本任务模型和思考深度"}>
                  {label}
                </span>
              )}
              {pending ? (
                <button
                  data-side-chat="stop"
                  disabled={busy === "stop" || opening}
                  aria-label="停止侧边对话"
                  title="仅停止这次侧边追问"
                  onClick={() => void run("stop")}
                >
                  <Glyph icon="stop" />
                </button>
              ) : (
                <button
                  data-side-chat="send"
                  aria-label="发送侧边追问"
                  title="发送侧边追问"
                  disabled={!chat || !!busy || opening || !text.trim()}
                  onClick={() => {
                    input.current?.focus()
                    send()
                  }}
                >
                  <Glyph icon="send" />
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  )
}
