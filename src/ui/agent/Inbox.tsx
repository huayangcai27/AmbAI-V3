import {useEffect,useRef,useState} from "react"
import {create} from "zustand"
import {day,kinds,naturalQuery,pending,priorities,triggers,closed,type Letter,type MailView,type MailRequest} from "../../shared/inbox"
import {sameProject,type AgentProject} from "../../shared/agent"
import {get,invoke,put,readLocal,useIDE} from "../store"
import {change,current,manageProject,openAssistant,openTask,selectProject,openTool,perform,showInbox,useAgent} from "./session"
import {Glyph} from "./ComposerIcon"
import "./inbox.css"
import {usePersonal} from "./personal"
import {openLearningBatch,stageVerification} from "./Learning"

const tabs=["待处理","稍后处理","通知","已完成","全部"]
const defaults={tab:0,scope:"",query:"",category:"",level:"",id:"",back:false,scroll:0}
const mail=create<MailView & typeof defaults>(()=>({...defaults,rows:[],quiet:false,busy:false}))
const patch=mail.setState
const name=(x:Letter)=>x.project?.title||"公共事务"
const stamp=(date:string)=>new Date(date).toLocaleString("zh-CN",{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"})
let sequence=0
async function run(op:MailRequest){
  const rev=++sequence
  const view=await invoke("agentInbox",op)
  if(rev===sequence)patch({rows:view.rows,quiet:view.quiet,hidden:view.hidden,busy:view.busy,issue:view.issue})
  return view
}
function jump(scope="",query=""){
  patch({...defaults,scope,query,tab:query?4:0})
  showInbox()
}
export function MailWatcher(){
  useEffect(()=>{
    let timer:ReturnType<typeof setTimeout>
    function load(){clearTimeout(timer);timer=setTimeout(()=>{void run({action:"list"}).catch(e=>patch({issue:String(e)}))},140)}
    function ask(e:Event){jump(get().p?.entry,(e as CustomEvent<string>).detail)}
    window.addEventListener("ambai-mail-query",ask)
    const un=window.ambai.subscribe(e=>{
      if(e.type==="inbox"&&e.message)patch({issue:e.message})
      else if(["agent","records","inbox","surface"].includes(e.type))load()
    })
    load()
    const tick=setInterval(load,12000)
    return ()=>{clearTimeout(timer);un();clearInterval(tick);window.removeEventListener("ambai-mail-query",ask)}
  },[])
  return null
}
export function MailEntry({project}:{project?:AgentProject}){
  const {rows,quiet,busy}=mail()
  const waiting=rows.filter(x=>pending(x)&&(!project||sameProject(project,x.project)))
  const urgent=waiting.find(x=>!x.read&&(x.priority===0||x.source==="等待审阅"))
  const {page,opening,sending}=useAgent()
  return <button className={project?"mb-project":"aw-row mb-entry"} disabled={opening||sending} data-agent-action={project?"project-inbox":"inbox"}
    aria-current={!project&&page==="inbox"} onClick={()=>jump(project?.entry)} title={urgent&&!quiet?urgent.title:"收件箱"}>
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" aria-hidden="true"><path d="M3 13 6 5h12l3 8v6H3zM3 13h5l2 3h4l2-3h5"/></svg>
    <span>{project?"待处理":"收件箱"}</span>{!!waiting.length&&<b data-urgent={!!urgent&&!quiet&&!busy}>{waiting.length}</b>}
  </button>
}
export function MailReturn(){
  const project=useIDE(s=>s.p)
  const {back,quiet,busy,rows}=mail(),page=useAgent(s=>s.page)
  const urgent=rows.find(x=>!x.read&&pending(x)&&x.priority===0)
  if(page==="inbox")return null
  if(back)return <button className="mb-return" onClick={()=>{patch({back:false});showInbox()}}><Glyph icon="goBack"/>返回收件箱</button>
  if(urgent&&!quiet&&!busy)return <button className="mb-urgent" title={name(urgent)+" · "+urgent.title} onClick={()=>{jump();patch({id:urgent.id})}}>紧急事项{project&&urgent.project&&sameProject(project,urgent.project)?"":" · "+name(urgent)}</button>
  return null
}
function rank(x:Letter,p?:AgentProject){
  return [x.pin?0:1,x.priority,p&&sameProject(p,x.project)?0:1,x.deadline||"9999",x.first].join("/")
}
function label(x:Letter){
  if(typeof x.alarm==="string")return "下次"+x.alarm
  return x.alarm?stamp(new Date(x.alarm).toISOString()):x.phase
}
function match(x:Letter,i:number){
  return [pending(x)||x.phase==="处理中",x.phase==="稍后处理",x.phase==="通知",x.phase==="已完成",true][i]
}
export function InboxPage(){
  const {rows,tab,category,query,scope,id,level,quiet,hidden,issue}=mail()
  const {index,assistantName}=useAgent(),p=useIDE(s=>s.p)
  const list=useRef<HTMLDivElement>(null)
  const [width,resize]=useState(()=>readLocal<number>("mail.width",354))
  const [wide,maximize]=useState(false)
  const needle=query.trim().toLowerCase()
  const filter=naturalQuery(needle)
  const all=rows.filter(x=>(!scope||x.project?.entry===scope)&&(!category||x.kind===category)&&(!level||priorities[x.priority]===level)&&
    (!needle||(filter?filter(x):[name(x),x.title,x.source,x.detail,x.note,x.phase].join(" ").toLowerCase().includes(needle))))
    .sort((a,b)=>rank(a,p).localeCompare(rank(b,p)))
  const shown=all.filter(x=>match(x,tab))
  const item=shown.find(x=>x.id===id)||shown[0]
  const prefs=usePersonal(s=>s.value)
  const clock=new Date(),time=clock.toTimeString().slice(0,5)
  const {quietStart:start,quietEnd:end,boundary,briefTime}=prefs
  const scheduled=prefs.mute&&(start>end?time>=start||time<end:time>=start&&time<end)
  if(time<boundary)clock.setDate(clock.getDate()-1)
  const focus=all.filter(pending),today=day(clock)
  const due=(time<boundary?"1":"0")+time>=(briefTime<boundary?"1":"0")+briefTime
  const automatic=prefs.brief&&prefs.initiative>0&&due&&!scheduled&&!quiet
  const [brief,show]=useState(false)
  const [expanded,expand]=useState(false)
  useEffect(()=>{if(list.current)list.current.scrollTop=mail.getState().scroll},[wide])
  function choose(x:Letter){
    patch({id:x.id});if(!x.read)perform(()=>run({action:"read",id:x.id,evidence:x.evidence}))
  }
  function reset(fields:Partial<typeof defaults>){
    if(list.current)list.current.scrollTop=0
    patch({...fields,id:"",scroll:0});maximize(false)
  }
  const daily=focus.length>0&&(brief||(automatic&&hidden!==today))&&!query&&tab===0
  const toggle=()=>{show(false);perform(()=>run({action:"brief",date:today}))}
  return <main className="mb" data-page="inbox">
    <header><h1>收件箱</h1>
      <select aria-label="收件范围" value={scope} onChange={e=>reset({scope:e.target.value})}><option value="">全部项目与公共事务</option>
        {index.projects.filter(x=>!x.archived).map(x=><option key={x.entry} value={x.entry} title={x.root}>{x.alias||x.title}</option>)}</select>
      <div className="fill"/>
      <button title="刷新收件箱" onClick={()=>perform(()=>run({action:"list"}))}><Glyph icon="refresh"/></button>
      <button aria-pressed={quiet} onClick={()=>perform(()=>run({action:"quiet"}))}>{quiet?"勿扰已开启":"勿扰模式"}</button>
      {scheduled&&<small>定时勿扰中</small>}
      {!daily&&!!focus.length&&<button onClick={()=>{reset({tab:0,query:""});show(true)}}>今日简报</button>}
    </header>
    {issue&&<p role="alert">{issue}</p>}
    {daily&&<section className="mb-brief">
      <span className="mb-sun">☀</span><div><b>今日简报　{focus.length} 项需要你处理</b>
      <p>{focus.slice(0,expanded?5:2).map(x=><button key={x.id} onClick={()=>choose(x)}>{name(x)} · {x.title}</button>)}</p>
      {expanded&&rows.filter(x=>x.group==="learning"&&Date.now()-Date.parse(x.last)<86400000).map(x=><p key={x.id}>{x.title}　{x.detail}</p>)}</div>
      <div className="fill"/><button onClick={()=>expand(!expanded)}>{expanded?"收起":"展开简报"}</button>
      <button onClick={toggle}>今天不再显示</button></section>}
    <nav>{tabs.map((t,i)=><button key={t} aria-current={tab===i} onClick={()=>reset({tab:i})}>{t} <small>{all.filter(x=>match(x,i)).length}</small></button>)}
      <div className="fill"/><input aria-label="搜索收件箱" type="search" placeholder="搜索，或问「本周研发工作」" value={query} onChange={e=>reset({query:e.target.value,tab:e.target.value?4:0})}/>
      <select aria-label="事项分类" value={category} onChange={e=>reset({category:e.target.value})}><option value="">全部类型</option>{kinds.map(k=><option key={k}>{k}</option>)}</select>
      <select aria-label="优先级" value={level} onChange={e=>reset({level:e.target.value})}><option value="">优先级</option>{priorities.map(k=><option key={k}>{k}</option>)}</select>
    </nav>
    {filter&&<p className="mb-local">本机汇总 · {shown.length} 项　{shown.filter(pending).length} 项待处理　{shown.filter(x=>x.phase==="已完成").length} 项已完成</p>}
    {!item?<div className="mb-empty"><Glyph icon="verification" size={32}/><h2>{!tab&&!query?"暂时没有待处理事项":"没有匹配的事项"}</h2>
      <p>{scope?"只显示本项目的事项。":"检查结果、任务进展和资料更新会在这里汇总。"}</p>
      <button onClick={()=>reset({...defaults,tab:4})}>查看全部</button></div>:
    <div className="mb-split">
      {!wide&&<><div ref={list} className="mb-list" style={{width}} onScroll={e=>patch({scroll:e.currentTarget.scrollTop})}>
        {shown.map(x=><button key={x.id} className="mb-row" aria-current={item.id===x.id} onClick={()=>choose(x)}>
          <div><i data-priority={x.priority} data-read={!!x.read}/><span>{x.pin?"置顶 · ":""}{name(x)}</span><time>{stamp(x.last)}</time></div>
          <b>{x.title}</b><div><span>{x.kind}{x.recurrence?" · 复发":""}</span><span>{label(x)}</span></div>
        </button>)}
      </div><div role="separator" aria-label="调整事项列表宽度" aria-orientation="vertical" className="mb-grip"
        onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))resize(Math.max(235,Math.min(650,e.clientX-e.currentTarget.parentElement!.getBoundingClientRect().left)))}}
        onPointerUp={()=>put("mail.width",width)}/></>}
      <Detail key={item.id+item.evidence} x={item} wide={wide} toggle={()=>maximize(!wide)} assistant={assistantName}/>
    </div>}
  </main>
}

type Action=Extract<MailRequest,{id:string}>["action"]
function Detail({x,wide,toggle,assistant}:{x:Letter;wide:boolean;toggle:()=>void;assistant:string}){
  const {index,opening,sending}=useAgent()
  const project=index.projects.find(p=>x.project&&sameProject(p,x.project))
  const [note,edit]=useState(x.note||"")
  const [later,setLater]=useState(false),[date,setDate]=useState("")
  const [busy,lock]=useState(false)
  const task=index.tasks.find(t=>t.id===(x.task||x.sourceId))
  const [ending,confirmEnd]=useState(false)
  const [history,inspect]=useState(false)
  const [steps,show]=useState<string[]>([])
  const handle=(action:Action,alarm?:Letter["alarm"])=>run({action,id:x.id,evidence:x.evidence,alarm,note})
  function act(action:Action,alarm?:Letter["alarm"]){perform(async()=>{await handle(action,alarm);setLater(false)})}
  function jumpBack(){patch({id:x.id,back:true})}
  async function go(taskOnly=false){
    jumpBack()
    if(task&&(taskOnly||x.group==="tasks")){
      await openTask(task,true)
      return
    }
    if(x.group==="learning"||x.group==="review"){patch({back:false});openLearningBatch(x.sourceId);return}
    if(x.group==="memory"){await openAssistant(project?"projectAssistant":"globalAssistant",project?.entry);return}
    if(!project){
      if(x.group==="library")sessionStorage.setItem("mb.library",x.title.replace(/ 已更新$/,""))
      openTool("resourceCenter");return
    }
    if(x.group==="materials"&&x.sourceId)sessionStorage.setItem("mb.material",x.sourceId)
    if(x.group==="checks")sessionStorage.setItem("mb.check",JSON.stringify([project.entry,x.sourceId,x.title]))
    const tool=x.group==="checks"?"checks":x.group==="materials"?"materials":x.group==="system"?"versions":"reports"
    await manageProject(project,tool)
    if(x.target&&get().p?.active!==x.target)await selectProject({source:"target",target:x.target})
  }
  function transfer(action:"accept"|"create",extra=""){
    if(busy||opening||sending)return
    lock(true)
    perform(async()=>{
      try{
        if(x.project&&!project)throw Error("来源工程已移除，请先重新打开。")
        if(project){
          await manageProject(project,"inbox")
          if(x.target&&get().p?.active!==x.target)await selectProject({source:"target",target:x.target})
        }
        const view=await handle(action)
        if(view.created){
          jumpBack()
          await openTask(view.created)
          if(current().task?.id!==view.created.id||current().error)return
          const localOnly=["learning","review","memory"].includes(x.group)
          change({text:[extra||(action==="accept"?"采纳建议。请先核对依据，说明下一步。":"请先分析这条事项。"),
            localOnly?"请协助整理一份审核清单。学习内容未带入。":x.title+"\n"+(x.group==="checks"?x.detail+"\n":"")+x.advice,
            note.trim()&&"我的想法："+note.trim()].filter(Boolean).join("\n")})
        }
      }finally{lock(false)}
    })
  }
  function delay(mode:number){
    const d=new Date()
    if(!mode)d.setTime(Date.now()+3600000)
    else if(mode===1)d.setHours(15,0,0,0)
    else{d.setDate(d.getDate()+(mode===2?1:(8-d.getDay())%7||7));d.setHours(9,0,0,0)}
    act("snooze",d.getTime())
  }
  async function details(){
    inspect(!history)
    if(!history&&task){
      const t=await invoke("agentTask",{id:task.id})
      show([...t.messages.filter(m=>m.role==="系统"&&!m.evidence).slice(-4).map(m=>m.text.slice(0,260)),
        ...t.changes.slice(0,12).map(c=>"变更 · "+c.file),t.queued?"尚有 "+t.queued+" 条排队消息":""])
    }
  }
  const done=closed(x)
  return <article className="mb-detail">
    <div className="mb-actions"><strong data-priority={x.priority}>{priorities[x.priority]}</strong>{x.kind}<span>·</span>{x.phase}
      <div className="fill"/><button onClick={()=>act("pin")} aria-pressed={!!x.pin}><Glyph icon="pin"/>{x.pin?"取消置顶":"置顶"}</button>
      <button onClick={()=>act(x.read?"unread":"read")}>{x.read?"标为未读":"标为已读"}</button>
      <button onClick={toggle}>{wide?"还原":"最大化"}</button></div>
    <h2>{x.title}</h2>
    <div className="mb-meta">{name(x)}　/　{x.source}　·　{stamp(x.last)}{x.deadline&&<b>　{x.deadline<day()&&!done?"已逾期":"截止"} {x.deadline}</b>}</div>
    <p>{x.detail}</p>
    <div className="mb-tip"><b>{assistant}的建议</b><p>{x.advice}</p></div>
    <div className="mb-links">
      {x.group==="reports"&&x.sourceId&&<button onClick={()=>stageVerification(x.sourceId!,[x.title,x.detail,x.advice].join("\n"))}>提取学习候选</button>}
      <button onClick={()=>perform(details)}>{history?"收起依据":"查看依据"}</button>
      <button onClick={()=>perform(()=>go())}>{x.group==="tasks"?"打开原任务":x.group==="materials"?"查看原始资料":x.group==="library"?"查看公共资源":x.group==="checks"?"查看工程检查":"查看来源"} ↗</button>
      {project&&<button onClick={()=>perform(()=>{jumpBack();return manageProject(project)})}>项目概览 ↗</button>}
      {task&&["waiting","interrupted","copy"].includes(task.status)&&!task.queued&&
        <button onClick={()=>confirmEnd(!ending)}>结束任务</button>}
      {task&&x.task&&<button onClick={()=>perform(()=>go(true))}>继续关联任务 ↗</button>}
    </div>
    {ending&&task&&<section className="mb-alarm">保留已有改动和记录，不再执行待确认步骤。
      <button onClick={()=>confirmEnd(false)}>取消</button>
      <button onClick={()=>perform(async()=>{
        if(project)await manageProject(project,"inbox")
        if(task.target&&get().p?.active!==task.target)await selectProject({source:"target",target:task.target})
        if(!task.entry&&get().p)await selectProject({source:"none"})
        await invoke("agentAction",{id:task.id,action:"reject"})
        await handle("done");confirmEnd(false)
      })}>确认结束</button></section>}
    {history&&<div className="mb-history"><b>{x.recurrence?"问题复发 · ":""}累计 {x.count} 次</b>　首次 {stamp(x.first)}　最近 {stamp(x.last)}
      <p>{[project?.root,x.target,x.sourceId,...steps].filter(Boolean).join("\n")}</p></div>}
    <hr/>
    <textarea maxLength={2000} aria-label="补充意见" value={note} onChange={e=>edit(e.target.value)} placeholder={"有其他想法，直接告诉"+assistant+"…"} />
    <div className="mb-actions">
      {done?<button className="mb-primary" onClick={()=>act("reopen")}>重新打开</button>:<>
        {task?<button className="mb-primary" onClick={()=>perform(()=>go(true))}>继续任务</button>:<>
          <button className="mb-primary" disabled={busy||opening||sending} onClick={()=>transfer("accept")}>{x.kind==="产品需求"?"接受并创建任务":note.trim()?"按我的想法建任务":"采纳建议"}</button>
          <button disabled={busy||opening||sending} onClick={()=>transfer("create",x.group==="materials"?"请列出需要向提出人补充确认的问题，先生成草稿，不对外发送。":"请只读核对这条事项，给出依据和建议。")}>{x.group==="materials"?"需要补充":"让"+assistant+"核对"}</button>
        </>}
        <button onClick={()=>x.alarm?act("reopen"):setLater(!later)}>{x.alarm?"取消提醒":"稍后处理"}</button>
        <button onClick={()=>act("done")}>标记完成</button><button onClick={()=>act("ignore")}>忽略</button>
      </>}
      {x.phase!=="已归档"&&<button onClick={()=>act("archive")}>归档</button>}
      {note!==(x.note||"")&&<button onClick={()=>act("note")}>保存意见</button>}
    </div>
    {later&&!done&&<section className="mb-alarm">
      {["1 小时后","今天下午","明天上午","下周一"].map((t,i)=><button key={t} disabled={i===1&&new Date().getHours()>=15} onClick={()=>delay(i)}>{t}</button>)}
      {project&&triggers.map(t=><button key={t} onClick={()=>act("snooze",t)}>{t==="正式归档"?"正式归档前":"下次"+t+"时"}</button>)}
      <input aria-label="自定义时间" type="datetime-local" value={date} onChange={e=>setDate(e.target.value)}/>
      <button disabled={!date||Date.parse(date)<=Date.now()} onClick={()=>act("snooze",Date.parse(date))}>指定时间</button>
    </section>}
    <p className="mb-foot">{x.alarm?"提醒 · "+label(x):task?"打开任务后，先核对工程再继续。标记完成仅更新本机收件箱。":"采纳后创建独立任务，确认发送前不会请求模型或修改文件。"}</p>
  </article>
}
