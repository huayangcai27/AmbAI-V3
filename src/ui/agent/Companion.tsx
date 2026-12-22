import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import type { Project } from "../../shared/types"
import { sameProject, type AgentTask, type ArtifactEntry } from "../../shared/agent"
import { invoke, useIDE } from "../store"
import { Glyph } from "./ComposerIcon"
import { AnswerDetail, CacheNote, FileChange, MessageText, statusText } from "./Conversation"
import { CurrentProgress } from "./JobPlan"
import { MemoryBook } from "./MemoryBook"
import { usePersonal } from "./personal"
import { act, change, closePanel, current, inform, openSettings, previewTask, update, useAgent } from "./session"
import { cacheText, supplementPrefix, topicPeers } from "./taskInsights"
import "./companion.css"

const normalized = (file:string) => file.replaceAll("\\","/").toLowerCase()
const basename = (file:string) => file.split(/[\\/]/).pop() || file
const tabs = ["工作详情","工程文件","代码变更","项目记忆"] as const
type Tab = typeof tabs[number]

function Source({p,file,close,canAdd}:{p:Project;file:string;close:()=>void;canAdd:boolean}){
  const [view,show]=useState<{text:string;failed?:boolean}>()
  const refs=useAgent(s=>s.draft.refs)
  const path=p.root.replace(/[\\/]+$/,"")+"\\"+file.replaceAll("/","\\")
  const added=refs.includes(path)
  useEffect(()=>{
    let live=true
    invoke("read",{file},p.token).then(doc=>{
      if(live)show({text:doc.text})
    },()=>{if(live)show({text:"无法预览此文件，请检查工程路径和文件格式。",failed:true})})
    return ()=>{live=false}
  },[p.token,file])
  return <section className="ab-source">
    <header><button onClick={close}><Glyph icon="goBack"/>返回</button>
      {canAdd && <button disabled={!view||view.failed||added||refs.length>=30} onClick={()=>change({refs:[...refs,path]})}>
        <Glyph icon={added?"check":"add"}/>{added?"已加入引用":refs.length>=30?"引用已满":"加入本轮引用"}
      </button>}
    </header>
    <strong>{file}</strong>
    {view&&!view.failed?<pre>{view.text.slice(0,120000)}{view.text.length>120000&&"\n… 仅预览前 12 万字"}</pre>:<p role="status">{view?.text||"正在读取…"}</p>}
  </section>
}

function Files({p,open}:{p:Project;open:(file:string)=>void}){
  const [q,find]=useState("")
  const [limit,show]=useState(100)
  const files=useMemo(()=>{
    const roles=new Map<string,string>()
    for(const t of p.targets){
      const role=p.product?.bindings.find(b=>b.targetId===t.id)?.role?.toUpperCase()
      for(const group of t.groups) for(const f of group.files) {
        const key=normalized(f), name=role||t.label
        roles.set(key,roles.has(key)&&roles.get(key)!==name?"共用文件":name)
      }
    }
    return p.files.map(file=>({file,group:roles.get(normalized(file))||"其他文件"}))
      .sort((a,b)=>a.group.localeCompare(b.group,"en"))
  },[p])
  const list=files.filter(f=>f.file.toLowerCase().includes(q.trim().toLowerCase()))
  return <section>
    <input type="search" className="ab-search" aria-label="搜索工程文件" placeholder="搜索工程文件" value={q} onChange={e=>{find(e.target.value);show(100)}}/>
    {list.slice(0,limit).map(({group,file},i)=><div key={file}>
      {group!==list[i-1]?.group&&<h4>{group}</h4>}
      <button className="ab-file" title={file} onClick={()=>open(file)}><Glyph icon="file"/><span>{file}</span></button>
    </div>)}
    {!list.length&&<p>没有匹配的文件。</p>}
    {list.length>limit&&<button className="ab-link" onClick={()=>show(limit+100)}>显示更多文件</button>}
  </section>
}

// 只认执行器记录的批次关联。项目目录中重名或旧的构建文件不能算本任务的产物。
function Receipts({p,id}:{p:Project;id:string}){
  const [rows,setRows]=useState<ArtifactEntry[]>([])
  const [failed,fail]=useState(false)
  useEffect(()=>{
    let live=true
    invoke("agentArtifacts",{task:id},p.token).then(result=>{
      if(live)setRows(result.filter(r=>r.task===id))
    },()=>{if(live)fail(true)})
    return ()=>{live=false}
  },[id,p.token])
  if(failed)return <small>本次任务的构建与验证记录暂时无法核对。</small>
  return rows.map((r,i)=><details key={i} className="ab-receipt">
    <summary>{r.kind} · {r.file?basename(r.file):r.label}</summary>
    <small>{[r.status,r.copy,r.file,r.detail,r.time].filter(Boolean).join(" · ")}</small>
  </details>)
}

function Related({task,p,open}:{task:AgentTask;p?:Project;open:(f:string)=>void}){
  const last=task.messages.findLast(m=>m.role==="用户")
  const files=new Set([...task.changes.map(c=>c.file),...(last?.selections||[]).map(s=>s.file),...(last?.refs||[])])
  const names=last?.attachments?.map(a=>a.name)||[]
  if(!files.size&&!names.length)return null
  const root=p?normalized(p.root).replace(/\/+$/,"")+"/":""
  return <section className="ab-related"><header>相关文件</header>
    {[...files].map(file=>{
      const key=normalized(file)
      const match=p?.files.find(f=>normalized(f)===(key.startsWith(root)?key.slice(root.length):key))
      return <button key={file} className="ab-file" title={file} disabled={!match} onClick={()=>match&&open(match)}>
        <Glyph icon="file"/><span>{basename(file)}</span>{match&&<Glyph icon="arrow" size={14}/>}
      </button>
    })}
    {names.map((name,i)=><div key={i}><Glyph icon="file"/>{name}</div>)}
  </section>
}

function TopicActions({task}:{task:AgentTask}){
  const tasks=useAgent(s=>s.index.tasks)
  const busy=useAgent(s=>s.sending||s.opening)
  const origin=useAgent(s=>s.assistant&&!s.page?s.task:undefined)
  const prefix=supplementPrefix(task,origin)
  const peers=useMemo(()=>topicPeers(task,tasks),[task,tasks])
  if(!peers.length&&!prefix)return null
  function supplement(){
    const s=current(),d=s.draft
    const live=s.index.tasks.find(t=>t.id===task.id)
    if(!prefix||!live||!s.assistant||s.page||supplementPrefix(live,s.task)!==prefix)
      return inform("任务状态已变化，请回到原对话继续提问。")
    if(s.restored||d.text||d.refs.length||d.attachments.length||d.selections.length||d.memory||d.skill||d.evidence||d.steps)
      return inform("请先处理当前草稿，再补充任务要求。")
    if(d.options.review||s.task?.plan)return inform("请先处理当前计划。")
    if(window.innerWidth<=820)closePanel()
    else if(s.maximized)update({maximized:false})
    change({text:prefix,supplementFor:task.id})
    requestAnimationFrame(()=>{
      if(current().key!==s.key||current().draft.text!==prefix)return
      const field=document.querySelector<HTMLTextAreaElement>(".aw-talk.ab-chat .ac-compose textarea")
      field?.focus()
      field?.setSelectionRange(prefix.length,prefix.length)
    })
  }
  return <>
    {prefix&&<button type="button" className="ab-link ab-supplement" disabled={busy} onClick={supplement}
      title="在原对话中补充要求，发送后交给正在执行的任务"><Glyph icon="sideChat" size={15}/>补充要求</button>}
    {!!peers.length&&<details className="ab-topic-history">
      <summary>同一话题的其他任务 · {peers.length}</summary>
      {peers.map(t=><button type="button" className="ab-file" key={t.id} title={t.title} onClick={()=>previewTask(t.id)}>
        <Glyph icon="sideChat" size={15}/><span>{t.title}</span><small>{statusText[t.status]}</small>
      </button>)}
    </details>}
  </>
}

type BodyProps = {task?:AgentTask;preview?:boolean;children?:ReactNode;home?:{scope:"project"|"global";identity:ReactNode;details:ReactNode}}
export function CompanionBody({task,preview=false,children,home}:BodyProps){
  const project=useIDE(s=>s.p)
  const active=useAgent(s=>!s.page&&s.task?.id)
  const busy=useAgent(s=>s.opening||s.sending)
  const showUsage=usePersonal(s=>s.value.usage)
  const p=!task||sameProject(task,project)&&task.target===project?.active ? project : undefined
  const editable=!preview&&(!task||task.id===active)
  const [tab,select]=useState<Tab>("工作详情")
  const [file,open]=useState("")
  const body=useRef<HTMLDivElement>(null)
  const manual=useRef(false)
  const pending=!!task&&["copy","waiting","interrupted"].includes(task.status)&&task.changes.some(c=>!c.written)
  // 每一轮只有首次出现待确认差异时可以自动定位；用户已主动浏览的页签保持原位。
  const round=task?.messages.findLast(m=>m.role==="用户")
  useEffect(()=>{manual.current=false},[round?.time])
  useEffect(()=>{
    if(!pending||manual.current)return
    manual.current=true
    select("代码变更")
    open("")
  },[pending,round?.time])
  useEffect(()=>{if(body.current)body.current.scrollTop=0},[file,tab])
  function pick(next:Tab){
    manual.current=true
    select(next)
    open("")
  }
  function view(f:string){
    manual.current=true
    open(f)
  }
  const usage=task?.usage
  const changes=task?.changes.length?task.changes:task?.messages.findLast(m=>m.changes?.length)?.changes
  const jobs=round?.jobs?.steps
  const result=task?.messages.findLast(m=>!m.evidence&&m.role==="主助手"&&m.text)
  return <div className={home?"ab-body adh-home":"ab-body"} ref={body} data-scope={home?.scope}>
    {home?.identity}
    <nav className="ab-tabs" aria-label="工作台内容">{tabs.map(t=><button key={t} aria-pressed={tab===t} onClick={()=>pick(t)}>{t}</button>)}</nav>
    {file&&p?<Source key={p.token+file} p={p} file={file} close={()=>open("")} canAdd={editable}/>:
      tab==="工程文件"?p?<Files p={p} open={view}/>:<section><p>{task?.entry?"打开该会话后可浏览对应工程。":"选择项目后查看文件。"}</p></section>:
      tab==="代码变更"?<section className="ab-changes ac-thread">
        {changes?.length?<><header>{task?.changes.length?"本次变更":"最近一次变更"}<small>{pending?"待核对":changes.length+" 个文件"}</small></header>
          {changes.map((c,i)=><FileChange key={c.file} change={c} expanded={i===0}/>)}
          {pending&&<p>{preview?"打开会话后可核对并处理变更。":"请在当前对话核对验证结果并确认变更。"}</p>}
        </>:<p>当前任务没有代码变更。</p>}
      </section>:
      tab==="项目记忆"?<section>{!editable?<p>打开会话后查看和管理对应的记忆。</p>:
        task?.entry&&!p?<p>请先切换到此任务对应的工程目标。</p>:
        <>{!p&&<button className="ab-link" onClick={()=>openSettings("learning")}>个人 API 学习设置 <Glyph icon="arrow"/></button>}<MemoryBook project={p}/></>}
      </section>:
      home?home.details:!task?<section className="ab-current"><header>当前任务</header><p>发起分析后，可以在这里跟进任务。</p></section>:<>
        <section className="ab-current">
          <header>当前任务<small role="status">{statusText[task.status]}{jobs?.length?"　"+jobs.filter(s=>s.state==="done").length+" / "+jobs.length:""}</small></header>
          <h2>{task.title}</h2>
          <CurrentProgress task={task}/>
          {task.dispatchedBy&&task.topicId&&<TopicActions task={task}/>}
          {!!changes?.length&&<button className="ab-link" onClick={()=>pick("代码变更")}>查看变更 <Glyph icon="arrow" size={14}/></button>}
          {editable&&task.status==="running"&&<button className="ab-link" disabled={busy} onClick={()=>act("stop")}>停止任务</button>}
        </section>
        <Related task={task} p={p} open={view}/>
        {(children||result||p?.active&&task.status!=="running")&&<section className="ab-output">
          <header>工作产物</header>
          {children?<details open={!task.dispatchedBy||!jobs?.length} className="ab-transcript"><summary>任务详情</summary>{children}</details>:
            result&&<details className="ab-transcript"><summary>查看任务回复</summary>
              <div className="td-report ac-thread"><MessageText text={result.text}/><AnswerDetail detail={result.detail}/>{result.cacheHit&&<CacheNote item={result}/>}</div>
            </details>}
          {p?.active&&task.status!=="running"&&<Receipts key={p.token+task.id+task.updated} p={p} id={task.id}/>}
        </section>}
        {showUsage&&usage&&<section className="ab-usage"><small>本次用量{usage.missing?" · 部分回执缺失":""}</small>
          <small>{usage.calls?(usage.input+usage.output).toLocaleString()+" Tokens":"暂无回执"}</small>
          {!!usage.calls&&<small>实报输入 {usage.input.toLocaleString()} · 缓存命中 {cacheText(usage.cached,usage.input)}</small>}</section>}
      </>}
  </div>
}
