import { useState } from "react"
import { sameProject, taskInProject, type AgentTask, type TaskSummary } from "../../shared/agent"
import { useIDE } from "../store"
import { AssistantModel } from "./AssistantModel"
import { CompanionBody } from "./Companion"
import { Glyph } from "./ComposerIcon"
import { statusText } from "./Conversation"
import { usePersonal } from "./personal"
import { openSettings, previewTask, useAgent } from "./session"
import { StudioAvatar, useSkin } from "./Studio"
import "./assistant-desk-home.css"

function Identity({project}:{project?:string}){
  const name=useAgent(s=>s.assistantName)
  const skin=useSkin(s=>s.skin)
  const identity=usePersonal(s=>s.value.identity.trim())||"全局助理"
  if(project!==undefined)return <div className="adh-project">
    <div className="adh-avatar"><StudioAvatar skin={skin} size={29}/><i><Glyph icon="folder" size={13}/></i></div>
    <div>
      <strong title={name}>项目专属 · {name}</strong>
      <small>项目 <Glyph icon="folder" size={13}/><span title={project}>{project}</span></small>
    </div>
  </div>

  return <div className="adh-hanger">
    <div className="adh-badge">
      <svg className="adh-clip" aria-hidden="true" width="36" height="56" viewBox="0 0 36 56">
        <rect x="11" y="-2" width="14" height="18" rx="2" fill="currentColor"/>
        <path d="M12 15h12q4 0 2 4l-4 8h-8l-4-8q-2-4 2-4Z" fill="none" stroke="currentColor" strokeWidth="2"/>
        <rect x="14" y="24" width="8" height="12" rx="2" fill="currentColor"/>
        <rect x="15" y="34" width="6" height="17" rx="3" fill="currentColor" stroke="var(--soft)" strokeWidth=".5"/>
        <path d="M16.5 35v13" stroke="white" opacity=".8"/>
      </svg>
      <div className="adh-card">
        <div className="adh-avatar"><StudioAvatar skin={skin} size={44}/></div>
        <div className="adh-name">
          <b><Glyph icon="layers" size={12}/> AmbAI</b>
          <strong title={name}>{name}</strong>
          <small title={identity}>{identity}</small>
        </div>
        <div className="adh-foot">
          <button type="button" onClick={()=>openSettings("bot")}><Glyph icon="sliders" size={13}/>助理设置</button>
          <i aria-hidden="true"/>
        </div>
      </div>
    </div>
  </div>
}

function Empty({output=false}:{output?:boolean}){
  return <div className="adh-empty" data-empty={output?"outputs":"tasks"}>
    <i>{output?<svg width="19" height="19" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 2 3 7v10l9 5 9-5V7ZM3 7l9 5 9-5m-9 5v10"/>
    </svg>:<Glyph icon="sideChat" size={19}/>}</i>
    {output?"成果会留在这里":"等待安排，随时开工"}
    <small>{output?"任务完成后，在这里查看回传的结果":"在对话中交代工作，执行进展会同步到这里"}</small>
  </div>
}

function Details({tasks,source,project}:{tasks:TaskSummary[];source?:AgentTask;project:boolean}){
  const [limit,show]=useState(6)
  const [outputLimit,showOutputs]=useState(4)
  // 产物只取当前助理实际收到的回传。失败、停止和授权变化的通知不算成果。
  const reports=new Map(source?.messages.flatMap(m=>m.reportFor&&!m.topicRevoked&&!m.transient&&m.role==="主助手"&&m.text.trim()
    ?[[m.reportFor,m.text] as const]:[]))
  const outputs=tasks.filter(t=>t.status==="done"&&t.dispatchedBy===source?.id&&reports.has(t.id))
  return <>
    <section className="adh-tasks">
      <header>{project?"项目任务":"助理任务"}<AssistantModel/></header>
      {!tasks.length&&<Empty/>}
      {tasks.slice(0,limit).map(t=>{
        const status=statusText[t.status]+(t.queued?" · 排队 "+t.queued:"")
        return <button type="button" className="adh-row" key={t.id} data-assistant-task={t.id} data-state={t.status}
          onClick={()=>previewTask(t.id)} title={t.title+" · "+status}>
          <Glyph icon="sideChat" size={15}/><span>{t.title}</span>
          <small>{status}</small>{t.unread&&<i aria-label="未读"/>}
        </button>
      })}
      {tasks.length>limit&&<button className="ab-link" onClick={()=>show(limit+10)}>显示更多任务</button>}
    </section>
    <section className="adh-outputs">
      <header>{project?"项目产物":"工作产物"}</header>
      {!outputs.length&&<Empty output/>}
      {outputs.slice(0,outputLimit).map(t=><button type="button" className="adh-row" key={t.id} data-assistant-output={t.id}
        title={"查看完整结果 · "+t.title} onClick={()=>previewTask(t.id)}>
        <Glyph icon="file"/><span>{t.title}<small>{reports.get(t.id)}</small></span><Glyph icon="arrow" size={14}/>
      </button>)}
      {outputs.length>outputLimit&&<button className="ab-link" onClick={()=>showOutputs(outputLimit+10)}>显示更多成果</button>}
    </section>
  </>
}

export function AssistantDeskHome(){
  const p=useIDE(s=>s.p)
  const index=useAgent(s=>s.index)
  const task=useAgent(s=>s.task)
  const belongs=(t:TaskSummary)=>!t.archived&&taskInProject(t,p)&&t.target===(p?.active||"")
  const source=task&&belongs(task)?task:undefined
  const project=p?(index.projects.find(item=>sameProject(item,p))?.alias||p.title):undefined
  const tasks=index.tasks.filter(t=>t.dispatchedBy&&belongs(t)).sort((a,b)=>b.updated.localeCompare(a.updated))
  return <CompanionBody key={JSON.stringify([p?.token,p?.active])} task={source} home={{
    scope:p?"project":"global",
    identity:<Identity project={project}/>,
    details:<Details tasks={tasks} source={source} project={!!p}/>
  }}/>
}
