import {useEffect,useRef,useState} from "react"
import {createPortal} from "react-dom"
import type {CoreDetail,CoreStatus,CoreTask,EvidencePage} from "../../shared/core"
import {invoke,useIDE} from "../store"
import {Checkpoints} from "./Checkpoints"
import {usePersonal} from "./personal"
import "./task-center.css"

const labels:Record<string,string>={running:"执行中",paused:"已暂停",takeover:"人工接管",stopped:"已停止",corrected:"已纠正",
  completed:"已完成",cancelled:"已取消",failed:"失败",interrupted:"需要恢复",preparing:"等待资源",waiting:"等待确认",
  authorized:"已授权",dispatched:"已派发",returned:"驱动已返回",verified:"已核实",reconciled:"已人工核对",unknown:"结果未知",
  "agent.request":"接收任务","agent.plan":"分析下一步","agent.copy":"创建隔离副本","agent.apply":"写入源码","agent.save":"保存版本",
  "agent.verify":"软件验证","agent.conclusion":"结论与依据","attachment.image":"已选图片","evidence.read":"读取证据",
  keilBuild:"构建",keilFlash:"下载",keilDebugControl:"调试控制",keilDebugSnapshot:"调试快照",checkpointRollback:"恢复源码"}
const label=(s:string)=>labels[s]||s
const stamp=(t:number)=>new Date(t).toLocaleString("zh-CN",{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit"})
function feedback(t:CoreTask){
  if(t.operations.some(o=>o.phase==="unknown"))return "unknown"
  const op=t.operations.at(-1)
  if(t.status==="running"&&op&&["preparing","waiting"].includes(op.phase))return op.phase
  return t.status
}
const state=(phase:string)=>phase==="unknown"?"待核对":label(phase)
export function TaskCenter({current}:{current?:string}){
  const p=useIDE(s=>s.p)
  const motion=usePersonal(s=>s.value.motion)
  const ref=useRef<HTMLDialogElement>(null)
  const generation=useRef(0)
  const [open,show]=useState(false),[id,choose]=useState(""),[status,setStatus]=useState<CoreStatus>()
  const [detail,setDetail]=useState<CoreDetail>(),[error,warn]=useState(""),[note,edit]=useState("")
  const [pollError,setPollError]=useState("")
  const [page,view]=useState<(EvidencePage&{id:string})>(),[busy,setBusy]=useState(false)
  const [checked,mark]=useState(false),[review,expand]=useState(false)
  const task=detail?.task.taskId===id?detail.task:undefined
  const selected=status?.tasks.find(t=>t.taskId===id)
  const revision=selected?.updatedAt
  const phases=status?.tasks.map(feedback)??[]
  const pending=phases.filter(v=>v==="interrupted"||v==="unknown").length
  function select(next:string){generation.current++;setBusy(false);choose(next);if(next!==id)setDetail(undefined);mark(false);edit("");warn("");view(undefined);expand(false)}
  useEffect(()=>{
    let active=true,busy=false
    const poll=async()=>{
      if(busy)return
      busy=true
      try{
        const next=await invoke("agentRuntime",{action:"status"}) as CoreStatus
        if(active){setStatus(next);setPollError("");if(open&&!next.tasks.some(t=>t.taskId===id)&&next.tasks.length)choose(next.tasks[0].taskId)}
      }catch(e){if(active)setPollError(String(e))}finally{busy=false}
    }
    void poll()
    const timer=setInterval(poll,open?1500:5000)
    return ()=>{active=false;clearInterval(timer)}
  },[open,id,p?.token])
  function launch(value?:string){
    select(value||current||"");show(true)
    if(!ref.current?.open)ref.current?.showModal()
  }
  useEffect(()=>{
    const jump=(e:Event)=>launch((e as CustomEvent<string>).detail)
    window.addEventListener("ambai:task-center",jump)
    return ()=>window.removeEventListener("ambai:task-center",jump)
  })
  useEffect(()=>{
    if(!open||!id||!selected)return
    let live=true
    invoke("agentRuntime",{action:"detail",id}).then(v=>{if(live)setDetail(v as CoreDetail)}).catch(e=>{if(live)warn(String(e))})
    return ()=>{live=false}
  },[open,id,revision,!!selected])
  async function act(action:string,operation?:string,offset=0){
    const version=generation.current
    setBusy(true);warn("")
    try{
      const result=await invoke("agentRuntime",{action,id,text:note,operation,offset})
      if(version!==generation.current)return
      if(action==="evidence"&&operation){view({...result as EvidencePage,id:operation})
        requestAnimationFrame(()=>ref.current?.querySelector(".tc-proof")?.scrollIntoView({block:"nearest"}));return}
      if(action==="export")return
      if(action==="check"){setDetail(result as CoreDetail);mark(true);return}
      edit("");mark(false)
      setDetail(await invoke("agentRuntime",{action:"detail",id}) as CoreDetail)
      setStatus(await invoke("agentRuntime",{action:"status"}) as CoreStatus)
    }catch(e){if(version===generation.current)warn(String(e).replace(/^Error: .*?Error: /,""))}finally{if(version===generation.current)setBusy(false)}
  }
  const unknown=task?.operations.filter(o=>o.phase==="unknown")??[]
  const last=task?.operations.at(-1)
  const manual=task?.goal.startsWith("手动 · ")
  const running=task?.status==="running"
  const board=[...task?.operations??[]].reverse().find(o=>o.hardware||o.result?.board)
  const alert=status&&(!status.online||status.message.includes("重连"))
  const attention=!!pollError||!!alert||!!pending||phases.includes("waiting")
  const active=status?.online&&!attention&&phases.includes("running")
  return <>
    <button type="button" className="tc-launch" title={status?.message||"任务中心"} onClick={()=>launch()} data-task-center="open">
      <i data-alert={attention} data-running={active}/>任务中心{pending?" · "+pending:phases.includes("waiting")?" · 待确认":""}{alert?" · "+(status.online?"已重连":"核心离线"):""}
    </button>
    {createPortal(<dialog className="tc-window" data-motion={motion&&status?.online&&!pollError} ref={ref} onClose={()=>{show(false);select("")}}>
      <header><strong>任务中心</strong><span>{p?.title||"个人任务"}</span><span className={alert?"tc-risk":""}>{status?.message}</span>
        <button onClick={()=>ref.current?.close()}>关闭</button></header>
      {open&&<div className="tc-grid">
      <nav>{status?.tasks.length?status.tasks.map((t,i)=><button key={t.taskId} disabled={busy} aria-pressed={t.taskId===id} onClick={()=>select(t.taskId)}>
        <small data-phase={phases[i]}>{state(phases[i])}　·　第 {t.runs.length} 轮</small><b>{t.goal}</b><time>{stamp(t.updatedAt)}</time></button>):<p>暂无运行记录</p>}</nav>
      <main>
      {pollError&&<p role="alert" className="tc-risk">任务状态刷新失败，当前显示上次记录。{pollError}</p>}
      {error&&<p role="alert" className="tc-risk">{error}</p>}
      {!task?<p>{selected?"读取任务记录…":"选择一项任务，查看执行过程和依据。"}</p>:<>
        <div className="tc-line"><span data-phase={feedback(task)}>{state(feedback(task))}</span><span>目标　{task.target==="none"?"未指定":task.target}</span><button onClick={()=>act("export")}>导出报告</button></div>
        <h2>{task.goal}</h2>
        {task.reason&&!/^[a-z]+$/.test(task.reason)&&<p>{task.reason}</p>}
        <div className="tc-summary">
          <div><small>后续执行</small>{running?"执行中":"已停止派发"}</div>
          <div><small>当前命令</small>{unknown.length?"可能仍在运行":last?.phase==="dispatched"?"已发出，等待回执":last?label(last.phase):"未发出"}</div>
          <div><small>目标板 · 最近回执</small>{board?.result?.board==="running"?"运行中":board?.result?.board==="paused"?"已暂停":"状态未知"}</div>
        </div>
        {unknown.length>0&&<p className="tc-risk">不能判断命令是否已经生效。请检查驱动、输出文件和设备，确认命令已经结束。核对不会重新执行命令。</p>}
        <fieldset disabled={busy}>
          <button onClick={()=>act("check")}>核对现场</button>
          {running&&!manual&&<button onClick={()=>act("pause")}>暂停</button>}
          {running&&<button onClick={()=>act("takeover")}>人工接管</button>}
          {(running||detail?.canResume)&&<button onClick={()=>act("stop")}>停止任务</button>}
          {detail?.canResume&&<button disabled={!checked||!!unknown.length} onClick={()=>act("continue")}>核对后继续</button>}
          {running&&<button onClick={()=>act("revoke")}>撤销硬件授权</button>}
          {p&&<button onClick={()=>expand(!review)}>{review?"收起审阅":"变更与回滚"}</button>}
          {(!!unknown.length||!manual&&(running||detail?.canResume))&&<textarea placeholder={unknown.length?"填写命令结束的核实依据和实际结果":"填写新的要求，优先于旧计划处理"} value={note} onChange={e=>edit(e.target.value)}/>}
          {unknown.length?unknown.map(op=><button key={op.operationId} disabled={!checked||!note.trim()} onClick={()=>act("reconcile",op.operationId)}>已核实结束 · {label(op.tool)} · {op.operationId.slice(0,8)}</button>):
            !manual&&(running||detail?.canResume)&&<button disabled={!note.trim()} onClick={()=>act("correct")}>立即纠正</button>}
        </fieldset>
        {checked&&<p>{detail?.changed.length?"变化　"+detail.changed.join("、"):"现场与保存的工程、目标和产物记录一致。未检查实物。"}{detail?.tools.length?" 驱动声明 "+detail.tools.length+" 个已知工具。":""}</p>}
        {review&&p&&<Checkpoints embedded taskId={id}/>}
        <details><summary>资源与授权　{task.grants.some(g=>!g.revokedAt)?"本轮已授权":"无有效硬件授权"}</summary>
          {status?.owners.map((v,i)=><p key={i}>等待　{v}</p>)}
          {task.grants.map((g,i)=><p key={i}>{stamp(g.at)} · {g.erase?"全片擦除":"硬件授权"} · {g.scope.slice(0,12)} · {g.reason||"有效"}</p>)}
          <p>{last&&["waiting","dispatched","authorized","returned"].includes(last.phase)?"本次持有":"最近申请"}</p>
          {last?.resources.map(r=><div key={r.key}>{r.mode==="write"?"独占":"共享"}　{r.key}</div>)}
        </details>
        {page&&<section className="tc-proof"><div className="tc-line"><strong>原始证据　{page.id.slice(0,8)}</strong>
          <button onClick={()=>view(undefined)}>收起</button></div>
          {page.image&&<img src={page.image} alt="用户已确认的任务图片"/>}<pre>{page.text}</pre>
          <button disabled={!page.offset} onClick={()=>act("evidence",page.id,Math.max(0,page.offset-64000))}>上页</button>
          <span>{page.offset+page.text.length} / {page.total}</span><button disabled={page.offset+page.text.length>=page.total} onClick={()=>act("evidence",page.id,page.offset+page.text.length)}>下页</button></section>}
        {[...task.runs].reverse().map((run,i)=><section key={run.runId}><h3>第 {task.runs.length-i} 轮　{stamp(run.at)}</h3>
          {i>0&&<p>{run.goal}</p>}
          {task.operations.filter(o=>o.runId===run.runId).map(o=><div className="tc-op" key={o.operationId}>
            <time>{stamp(o.createdAt).slice(-8)}</time><div><b>{label(o.tool)}</b>　{label(o.phase)}
            <small>{o.reason||o.result?.summary}{detail?.stale.includes(o.operationId)?" · 历史现场":""}</small>
            {o.meta?.files?.join("、")}<details><summary>操作详情</summary>{o.operationId}<p>{o.history.map(h=>label(h.phase)).join(" → ")}</p></details></div>
            {o.result?.evidence&&<button onClick={()=>act("evidence",o.operationId)}>查看依据</button>}
          </div>)}</section>)}
      </>}
      </main></div>}
    </dialog>,document.body)}
  </>
}
