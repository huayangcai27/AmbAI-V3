import {branchFromMessage,cacheQuestion,change,previewTask,recheckCache,useAgent} from "./session"
import {Glyph} from "./ComposerIcon"
import {PlanLink} from "./Planning"
import {usePersonal} from "./personal"
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { structuredPatch } from "diff"
import { JobProgress } from "./JobPlan"
import type { AgentMessage, AgentStatus, AgentTask, TaskAction } from "../../shared/agent"
import { attachmentLimits } from "../../shared/attachments"
import { toolItems } from "./toolItems"
import { dispatchedFrom } from "./taskInsights"
import "./conversation.css"
import "./assistant-thread.css"
import { ReadingTools } from "./Studio"
import { writeClipboard } from "../clipboard"

interface Props {
  task: AgentTask
  links?: React.ReactNode
  act: (action: TaskAction) => void
  open: (tool: string) => void
  reveal: () => void
}

export const statusText: Record<AgentStatus, string> = {
  idle: "等待输入",
  running: "执行中",
  waiting: "请审阅方案",
  copy: "隔离副本待确认",
  interrupted: "上次执行中断",
  stopped: "已停止",
  failed: "执行未完成",
  done: "已完成"
}
const tools = new Map(toolItems.map(({ id, label }) => [id, label]))
tools.set("extensions", "技能和工具")

const stampTime = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })
const stampDate = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "medium" })
export function Stamp({ value }: { value: string }) {
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return null
  return (
    <time dateTime={value} title={stampDate.format(d)}>
      {stampTime.format(d)}
    </time>
  )
}

function Code({ source, label }: { source: string; label: string }) {
  const motion = usePersonal(s=>s.value.motion)
  const [notice, setNotice] = useState("")
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(""), 2200)
    return () => clearTimeout(timer)
  }, [notice])
  async function copy() {
    try {
      await navigator.clipboard.writeText(source)
      setNotice("已复制")
    } catch {
      // 沙箱可能禁止异步剪贴板。只在用户点击后尝试系统复制。
      const active = document.activeElement
      const field = document.createElement("textarea")
      field.className = "ac-copy-buffer"
      field.value = source
      document.body.append(field)
      try {
        field.select()
        setNotice(document.execCommand("copy") ? "已复制" : "请选中文本复制")
      } catch {
        setNotice("请选中文本复制")
      } finally {
        field.remove()
        if (active instanceof HTMLElement) active.focus({ preventScroll: true })
      }
    }
  }
  return (
    <div className="ac-code">
      <div className="ac-line">
        <span>{label}</span>
        <button data-motion={motion} data-notice={!!notice} onClick={copy} aria-live="polite">
          {notice || "复制"}
        </button>
      </div>
      <pre tabIndex={0}>{source}</pre>
    </div>
  )
}

// 仅绘制本地文本片段，不解释 HTML、图片或外部链接。
export const MessageText = memo(function MessageText({ text }: { text: string }) {
  const parts: string[] = []
  const fences = /^```([^\r\n`]*)\r?$/gm
  let start = 0,
    block: RegExpExecArray | null = null
  for (const line of text.matchAll(fences)) {
    if (!block) block = line
    else if (!line[1].trim()) {
      parts.push(
        text.slice(start, block.index),
        block[1],
        text.slice(block.index + block[0].length + 1, line.index)
      )
      start = line.index + line[0].length
      block = null
    }
  }
  parts.push(text.slice(start))
  return (
    <>
      {parts.map((s, i) => {
        if (i % 3 === 1) return null
        if (i % 3 === 2) return <Code key={i} source={s} label={parts[i - 1].trim() || "代码"} />
        const body = s.replace(/^\r?\n|\r?\n$/g, "")
        if (!body) return null
        return (
          <div key={i} className="ac-prose">
            {body.split(/(`[^`\r\n]+`|\*\*[^*\r\n]+\*\*)/g).map((part, j) => {
              if (j % 2 === 0) return part
              return part.startsWith("`") ? (
                <code key={j}>{part.slice(1, -1)}</code>
              ) : (
                <strong key={j}>{part.slice(2, -2)}</strong>
              )
            })}
          </div>
        )
      })}
    </>
  )
})

export function AnswerDetail({detail}:{detail?:string}){
  if(!detail?.trim())return null
  const source=/\.(?:[ch](?:pp|xx)?|s|asm|py|tsx?|jsx?|uvprojx?|sct|map)\b/i.test(detail)
  return <details className="ac-detail">
    <summary>{source?"查看源码依据":"查看依据与说明"}</summary>
    <MessageText text={detail}/>
  </details>
}

function Assignment({id,report=false,snapshot}:{id:string;report?:boolean;snapshot?:import("../../shared/agent").AgentMessage["delivered"]}){
  const live=useAgent(s=>s.index.tasks.find(t=>t.id===id&&dispatchedFrom(t,s.task)))
  const showUsage=usePersonal(s=>s.value.usage)
  const item=live&&(snapshot||live)
  if(!item)return null
  const usage=item.usage
  const spent=usage?.calls ? (usage.missing?"已知 ":"消耗 ")+(usage.input+usage.output).toLocaleString()+" tokens":
    item.status==="running"?"":"用量未知"
  if(report)return <button className="td-citation" data-report={id} title="查看完整结果" onClick={()=>previewTask(id)}>
    <span>{item.title}</span><Glyph icon="arrow" size={12}/></button>
  return <div className="td-assignment" data-dispatch={id}>
    <div className="td-links">
      <button title={"查看任务 · "+item.title} onClick={()=>previewTask(id)}>
        <Glyph icon="sideChat" size={15}/><span>{item.title}</span><i data-state={item.status}/><small>{statusText[item.status]}</small>
      </button>
      {showUsage&&<small>{spent}</small>}
    </div>
    {item.checks?.map((step,i)=><button key={i} className="td-check" title={step.title} onClick={()=>previewTask(id+":"+i)}>
      <i data-state={step.state}/><span>{step.title}</span><Glyph icon="arrow" size={11}/>
    </button>)}
  </div>
}

function Recheck({item}:{item:AgentMessage}){
  const ready=useAgent(s=>s.assistant&&!s.opening&&!s.sending&&!s.draft.options.review&&!!cacheQuestion(s.task,item))
  return ready?<button type="button" data-agent-action="cache-recheck"
    title="重新读取源码并请求模型核对" onClick={()=>recheckCache(item)}>重新检查</button>:null
}

export function CacheNote({item,recheck=false}:{item:AgentMessage;recheck?:boolean}){
  if(!item.cacheHit)return null
  return <div className="ac-cache-hit" data-cache-hit={item.cacheHit}>
    <span title={item.cacheHit==="answer"?"复用已核对的回答":"根据已核对的工程参数回答"}>来自项目缓存 · 已核对源码</span>
    {recheck&&<Recheck item={item}/>}
  </div>
}

export const copyToClipboard=writeClipboard
function Message({ item, open, recheck,index,taskId,branchIndex }: { item: AgentMessage; open: Props["open"]; recheck?:boolean; index?:number; taskId?:string; branchIndex?:number }) {
  const diff=usePersonal(s=>s.value.diff)
  const motion=usePersonal(s=>s.value.motion)
  const user = item.role === "用户"
  const companion = useAgent(s => s.assistant)
  const assignment = item.dispatch && <Assignment id={item.dispatch} snapshot={item.delivered}/>
  const name=useAgent(s=>s.assistant||item.dispatch||item.reportFor?s.assistantName:"主助手")
  const tool = item.tool
  const [quote,setQuote]=useState("")
  const [copied,setCopied]=useState(false)
  const body=useRef<HTMLDivElement>(null)
  const canBranch=!!taskId&&branchIndex!=null&&(item.role==="用户"||item.role==="主助手")&&!item.evidence
  const addQuote=()=>{if(!quote)return;change({annotations:[...(useAgent.getState().draft.annotations||[]),{text:quote,source:item.text.slice(0,120)}]});setQuote("")}
  return (
    <article id={index==null?undefined:"ac-message-"+index} className={user ? "ac-message ac-user" : "ac-message"} data-role={item.role} data-question={user && !item.evidence ? "" : undefined}>
      <div className="ac-author">
        <strong>{user ? "你" : item.role==="主助手" ? name : item.role}</strong>
        <Stamp value={item.time} />
      </div>
      <div className="ac-body" ref={body} onMouseUp={()=>{
        if(user)return
        const s=window.getSelection(),text=s?.toString().trim()
        if(text&&s&&body.current?.contains(s.anchorNode)&&body.current.contains(s.focusNode))setQuote(text)
      }}>
        {item.reportFor && <Assignment id={item.reportFor} report/>}
        {item.evidence ? <div className="ac-prose">{item.text}</div> : <MessageText text={item.text} />}
        {item.detail && <AnswerDetail detail={item.detail}/>}
        {item.cacheHit && <CacheNote item={item} recheck={recheck}/>}
        {item.topicRevoked && item.role==="用户" && <div className="ac-source">已纠正话题，后续不再引用此轮</div>}
        {!companion && assignment}
        {item.jobs && !item.jobs.automatic && <JobProgress round={item.jobs} interactive/>}
        {!!item.changes?.length && (
          <div className="ac-changes ac-previous-changes">
            <div className="ac-line">
              <strong>本轮已写入的改动 · {item.changes.length}</strong>
            </div>
            {diff&&item.changes.map((change) => (
              <FileChange key={change.file} change={change} expanded={false} />
            ))}
          </div>
        )}
        {item.refs?.map((file, i) => (
          <div className="ac-source" key={i} title={file}>
            @ {file}
          </div>
        ))}
        {item.selections?.map((ref, i) => (
          <details className="ac-snapshot" key={i}>
            <summary title={ref.file}>
              {ref.file.split(/[\\/]/).pop()}　
              {ref.start === ref.end ? "第 " + ref.start : "第 " + ref.start + "–" + ref.end} 行
              {ref.dirty && <em>未保存草稿</em>}
            </summary>
            <Code label={ref.file} source={ref.text} />
          </details>
        ))}
        {item.attachments?.map((a, i) => (
          <Fragment key={a.id + i}>
            <details className="ac-snapshot">
              <summary>
                {a.name}　{Math.ceil(a.size / 1024)} KB ·{" "}
                {a.kind === "text" && a.preview.length >= attachmentLimits.preview
                  ? "预览前 " + attachmentLimits.preview + " 字"
                  : "预览"}
              </summary>
              {a.kind === "text" ? (
                <pre>{a.preview}</pre>
              ) : a.preview.startsWith("data:image/png;base64,") ? (
                <img alt={a.name} src={a.preview} />
              ) : (
                "无法预览此图片"
              )}
            </details>
            {a.warning && <div className="ac-attachment-warning">{a.warning}</div>}
          </Fragment>
        ))}
        {tool && tools.has(tool) && (
          <button className="ac-tool" onClick={() => open(tool)}>
            打开{tools.get(tool)} ↗
          </button>
        )}
        {item.annotations?.length ? <details className="ac-annotations"><summary>{item.annotations.length} 条注释</summary>{item.annotations.map((a,i)=><blockquote key={i}>{a.text}</blockquote>)}</details> : null}
      </div>
      {!item.evidence&&!item.transient&&(user||item.role==="主助手")&&<div className="ac-message-actions" data-motion={motion} data-notice={copied}>
        {taskId&&item.role==="主助手"&&<button title="查看任务执行依据" onClick={()=>window.dispatchEvent(new CustomEvent("ambai:task-center",{detail:taskId}))}>依据</button>}
        <button type="button" title={copied?"已复制":"复制"} aria-label="复制" onClick={async()=>{setCopied(await copyToClipboard(item.text));setTimeout(()=>setCopied(false),1400)}}><Glyph icon="copy" size={13}/>{copied&&<span>已复制</span>}</button>
        {canBranch&&<button type="button" title="从此处分支" aria-label="从此处分支" onClick={()=>void branchFromMessage(taskId!,branchIndex!,item.time)}><Glyph icon="branch" size={13}/></button>}
        {quote&&<button type="button" className="ac-quote-action" onClick={addQuote}>引用这段</button>}
      </div>}
      {companion && assignment}
    </article>
  )
}

const phases = {
  waiting: "等待模型响应",
  processing: "模型正在处理",
  thinking: "正在思考",
  writing: "正在生成回答",
  checking: "正在检查回复格式",
  finished: "已收到回复",
  interrupted: "本次请求已中断"
}

export function ModelStep({ item, running }: { item: AgentMessage; running: boolean }) {
  const motion=usePersonal(s=>s.value.motion)
  const usage=usePersonal(s=>s.value.usage)
  const state = item.thinking!
  const live = running && !state.ended
  const [clock,setClock] = useState(Date.now)
  const [expanded,setExpanded] = useState<boolean>()
  const body = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const visible = expanded ?? live
  const text = state.reasoning || state.summary || state.focus
  useLayoutEffect(()=>{
    if (live && visible && follow.current && body.current)
      body.current.scrollTop = body.current.scrollHeight
  },[live,visible,text])
  useEffect(()=>{
    if (!live) return
    const id = window.setInterval(()=>setClock(Date.now()),1000)
    return ()=>window.clearInterval(id)
  },[live])
  useEffect(()=>{ if(!live) setExpanded(false) },[live])
  const seconds = Math.max(0,Math.floor(((state.ended ? Date.parse(state.ended) : clock)-Date.parse(item.time))/1000))
  const kind = state.reasoning ? "DeepSeek 思考过程" : state.summary ? "思考摘要" : "分析要点"
  const label = live ? phases[state.phase] : state.phase==="finished" ? kind : "本次请求已中断"
  if (!live && !text) return null
  return <section className="ac-thinking" data-motion={motion} data-live={live} aria-label="模型处理进度">
    <button type="button" aria-expanded={visible} onClick={()=>{follow.current=true;setExpanded(!visible)}}>
      <i aria-hidden="true"/><strong aria-live="polite">{label}</strong>
      {live && text && <span>{kind}</span>}
      {(live || state.ended) && <span>{seconds} 秒</span>}
      {usage&&state.reasoningTokens != null && <span>推理 {state.reasoningTokens.toLocaleString()} Token</span>}
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="m5 6 3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.5"/></svg>
    </button>
    {visible && <div ref={body} tabIndex={0} onScroll={({currentTarget:el})=>{
      follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<36
    }}>{text || phases[state.phase]+"…"}</div>}
  </section>
}

function History({ messages, open, running, taskId }: { messages: AgentMessage[]; open: Props["open"]; running:boolean; taskId:string }) {
  const showUsage=usePersonal(s=>s.value.usage)
  const turn = messages.findLastIndex(m=>m.role==="用户"&&!m.evidence)
  let receipts: AgentMessage["receipts"]
  const rows = []
  for (let i = 0; i < messages.length; ) {
    const start = i++
    const item = messages[start]
    if (!item.evidence || item.tool) {
      if(item.role==="用户"&&!item.evidence)receipts=item.receipts
      const branchIndex=item.role==="用户"?start:messages.slice(0,start).findLastIndex(m=>m.role==="用户"&&!m.evidence)
      rows.push(<Message key={start} item={item} index={start} taskId={taskId} branchIndex={branchIndex} open={open} recheck={start>turn} />)
      continue
    }
    while (messages[i]?.evidence && !messages[i].tool) i++
    const last = messages[i - 1]
    rows.push(
      <details key={start} className="ac-evidence">
        <summary>
          <span>操作记录 · {i - start} 条</span>
          <span>
            {last.role}　{last.text.split("\n", 1)[0]}
          </span>
        </summary>
        {showUsage&&receipts?.map((r,i)=><div key={"receipt"+i} className="ac-source">
          {r.model} · {r.input!=null&&r.output!=null ? "输入 "+r.input.toLocaleString()+" · 输出 "+r.output.toLocaleString()+" tokens" : "用量未知"}
        </div>)}
        {messages.slice(start, i).map((step, index) => (
          <Message key={index} item={step} open={open} />
        ))}
      </details>
    )
    receipts=undefined
    for(let index=start;index<i;index++) {
      const step = messages[index]
      if(step.thinking) rows.push(<ModelStep key={"step"+index+step.time} item={step} running={running && index>turn}/>)
    }
  }
  return <>{rows}</>
}

type Change = AgentTask["changes"][number]
function Patch({ change }: { change: Change }) {
  const { file, before, after } = change
  const patch = useMemo(
    () =>
      structuredPatch(file, file, before, after, "", "", {
        context: 3,
        timeout: 75,
        maxEditLength: 1500
      }),
    [file, before, after]
  )
  const [full, setFull] = useState(false)
  const compact = patch && patch.hunks.reduce((count, h) => count + h.lines.length, 0) < 1800
  return (
    <>
      <div className="ac-diff-bar">
        <span>{compact ? "− 删除　+ 新增" : "差异较大，已列出完整内容"}</span>
        {compact && <button onClick={() => setFull(!full)}>{full ? "仅看差异" : "查看全文"}</button>}
      </div>
      {!compact || full ? (
        <>
          <Code label="修改前" source={before} />
          <Code label="修改后" source={after} />
        </>
      ) : (
        <div tabIndex={0} className="ac-diff">
          {!patch.hunks.length && <span>内容相同</span>}
          {patch.hunks.map((h, i) => {
            let old = h.oldStart,
              next = h.newStart
            return (
              <div className="ac-hunk" key={i}>
                {h.lines.map((line, j) => {
                  const mark = line[0]
                  if (mark === "\\")
                    return (
                      <div key={j} className="ac-eof">
                        行尾没有换行符
                      </div>
                    )
                  return (
                    <div key={j} data-mark={mark}>
                      <span>{mark === "+" ? "" : old++}</span>
                      <span>{mark === "-" ? "" : next++}</span>
                      {line.replace(/\r$/, "")}
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}

export function FileChange({ change, expanded }: { change: Change; expanded: boolean }) {
  const [show, toggle] = useState(expanded)
  return (
    <details className="ac-file" open={show} onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>
        <span>{change.file}</span>
        <small>{change.written ? "已写入原工程" : "无原件写入记录"}</small>
      </summary>
      {show && <Patch change={change} />}
    </details>
  )
}

function Decision({ task, act, reveal }: Omit<Props, "open">) {
  const { status, changes, queue } = task
  const motion = usePersonal(s=>s.value.motion)
  const dot = useRef<HTMLElement>(null)
  const previous = useRef(status)
  // 父层按任务编号重建。只有亲历执行结束并且有明确回执才强调一次。
  const confirmed = status==="done" && !task.retryable && !queue.length && !!(task.checks?.length || changes.length)
    && !task.checks?.some(c=>c.state!=="done") && changes.every(c=>c.written)
    && !task.messages.findLast(m=>m.role==="用户"&&!m.evidence)?.jobs?.steps.some(s=>s.state!=="done")
    && !task.toolCalls?.some(c=>c.ok!==true || c.state==="unknown")
  useEffect(()=>{
    const from = previous.current
    previous.current = status
    if (from!=="running" || status!=="done" || !confirmed || !motion || !dot.current
      || matchMedia("(prefers-reduced-motion: reduce)").matches) return
    const pulse = dot.current.animate([{transform:"scale(1)"},{transform:"scale(1.6)"},{transform:"scale(1)"}],
      {duration:430,easing:"ease-out"})
    return ()=>pulse.cancel()
  },[status,confirmed,motion])
  const progress=status==="running" ? task.messages.slice(task.messages.findLastIndex(m=>m.role==="用户")+1)
    .findLast(m=>m.role==="系统"&&!m.evidence&&m.text.length<=90) : undefined
  const thinking=task.messages.findLast(m=>!m.reportFor)?.thinking
  const showingProgress = status==="running" && thinking && !thinking.ended
  // 普通问答以回复收尾，派发进度由消息里的任务卡片显示。
  const showCompletion = (task.dispatchedBy || task.checks?.length || task.plan || changes.length > 0)
    && !task.messages.some(m=>m.dispatch)
  const wait = status === "waiting",
    copy = status === "copy",
    paused = status === "interrupted"
  return (
    <div className="ac-result" data-status={status}>
      {task.retryable&&<button className="ac-primary" onClick={()=>act("continue")}>仅重试未完成的核对</button>}
      {changes.length > 0 && (
        <div className="ac-changes">
          <div className="ac-line">
            <strong>文件改动 · {changes.length}</strong>
            {task.copy && (
              <button onClick={reveal} title={task.copy}>
                打开副本目录 ↗
              </button>
            )}
          </div>
          {changes.map((change, i) => (
            <FileChange
              key={change.file + (wait || copy || paused ? status : "")}
              change={change}
              expanded={i === 0 && (copy || wait || paused)}
            />
          ))}
        </div>
      )}
      {!showingProgress && (status!=="done" || showCompletion) && <div className="ac-status" data-motion={motion} role="status">
        <i ref={dot} aria-hidden="true"/>
        {status==="running" ? progress?.text||"执行中" : copy ? (task.trial?.ticket ? "副本验证通过，等待应用确认" : "副本未通过验证，未写回工程") : statusText[status]}
      </div>}
      {(wait || copy || paused) && (
        <div className="ac-action">
          {task.entry && (
            <div className="ac-source">
              {task.entry}
              {task.target && " · " + task.target}
            </div>
          )}
          {wait && (
            <p>
              {!task.plan?.reviewed ? "补充要求或编辑草案后再评审。" : !task.plan.edits ? "本计划仅生成文字成果。" : (task.currentOptions || task.options).isolated
                ? "同意后在隔离副本中执行。应用到原工程前会再次请你确认。"
                : "同意后按方案在原工程中执行。请先核对上方方案和目标。"}
            </p>
          )}
          {copy && (
            <>
              <strong>本地 SVN 恢复点 · {task.checkpoint || "未建立"}</strong>
              <p>{task.trial?.impact}</p>
              {!task.trial && <p>缺少隔离验证记录，请重新生成候选。</p>}
              {task.trial?.ticket && <p>请核对上方差异。应用后将重新验证工程，通过后保存本地 SVN 完成版。</p>}
            </>
          )}
          {paused && <p>请先核对上次完成的步骤、文件改动和磁盘状态。点击继续后才会恢复执行。</p>}
          {queue.length > 0 && (
            <p className="ac-attachment-warning">
              {paused
                ? "停止会清空本任务的排队消息。"
                : "拒绝这一步后会继续处理排队消息。如需全部取消，请停止任务。"}
            </p>
          )}
          <div className="ac-buttons">
            {(paused || queue.length > 0) && (
              <button onClick={() => act("stop")}>
                {queue.length ? "停止并清空队列" : "停止并保留记录"}
              </button>
            )}
            {paused ? (
              <button className="ac-primary" onClick={() => act("continue")}>
                继续
              </button>
            ) : (
              <>
                <button onClick={() => act("reject")}>{copy ? "不应用" : "拒绝方案"}</button>
                {copy ? (
                  task.trial?.ticket ? (
                    <button className="ac-primary" disabled={!changes.length} onClick={() => act("apply")}>
                      应用到原工程
                    </button>
                  ) : task.checkpoint && (
                    <button className="ac-primary" onClick={() => act("verify")}>重新验证副本</button>
                  )
                ) : (
                  <PlanLink task={task}/>
                )}
              </>
            )}
          </div>
        </div>
      )}
      {queue.length > 0 && (
        <details className="ac-queue">
          <summary>等待发送 · {queue.length}</summary>
          <ol>
            {queue.map((text, i) => (
              <li key={i}>{text}</li>
            ))}
          </ol>
        </details>
      )}
    </div>
  )
}

const scrollPositions = new Map<string, number>()
export function Conversation({ task, act, open, reveal, links }: Props) {
  const thinking=task.messages.findLast(m=>!m.reportFor)?.thinking
  const panel = useRef<HTMLDivElement>(null)
  const current = useRef("")
  const follow = useRef(true)
  const [unseen, setUnseen] = useState(false)
  function bottom() {
    const el = panel.current
    if (el) el.scrollTop = el.scrollHeight
    follow.current = true
    setUnseen(false)
  }
  useLayoutEffect(() => {
    const saved = scrollPositions.get(task.id)
    if (current.current !== task.id && saved !== undefined && panel.current) {
      panel.current.scrollTop = saved
      follow.current = false
      setUnseen(false)
    } else if (current.current !== task.id || follow.current) bottom()
    else setUnseen(true)
    current.current = task.id
  }, [task.id, task.messages.length, task.queue.length, task.changes.length, task.status, thinking?.summary, thinking?.reasoning, thinking?.focus])
  return (
    <div className="ac-thread">
      <div
        className="ac-scroll"
        role="region"
        aria-label="任务对话"
        tabIndex={0}
        ref={panel}
        onScroll={({ currentTarget: el }) => {
          follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 52
          if (follow.current) {
            scrollPositions.delete(task.id)
            setUnseen(false)
          } else if (el.clientHeight) scrollPositions.set(task.id, el.scrollTop)
        }}
      >
        <div key={task.id} className="ac-content">
          <History messages={task.messages} open={open} running={task.status==="running"} taskId={task.id} />
          {links}
          <Decision task={task} act={act} reveal={reveal} />
        </div>
      </div>
      <ReadingTools key={task.id} task={task}/>
      {unseen && (
        <button className="ac-jump" onClick={bottom}>
          查看最新进展 ↓
        </button>
      )}
    </div>
  )
}
