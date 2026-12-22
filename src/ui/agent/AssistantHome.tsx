import { useState } from "react"
import { sameProject } from "../../shared/agent"
import { roleLabel } from "../../shared/product"
import { productCode } from "../../shared/productReplay"
import type { Project } from "../../shared/types"
import { target } from "../store"
import { Glyph } from "./ComposerIcon"
import { statusText } from "./Conversation"
import { ProjectBoard } from "./ProjectBoard"
import { MemoryBook } from "./MemoryBook"
import { ArtifactIndex } from "./ArtifactIndex"
import { assistantDraft, defaultAssistantName, newChat, openTask, openTool, perform, previewTask, renameAssistant, selectProject, useAgent } from "./session"
import "./assistant-home.css"

function compactPath(path: string) {
  if (path.length <= 52) return path
  const parts = path.split(/[\\/]/)
  return parts.length > 4 ? "…\\" + parts.slice(-4).join("\\") : path
}

export function AssistantName() {
  const name = useAgent(s => s.assistantName)
  const [value, edit] = useState<string>()
  function save(next: string) {
    perform(() => {
      renameAssistant(next)
      edit(undefined)
    })
  }
  if (value === undefined) return <div className="ah-name">
    <h1 title={name}>{name}</h1>
    <button type="button" title="修改助理名称" aria-label="修改助理名称" onClick={()=>edit(name)}>
      <Glyph icon="pencil" size={18}/>
    </button>
  </div>
  return <form className="ah-name" onSubmit={e=>{e.preventDefault();save(value)}}
    onKeyDown={e=>{
      if (e.key === "Escape" && !e.nativeEvent.isComposing) {
        e.preventDefault()
        e.stopPropagation()
        edit(undefined)
      }
    }}>
    <input autoFocus aria-label="助理名称" maxLength={20} value={value} onFocus={e=>e.target.select()}
      onChange={e=>edit(e.target.value)} placeholder="输入助理名称"/>
    <button type="submit" disabled={!value.trim()}>保存</button>
    <button type="button" onClick={()=>edit(undefined)}>取消</button>
    <button type="button" title={"恢复为"+defaultAssistantName} onClick={()=>save(defaultAssistantName)}>恢复默认</button>
  </form>
}

function Globe() {
  return <svg className="ah-globe" viewBox="0 0 430 200" fill="none" aria-hidden="true">
    <g transform="translate(258 105) rotate(-22)" stroke="#81e5c6" strokeWidth=".9">
      <circle r="83" fill="#183f3a" />
      {[-64, -35, 0, 35, 64].map(y =>
        <ellipse key={y} cy={y} rx={Math.sqrt(83 ** 2 - y ** 2)} ry="9" opacity=".5"/>)}
      {[24, 49, 69].map(rx => <ellipse key={rx} rx={rx} ry="83" opacity=".64"/>)}
      <ellipse rx="142" ry="41" strokeDasharray="3 4" />
      <path d="M-142 0 Q-139 41 0 41 T142 0" strokeWidth="1.7"/>
      <circle cx="-113" cy="25" r="5" fill="#ddfff4"/>
      <circle cx="131" cy="16" r="4" fill="#81e5c6"/>
      <circle cx="0" cy="-83" r="3.5" fill="#ddfff4"/>
    </g>
  </svg>
}

// 只读已有索引。进入具体任务时由 openTask 重新核对项目和目标。
export function AssistantHome({ project }: { project?: Project }) {
  const { index, opening, sending } = useAgent()
  const [search, setSearch] = useState("")
  const [filter, setFilter] = useState("全部")
  const [memory, showMemory] = useState(false)
  const [artifacts,showArtifacts]=useState(false)
  const active = target(project)
  const draft = assistantDraft(project)
  const hasDraft = draft && (draft.text.trim() || draft.attachments.length || draft.selections.length || draft.refs.length || draft.memory || draft.steps)
  const location = project && (productCode(project) || draft?.options.isolated) ? "隔离副本" : "原工程"
  const scope = project ? index.tasks.filter(t => sameProject(t, project) && t.target === project.active) : index.tasks
  const needle = search.trim().toLowerCase()
  const rows = scope.filter(t => filter === "全部" || (filter === "项目任务" ? !!t.entry : !t.entry))
    .map(t => {
      const owner = t.entry && index.projects.find(p => sameProject(t, p))
      const source = !t.entry ? "普通对话" : owner ? owner.title : "历史项目"
      return { t, source }
    })
    .filter(({t, source}) => [t.title, source, t.entry, t.root, t.target].join(" ").toLowerCase().includes(needle))
  const disabled = opening || sending
  const needsTarget = project && !active && project.targets.length > 0
  return <main className="cp-scroll" data-page={project ? "projectAssistant" : "globalAssistant"}>
    <div className="ah-home">
      <header className="ah-hero">
        {project ? <ProjectBoard chip={active?.device || project.product?.chip}/> : <Globe/>}
        <div className="ah-content">
          {project ? <h1 title={project.title}>{project.title}</h1> : <AssistantName/>}
          <p title={project?.root}>{project ? compactPath(project.root) : "全局提问不附带项目资料。选择已有任务，回到原对话继续。"}</p>
          <div className="ah-controls">
            <button className="ah-ask" data-assistant-ask="" disabled={disabled || needsTarget} onClick={newChat}>
              <Glyph icon={hasDraft ? "sideChat" : "add"} size={18}/>
              {hasDraft ? "继续草稿" : project ? "项目提问" : "全局提问"}
            </button>
            {!project && <button onClick={()=>previewTask()}><Glyph icon="layers"/>任务工作台</button>}
            {project && <button disabled={disabled} onClick={()=>openTool("standard")}><Glyph icon="sliders"/>项目管理</button>}
            {project?.active && <button aria-expanded={artifacts} disabled={disabled} onClick={()=>{showMemory(false);showArtifacts(!artifacts)}}>
              <Glyph icon="layers"/>{artifacts?"返回任务":"产物与验证"}
            </button>}
            <button aria-expanded={memory} disabled={disabled} onClick={()=>{showArtifacts(false);showMemory(!memory)}}>
              <Glyph icon="memory"/>{memory?"返回任务":"记忆与复用"}
            </button>
          </div>
        </div>
      </header>
      {project && <div className="ah-context">
        <label><Glyph icon="chip"/>当前目标
          {project.targets.length ? <select aria-label="助理目标" disabled={disabled} value={project.active}
            onChange={e=>{const target=e.target.value;perform(()=>selectProject({source:"target",target}))}}>
            {!active && <option value="" disabled>选择目标</option>}
            {project.targets.map(t=><option value={t.id} key={t.id}>{roleLabel(project.product,t)} · {t.backend}</option>)}
          </select> : <b>未识别目标</b>}
        </label>
        <span><Glyph icon="code"/>工具链<b>{active?.backend || "未选择"}</b></span>
        <span><Glyph icon={location==="原工程"?"computer":"copy"}/>工作位置<b>{location}</b></span>
      </div>}
      {artifacts && project?.active ? <ArtifactIndex key={project.token} project={project}/> : memory ? <MemoryBook key={project?.token} project={project}/> : <>
      <div className="ah-heading">
        <h2>{project ? "当前目标的任务" : "最近任务"}</h2>
        {!project && <div className="ah-filters" role="group" aria-label="任务范围">
          {["全部", "普通对话", "项目任务"].map(name=>
            <button key={name} aria-pressed={filter===name} onClick={()=>setFilter(name)}>{name}</button>)}
        </div>}
        <input type="search" aria-label="搜索助理任务" placeholder={project?"搜索当前目标的任务":"搜索任务、项目或路径"}
          value={search} onChange={e=>setSearch(e.target.value)}/>
      </div>
      {rows.map(({t,source}) => <div className="ah-task-row" key={t.id}><button className="ah-task" data-assistant-task={t.id}
        disabled={disabled} onClick={()=>perform(()=>openTask(t))} title={[t.title,t.entry,t.target].filter(Boolean).join("\n")}>
        <i><Glyph icon={t.entry?"folder":"sideChat"} size={19}/></i>
        <span><b>{t.title}</b>
          {!project && <small title={t.root || t.entry}>{source}{t.entry && "　·　" + compactPath(t.root || t.entry)}</small>}
        </span>
        <span className="ah-state" data-status={t.status}>{statusText[t.status]}{t.queued>0 && " · 排队 "+t.queued}</span>
        <time dateTime={t.updated}>{new Date(t.updated).toLocaleString("zh-CN",{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"})}</time>
        <Glyph icon="arrow"/>
      </button>
        {!project && <button className="ah-preview" title="在工作台预览" aria-label={"预览任务 "+t.title}
          onClick={()=>previewTask(t.id)}><Glyph icon="rightPanel"/></button>}
      </div>)}
      {!rows.length && <div className="ah-empty" role="status">
        <Glyph icon={needle?"summary":"sideChat"} size={28}/>
        {needle || filter!=="全部" ? "没有匹配的任务" : needsTarget ? "选择目标后查看任务" :
          project ? "当前目标还没有任务，点击「"+(hasDraft?"继续草稿":"项目提问")+"」开始。" : "还没有任务，从上方开始第一次对话。"}
      </div>}
      </>}
    </div>
  </main>
}
