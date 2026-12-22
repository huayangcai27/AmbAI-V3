import { Fragment, useEffect, useRef, useState } from "react"
import type { AgentTask, TaskSummary } from "../../shared/agent"
import { sameProject } from "../../shared/agent"
import { AssistantDeskHome } from "./AssistantDeskHome"
import { CompanionBody } from "./Companion"
import { invoke,useIDE } from "../store"
import { Glyph } from "./ComposerIcon"
import { AnswerDetail, CacheNote, MessageText, ModelStep, Stamp, statusText } from "./Conversation"
import { JobProgress } from "./JobPlan"
import { dispatchedFrom } from "./taskInsights"
import { closePanel, openTask, perform, previewTask, update, useAgent } from "./session"
import "./task-desk.css"

// 仅识别完整的竖线表格。代码块、转义竖线和不规则行保留原始文本。
function ReportBody({text}:{text:string}){
  if(!text.includes("|")) return <MessageText text={text}/>
  const lines=text.split(/\r?\n/)
  const parts=[]
  const cells=(line:string)=>line.trim().slice(1,-1).split("|").map(v=>v.trim())
  const row=(line:string)=>/^\s*\|.+\|\s*$/.test(line) && !line.includes("\\|") && !/`[^`]*\|[^`]*`/.test(line)
  let start=0, fence=false
  for(let i=0;i<lines.length-2;i++){
    if(lines[i].startsWith("```")) fence=!fence
    if(fence || !row(lines[i]) || !row(lines[i+1])) continue
    const header=cells(lines[i]),separator=cells(lines[i+1])
    if(header.length<2 || separator.length!==header.length || !separator.every(v=>/^:?-{3,}:?$/.test(v))) continue
    let end=i+2
    while(end<lines.length && row(lines[end]) && cells(lines[end]).length===header.length) end++
    if(end===i+2) continue
    if(start<i) parts.push(<MessageText key={"p"+i} text={lines.slice(start,i).join("\n")}/>)
    parts.push(<div className="td-table" key={i}><table>
      <thead><tr>{header.map((v,j)=><th key={j}>{v}</th>)}</tr></thead>
      <tbody>{lines.slice(i+2,end).map((line,k)=><tr key={k}>{cells(line).map((v,j)=><td key={j}>{v}</td>)}</tr>)}</tbody>
    </table></div>)
    start=end
    i=end-1
  }
  return <>{parts}<MessageText text={lines.slice(start).join("\n")}/></>
}

// 关联只来自本机任务关系，不能根据模型生成的标题或链接寻找其他项目。
export function TaskLinks({task}:{task:AgentTask}) {
  const {tasks,links}=useAgent(s=>s.index)
  const related=tasks.filter(t=>(!task.entry||sameProject(t,task))&&(t.id===task.parent || t.parent===task.id || links?.[task.id]?.includes(t.id)))
  const origin=tasks.find(t=>dispatchedFrom(task,t) && !t.archived)
  if(!related.length && !origin)return null
  return <div className="td-links">
    {origin && <button onClick={()=>perform(()=>openTask(origin))}>
      <Glyph icon="sideChat" size={15}/>返回派发对话</button>}
    {related.map(t=>
      <button key={t.id} title={"在工作台预览 · "+t.title} onClick={()=>previewTask(t.id)} data-task-link={t.id}>
        <Glyph icon="sideChat" size={15}/><span>{t.title}</span><Glyph icon="arrow" size={12}/>
      </button>)}
  </div>
}

function Preview({item,step}:{item:TaskSummary;step?:number}) {
  const [task,setTask]=useState<AgentTask>()
  const [error,fail]=useState(false)
  const busy=useAgent(s=>s.opening||s.sending)
  const assistantName=useAgent(s=>s.assistantName)
  const source=useAgent(s=>s.page ? undefined : s.task)
  const linked=useAgent(s=>source && s.index.links?.[source.id]?.includes(item.id))
  const canLink=source && source.id!==item.dispatchedBy && source.id!==item.id && source.parent!==item.id && item.parent!==source.id &&
    (!source.entry || (sameProject(item,source) && item.target===source.target))
  // 流式思考只更新主进程内存，时间戳可能未变。运行中的预览跟随每次索引刷新。
  const liveSnapshot=item.status==="running"?item:undefined
  useEffect(()=>{
    let live=true
    invoke("agentTask",{id:item.id}).then(result=>{
      if(live && result.id===item.id) {setTask(result);fail(false)}
    }).catch(()=>{if(live)fail(true)})
    return ()=>{live=false}
  },[item.id,item.updated,item.status,liveSnapshot])
  if(error || !task) return <p role="status">{error?"无法读取该任务，请核对本机记录。":"正在打开任务…"}</p>
  const check=step===undefined?undefined:task.messages.find(m=>m.role==="用户")?.jobs?.steps[step]
  const turn=task.messages.findLastIndex(m=>m.role==="用户"&&!m.evidence)
  const report=<div className="td-report ac-thread">
      {check?<div className="td-part">
        <h2>{check.question}</h2>
        <button className="td-citation" onClick={()=>previewTask(task.id)}>返回完整任务 · {task.title}</button>
        {check.answer?<ReportBody text={check.answer}/>:<p role="status">{check.state==="running"?"正在分析…":check.state==="waiting"?"等待执行":"本项暂无结果，请查看完整任务。"}</p>}
      </div>:<>
      {task.messages.map((m,i)=>{
        if(m.evidence){
          if(task.messages[i-1]?.evidence) return null
          let end=i+1
          while(task.messages[end]?.evidence) end++
          const steps=task.messages.slice(i,end)
          return <Fragment key={i}>
            <details><summary>操作记录 · {end-i}</summary>
              <div className="td-events">{steps.map((step,j)=>
                <div key={j}><b>{step.role}</b><MessageText text={step.text}/></div>)}</div>
            </details>
            {steps.map((step,j)=>step.thinking&&<ModelStep key={j+step.time} item={step} running={task.status==="running"&&i+j>turn}/>)}
          </Fragment>
        }
        return (
        <article key={i} data-from={m.role}>
          <header>{m.role==="用户"?"你":m.role==="主助手" && task.dispatchedBy ? assistantName : m.role}<Stamp value={m.time}/></header>
          {m.reportFor && <button className="td-citation" onClick={()=>previewTask(m.reportFor!)}>查看完整任务</button>}
          <ReportBody text={m.text}/>
          {m.detail && <AnswerDetail detail={m.detail}/>}
          {m.cacheHit && <CacheNote item={m}/>}
          {m.dispatch && <button className="td-citation" onClick={()=>previewTask(m.dispatch!)}>查看派发任务</button>}
          {m.jobs && m!==task.messages.findLast(x=>x.role==="用户") && <JobProgress round={m.jobs} interactive/>}
          {m.attachments?.map(a=><small key={a.id}>{a.name}</small>)}
        </article>)
      })}
      </>}
    </div>
  return <>
    {check?report:<CompanionBody task={task} preview>{report}</CompanionBody>}
    <footer>
      {item.dispatchedBy && item.status==="running" && <button className="td-associate" onClick={()=>perform(()=>invoke("agentAction",{id:item.id,action:"stop"}))}>停止任务</button>}
      {canLink && <button className="td-associate" disabled={busy} title="只保存本机链接，不发送内容"
        onClick={()=>perform(()=>invoke("agentLink",{from:source.id,to:item.id,linked:!linked}))}>
        {linked?"取消关联":"关联到当前对话"}</button>}
      <button disabled={busy} onClick={()=>perform(()=>openTask(item))}><Glyph icon="sideChat"/>打开会话</button>
    </footer>
  </>
}

export function TaskDesk(){
  const {index,deskTabs,deskActive,maximized,assistant,assistantName,page,task}=useAgent()
  const companion=assistant&&!page
  const p=useIDE(s=>s.p)
  // 独立对话保留手动跨项目只读预览。项目专属助理只列本项目，关联另行检查工程和目标。
  const scoped=!!p&&page!=="globalAssistant"&&(assistant||page==="projectAssistant")
  const [width,size]=useState(()=>{
    const saved=Number(localStorage.getItem("next.agent.deskWidth"))
    const fraction=companion?(p?0.31:0.33):0.32
    return saved||Math.max(390,Math.min(companion?670:535,Math.round(window.innerWidth*fraction)))
  })
  function resize(next:number){
    const w=Math.max(390,Math.min(next,window.innerWidth-385))
    size(w)
    localStorage.setItem("next.agent.deskWidth",String(w))
  }
  const [query,search]=useState("")
  const [choosing,choose]=useState(false)
  useEffect(()=>{if(deskActive)choose(false)},[deskActive])
  const selected=useRef<HTMLDivElement>(null)
  useEffect(()=>{selected.current?.scrollIntoView({block:"nearest",inline:"nearest"})},[deskActive])
  const items=new Map(index.tasks.filter(t=>!scoped||!p||sameProject(t,p)).map(t=>[t.id,t]))
  const [job,partIndex]=deskActive.split(":")
  const current=items.get(job)
  // 同一轮的检查共享实际执行记录，独立打开详情不增加模型调用。
  const expanded=useRef(new Set<string>())
  useEffect(()=>{
    if(!current?.checks?.length || expanded.current.has(job))return
    expanded.current.add(job)
    const extra=current.checks.map((_,i)=>job+":"+i)
    update(s=>({deskTabs:[...new Set([...s.deskTabs,...extra])]}))
  },[job,current?.checks?.length])
  function close(id:string){
    const ids=deskTabs.filter(t=>t!==id)
    update({deskTabs:ids,deskActive:id===deskActive ? ids[Math.min(deskTabs.indexOf(id),ids.length-1)] || "" : deskActive})
  }
  return <aside className={"td-desk aw-tools"+(maximized?" full":"")} aria-label="任务工作台" style={{width:maximized?"100%":width}}>
    {!maximized&&<div className="aw-grip" role="separator" aria-orientation="vertical" aria-label="工作台宽度" tabIndex={0}
      onKeyDown={e=>{if(e.key==="ArrowLeft"||e.key==="ArrowRight"){e.preventDefault();resize(width+(e.key==="ArrowLeft"?24:-24))}}}
      onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))resize(e.currentTarget.parentElement!.getBoundingClientRect().right-e.clientX)}}/>}
    <header>
      <button className="td-home" aria-pressed={!current&&!choosing} onClick={()=>{choose(false);search("");previewTask()}} title="工作台">
        {companion&&<Glyph icon="summary" size={15}/>}<span>{companion?(p?"项目详情":assistantName+"的工作台"):"工作台"}</span>
      </button>
      <div className="td-tabs">{deskTabs.map(id=>{
        const [base,part]=id.split(":")
        const item=items.get(base)
        const title=part===undefined?item?.title:item?.checks?.[Number(part)]?.title
        return item && title && <div key={id} ref={id===deskActive?selected:null} data-selected={id===deskActive}>
          <button title={title} aria-pressed={id===deskActive} onClick={()=>previewTask(id)}>
            <span>{title}</span>
          </button>
          <button aria-label={"关闭标签 "+title} onClick={()=>close(id)}><Glyph icon="close" size={13}/></button>
        </div>
      })}</div>
      <button title="选择任务" onClick={()=>{choose(true);search("");previewTask()}}><Glyph icon="add"/></button>
      <button title={maximized?"还原工作台":"展开工作台"} onClick={()=>update({maximized:!maximized})}><Glyph icon={maximized?"split":"arrow"}/></button>
      <button title="收起工作台" onClick={closePanel}><Glyph icon="rightPanel"/></button>
    </header>
    {current ? <Preview key={current.id} item={current} step={partIndex===undefined?undefined:Number(partIndex)}/> : !choosing&&companion?<AssistantDeskHome/> : !choosing&&!page?<CompanionBody key={task?.id||"empty"} task={task}/>:
      <div className="td-choose">
        <input autoFocus={choosing} type="search" aria-label="工作台搜索" placeholder="搜索任务或项目" value={query} onChange={e=>search(e.target.value)}/>
        <p>预览任务不会切换当前对话，也不会将内容发送给模型。</p>
        {Array.from(items.values()).map(t=>{
          if(scoped&&t.archived)return null
          const project=index.projects.find(p=>sameProject(t,p))
          if(![t.title,t.topicTitle,t.entry,t.target,project?.title,project?.alias].join(" ").toLowerCase().includes(query.trim().toLowerCase())) return null
          return <button key={t.id} data-preview={t.id} title={[t.title,t.root,t.target].filter(Boolean).join("\n")} onClick={()=>previewTask(t.id)}>
            <Glyph icon={t.entry?"folder":"sideChat"}/><span>{t.title}
              <small>{t.entry ? project?.alias||project?.title||"历史项目" : "普通对话"} · {new Date(t.updated).toLocaleString("zh-CN")}</small>
            </span><small>{statusText[t.status]}</small>
          </button>
        })}
        <p className="td-empty">暂无匹配任务</p>
      </div>}
  </aside>
}
