import { InboxPage, MailEntry } from "./Inbox"
import type { AgentProject } from "../../shared/agent"
import { sameProject } from "../../shared/agent"
import { roleLabel } from "../../shared/product"
import { useIDE } from "../store"
import { openAssistant, openTool, perform, returnToChat, selectProject, startInProject, useAgent } from "./session"
import { AssistantHome } from "./AssistantHome"
import { standardScan, checkStandard } from "./standardScan"
import { Glyph } from "./ComposerIcon"
import { ProjectOverview } from "./ProjectOverview"
import { ResourceCenter } from "./ResourceCenter"
import { ProjectToolRecords, PublicTools } from "./PublicTools"
import { ToolContent } from "./Tools"
import { toolItems } from "./toolItems"

const tabs: {id:string; title:string; pages:string[]}[] = [
  { id:"standard", title:"概览", pages:[] },
  { id:"keilTree", title:"Keil", pages:["keilTree","build","debug","checkpoints"] },
  { id:"config", title:"工程配置", pages:["config","platform","blueprint","checks","plan"] },
  { id:"hardware", title:"硬件设计", pages:[] },
  { id:"knowledge", title:"项目知识", pages:["knowledge","materials","resources","permissions","rules","extensions"] },
  { id:"tests", title:"测试验证", pages:["tests","replay","projectSimulation","bench","device","reports","toolRecords"] },
  { id:"versions", title:"版本管理", pages:["versions","backups","copies","delivery"] }
]
export const isUtility = (page:string) => ["utilities","trace","simulation","toolHistory"].includes(page)
const isPublic = (page:string) => isUtility(page) || page==="resourceCenter" || page==="wizard"
const numberAndModel = (p:AgentProject) => /^(\d{4,})_([^_]+)_/.exec(p.root.split(/[\\/]/).pop() || "")
const copyPrefix = (p:AgentProject) => p.title.startsWith("副本 · ") ? "副本 · " : ""
export function shortName(p:AgentProject) {
  if(p.alias) return p.alias
  const match = numberAndModel(p)
  return match ? copyPrefix(p)+match[1]+" "+match[2] : p.title
}

export function PageBar() {
  const {page,returnTo,opening,assistantName} = useAgent()
  const busy = useIDE(s=>s.busy)
  const origin=returnTo?.project
  const code=origin && numberAndModel(origin)?.[1]
  const name=origin && (code ? copyPrefix(origin)+code : origin.title)
  const shared=page==="inbox" || isPublic(page) || page==="globalAssistant"
  const project=useIDE(s=>s.p)
  return <>
    <button className="cp-back" data-agent-action="return-chat" disabled={opening} title={origin?.root}
      onClick={()=>perform(returnToChat)}><Glyph icon="goBack"/>{name && shared?"返回 "+name+" 对话":"返回对话"}</button>
    <i className="cp-divider"/><strong>{page==="projectAssistant"?"项目专属"+assistantName:page==="globalAssistant"?"全局助理":shared?"公共功能":"项目管理"}</strong>
    <div className="fill"/>{busy && <span>{busy}</span>}
    {project && page!=="projectAssistant" &&
      <button className="ah-entry" data-agent-action="project-assistant" title={project.root} disabled={opening}
        onClick={()=>perform(()=>openAssistant("projectAssistant"))}><Glyph icon="chip"/>项目专属{assistantName}{shared && <><i/><span>{shortName(project)}</span></>}</button>}
    {shared ? page!=="inbox" && page!=="globalAssistant" && <span className="cp-scope">无需打开项目</span> :
      <button className="cp-ide" onClick={()=>openTool("keilTree")}>查看 Keil 工程树 <Glyph icon="arrow" size={14}/></button>}
  </>
}

export function CenterPage(){
  const {page,returnTo,opening,index}=useAgent()
  const p=useIDE(s=>s.p)
  const scan=standardScan()
  const report=scan.token===p?.token ? scan.result : undefined
  if(page==="inbox")return <InboxPage/>
  if(page==="globalAssistant") return <AssistantHome/>
  if(page==="projectAssistant" && p) return <AssistantHome project={p}/>
  if(isPublic(page)) return <main className="cp-scroll" data-page={page}>
    {page==="resourceCenter" ? <ResourceCenter open={openTool}/> :
      page==="wizard" ? <div className="cp-wrap cp-wizard">
        <button onClick={()=>openTool("resourceCenter")}><Glyph icon="goBack"/>资源中心</button>
        <ToolContent tool={page} open={openTool}/>
      </div> : <PublicTools initial={page==="simulation"?"simulation":page==="toolHistory"?"history":"trace"}/>}
  </main>
  if(!p) return <p role="status">{opening?"正在打开项目…":"请先打开项目。"}</p>
  const tab=tabs.find(t=>t.id===page || t.pages.includes(page))
  const parts=numberAndModel(p)
  const app=report?.firmware.find(f=>f.role==="app")
  const code=parts?.[1] || app?.buildCode || app?.code
  const model=index.projects.find(item=>sameProject(item,p))?.alias || p.product?.model || p.title
  const chip=p.product?.chip || p.targets.find(t=>t.id===p.active)?.device
  const backends=[...new Set(p.targets.map(t=>t.backend))]
  const detail=[code && "#"+code,chip,backends.map(b=>b==="GCC"?b:"Keil "+b).join(" / ")].filter(Boolean)
  const different=!returnTo?.project || !sameProject(returnTo.project,p) || p.active!==returnTo.project.active
  const overview=page==="standard"
  return <main className="cp-scroll" data-page={page}>
    <div className={"cp-wrap"+(overview?" cp-overview":" cp-detail")}>
      <header className="cp-hero">
        <div className="cp-ident" title={[p.root,p.product?.description,app?.code && "源码编号 "+app.code,app?.buildCode && "输出编号 "+app.buildCode].filter(Boolean).join("\n")}>
          <h1>{model.startsWith("副本 · ")?"":copyPrefix(p)}{model}</h1>
          <p><span>{detail.join("　·　") || p.root}</span></p>
        </div>
        <div className="fill"/>
        {overview && report && <div className="cp-checked">
          <button title={"重新检查 · 上次检查 "+new Date(report.checkedAt).toLocaleString("zh-CN")}
            aria-label="重新检查" onClick={()=>void checkStandard(p)}><Glyph icon="refresh" size={17}/></button>
        </div>}
        {!overview && p.targets.length>0 && <select aria-label="项目目标" value={p.active} disabled={opening}
          onChange={e=>{const target=e.target.value;perform(()=>selectProject({source:"target",target}))}}>
          {!p.active && <option value="" disabled>选择目标</option>}
          {p.targets.map(t=><option key={t.id} value={t.id}>{roleLabel(p.product,t)} · {t.backend}</option>)}
        </select>}
        {different && <button className="cp-enter" onClick={()=>perform(()=>startInProject())} disabled={opening}>
          <Glyph icon="sideChat"/>进入{code?" "+copyPrefix(p)+code+" ":"项目"}对话</button>}
      </header>
      <nav className="cp-tabs" aria-label="项目管理">
        {tabs.map(t=><button key={t.id} data-page-link={t.id} aria-current={tab===t}
          onClick={()=>openTool(t.id)}>{t.title}</button>)}
        <MailEntry project={p}/>
      </nav>
      {!!tab?.pages.length && <nav className="cp-sub" aria-label={tab.title}>
        {tab.pages.map(id=><button key={id} data-page-link={id===tab.id?undefined:id} aria-current={page===id}
          onClick={()=>openTool(id)}>{id==="extensions"?"技能与服务":toolItems.find(t=>t.id===id)?.label}</button>)}
      </nav>}
      {overview ? report ? <ProjectOverview key={p.token} p={p} report={report} open={openTool}/> :
        scan.token===p.token && scan.error ? <p role="alert">{scan.error} <button onClick={()=>void checkStandard(p)}>重新检查</button></p> :
          <p role="status">正在读取项目配置和检查结果…</p> :
        page==="toolRecords" ? <ProjectToolRecords p={p}/> : <ToolContent tool={page} open={openTool}/>}
    </div>
  </main>
}
