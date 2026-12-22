import {keyIds,personal,setPersonal,usePersonal} from "./personal"
import { Onboarding } from "./Onboarding"
import { FirstUseTips } from "./FirstUseTips"
import {chord} from "./SettingsControls"
import { MailEntry, MailWatcher, MailReturn } from "./Inbox"
import { Fragment, useEffect, useRef, useState } from "react"
import { roleLabel } from "../../shared/product"
import { createRoot } from "react-dom/client"
import type { AgentProject, TaskSummary } from "../../shared/agent"
import { sameProject, taskInProject } from "../../shared/agent"
import { Dialogs } from "../Dialogs"
import { get, invoke, set, useIDE, put, readLocal } from "../store"
import "../main.css"
import { Composer } from "./Composer"
import {ProjectFind} from "./ProjectFind"
import { Conversation } from "./Conversation"
import { TaskMenu } from "./TaskMenu"
import { ProjectActions } from "./ProjectActions"
import { AssistantIdentity, AssistantWelcome } from "./AssistantChat"
import { WorkspaceStart, usePromptMotion } from "./WorkspaceStart"
import { TaskDesk, TaskLinks } from "./TaskDesk"
import { Auxiliary } from "./Auxiliary"
import { ToolContent } from "./Tools"
import { toolItems } from "./toolItems"
import { Glyph } from "./ComposerIcon"
import { AccountDialog } from "./Account"
import { Preferences, ProfileMenu } from "./Preferences"
import { TaskCenter } from "./TaskCenter"
import { KeilBar } from "./KeilBar"
import { TaskRail, WorkbenchTools } from "./WorkbenchTools"
import { standardScan, checkStandard } from "./standardScan"
import {
  act,
  change,
  chooseProject,
  closeDialog,
  closePanel,
  closeSettings,
  connect,
  current,
  inform,
  manageProject,
  openAssistant,
  openAccount,
  assistantIndex,
  returnToChat,
  newChat,
  openSettings,
  openTask,
  openTool,
  perform,
  previewTask,
  saveExtensions,
  selectProject,
  send,
  togglePanel,
  transfer,
  update,
  useAgent
} from "./session"
import { CenterPage, PageBar, isUtility, shortName } from "./CenterPage"
import "./agent.css"
import "./center-page.css"
import { StudioAvatar, useSkin } from "./Studio"
import "./navigation.css"
import "./workspace-start.css"

const paths = {
  search: "M20 20l-4.8-4.8M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0",
  panel: "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2Zm4 0v16",
  tools: "m14 5 2 2 4-4a6 6 0 0 1-7.4 7.8L5 19a2 2 0 0 1-3-3l8.1-7.4A6 6 0 0 1 18 1l-4 4Z",
  chat: "M12 3a9 9 0 1 1-4 17l-5 1 1-5A9 9 0 0 1 12 3ZM8 12h8m-4-4v8",
  expand: "M3 9V4h6m6 0h6v5m0 6v5h-6m-6 0H3v-5",
  shrink: "M9 4v5H4m17 0h-6V4m0 16v-5h6m-17 0h5v5",
  open: "M4 11h17l-3 9H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l3 3h5a2 2 0 0 1 2 2",
  plus: "M3 5h7l2 3h9v11H3ZM12 11v5m-2.5-2.5h5",
  alert: "M12 7v6m0 3v.5M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0"
}
function Mark({ id, size = 16 }: { id: keyof typeof paths; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[id]} />
    </svg>
  )
}
const status = {
  idle: "已关联",
  running: "正在执行",
  waiting: "等待审阅",
  copy: "待应用",
  interrupted: "已中断",
  stopped: "已停止",
  failed: "未完成",
  done: "已完成"
}
function TaskList({ items }: { items: TaskSummary[] }) {
  const selected = useAgent((s) => !s.page && s.task?.id)
  const [menu,show]=useState<{item:TaskSummary;x:number;y:number}>()
  return <>{menu&&<TaskMenu at={menu} dismiss={()=>show(undefined)}/>}{items.map((t) => (
    <button
      key={t.id}
      className="aw-row aw-task"
      data-agent-task={t.id}
      aria-current={t.id === selected}
      onContextMenu={e=>{e.preventDefault();show({item:t,x:e.clientX,y:e.clientY})}}
      onClick={() => perform(async()=>{
        if(t.unread)await invoke("agentOrganize",{id:t.id,action:"read"})
        await openTask(t)
      })}
      title={[t.title, status[t.status], new Date(t.updated).toLocaleString("zh-CN")].join("\n")}
    >
      <span>{t.pinned?"↑　":""}{t.unread?"●　":""}{t.title}</span>
      {t.queued > 0 && <small>排队 {t.queued}</small>}
      {t.status !== "done" && t.status !== "idle" && (
        <i aria-label={status[t.status]} data-state={t.status} />
      )}
    </button>
  ))}</>
}
type SidebarProps = { collapse: () => void; search: boolean; toggleSearch: () => void }
function projectTitle(item: AgentProject, items: AgentProject[]) {
  const siblings = items.filter((p) => shortName(p) === shortName(item) && p.entry !== item.entry)
  if (!siblings.length) return shortName(item)
  const parts = (p: AgentProject) => p.entry.split(/[\\/]/).filter(Boolean)
  const own = parts(item)
  for (let depth = 1; depth <= own.length; depth++) {
    const name = own.slice(-depth).join("/")
    if (siblings.every((other) => parts(other).slice(-depth).join("/") !== name)) return name
  }
  return item.entry
}
function Sidebar({ collapse, search, toggleSearch }: SidebarProps) {
  const skin=useSkin(s=>s.skin)
  const { index, task, page, opening, sending, assistantName, assistant } = useAgent()
  const p = useIDE((s) => s.p)
  const scan = standardScan()
  const issues = scan.token === p?.token ? scan.result?.findings.filter(f => f.level !== "info").length : undefined
  const countKey = (item: AgentProject) => "next.agent.pending/"+JSON.stringify([item.uid,item.root,item.entry])
  useEffect(() => {
    if (p && issues !== undefined) localStorage.setItem(countKey(p), String(issues))
  }, [p, issues])
  const [term, query] = useState("")
  const [hidden, fold] = useState<string[]>([])
  const needle = search ? term.toLowerCase().trim() : ""
  const [matches,foundIds]=useState<string[]>([])
  useEffect(()=>{
    foundIds([])
    if(!needle)return
    let live=true
    const timer=setTimeout(()=>perform(async()=>{
      const ids=await invoke("agentSearchHistory",{query:needle})
      if(live)foundIds(ids)
    }),220)
    return ()=>{live=false;clearTimeout(timer)}
  },[needle,p?.token])
  const found = index.tasks.filter(t=>matches.includes(t.id)||(t.title+" "+t.entry).toLowerCase().includes(needle))
  const [tour,guide]=useState(()=>!readLocal("intro.v1",false)&&!index.projects.length&&!index.tasks.length)
  const archivedTasks=found.filter(t=>t.archived)
  const matching=found.filter(t=>!t.archived).sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned))
  const plain = matching.filter((t) => !t.entry)
  const projects = index.projects.filter(item=>!item.archived).sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned))
  const archived = index.projects.filter(item=>item.archived)
  const otherArchived=archivedTasks.filter(t=>needle||!projects.some(item=>sameProject(t,item)))
  const projectClick=useRef<number|undefined>(undefined)
  useEffect(()=>{
    // 双击和其它导航动作优先，避免延迟的单击覆盖刚选中的会话。
    const cancel=()=>window.clearTimeout(projectClick.current)
    document.addEventListener("pointerdown",cancel,true)
    return ()=>{
      cancel()
      document.removeEventListener("pointerdown",cancel,true)
    }
  },[])
  function visitProject(item:AgentProject, clicks:number) {
    window.clearTimeout(projectClick.current)
    const open=()=>perform(()=>openAssistant("projectAssistant",item.entry))
    if(!clicks) open()
    else if(clicks===1) projectClick.current=window.setTimeout(open,240)
    else if(clicks===2) perform(()=>manageProject(item))
  }
  const history = matching.filter((t) => t.entry && !index.projects.some((item) => sameProject(t, item)))
  return (
    <aside className="aw-aside">
      <div className="aw-side-title">
        <svg viewBox="0 0 32 32" width="31" height="31" aria-hidden="true">
          <rect width="32" height="32" rx="9" fill="#14352f"/>
          <path fill="white" d="M5 24L15 7H20L10 24Z"/><path fill="#70d9b2" d="M16 21L21 12L27 24H22L20 21Z"/>
        </svg>
        <b>AmbAI</b><div className="fill"/>
        <button onClick={collapse} title="收起侧栏" aria-label="收起侧栏">
          <Mark id="panel" />
        </button>
        <button onClick={toggleSearch} title={"搜索任务（"+personal().shortcuts.search+"）"} aria-label="搜索任务">
          <Mark id="search" size={17} />
        </button>
      </div>
      {tour&&!readLocal("intro.v1",false)&&personal().guide!=="精简引导"&&!search&&!projects.length&&!index.tasks.length&&<div className="studio-intro"><button onClick={()=>useAgent.setState({welcome:true,accountOpen:true})}>首次使用指南</button>
        <button aria-label="跳过首次使用指南" onClick={()=>{put("intro.v1",true);guide(false)}}>跳过</button></div>}
      {search && (
        <input
          autoFocus
          type="search"
          value={term}
          onChange={(e) => query(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault()
              toggleSearch()
            }
          }}
          maxLength={256} placeholder="搜索项目、会话和消息"
          aria-label="搜索项目和历史任务"
        />
      )}
      <button className="aw-row aw-new" aria-current={!task && !page && !assistant} data-agent-action="new" onClick={newChat}>
        <Glyph icon="pencil" />
        新建任务
        <kbd>{personal().shortcuts.newTask.replaceAll("+"," ")}</kbd>
      </button>
      <button className="aw-row" data-agent-action="global-assistant" aria-current={page === "globalAssistant" || (assistant&&!p&&!page)}
        title={assistantName + " · 全局助理"} disabled={opening || sending} onClick={() => perform(() => openAssistant("globalAssistant"))}>
        <StudioAvatar skin={skin} size={18}/><span>{assistantName}</span>
      </button>
      <MailEntry/>
      <button className="aw-row" data-agent-action="projects" onClick={() => chooseProject()}>
        <Mark id="open" />
        打开项目
      </button>
      <button className="aw-row" data-agent-action="resourceCenter" aria-current={page==="resourceCenter"||page==="wizard"} onClick={()=>openTool("resourceCenter")}>
        <Glyph icon="library"/>资源中心
      </button>
      <button className="aw-row" data-agent-action="utilities" aria-current={isUtility(page)} onClick={()=>openTool("utilities")}>
        <Mark id="tools"/>通用工具
      </button>
      <div className="aw-project-heading">项目<div className="fill"/>
        <button title="打开项目" onClick={()=>chooseProject()}><Glyph icon="add"/></button>
      </div>
      <div className="aw-scroll">
        {projects.map((item) => {
          const tasks = matching.filter((t) => sameProject(t, item))
          if (needle && !tasks.length && ![item.alias,item.title].join(" ").toLowerCase().includes(needle)) return null
          const closed = hidden.includes(item.entry)
          const selected = sameProject(item,p)
          const count = selected ? issues : Number(localStorage.getItem(countKey(item)))
          const label = projectTitle(item,index.projects)
          return (
            <section className="aw-group" key={item.entry}>
              <div className={"aw-folder pm-project" + (selected ? " selected" : "")}
                onContextMenu={e=>{e.preventDefault();window.clearTimeout(projectClick.current);e.currentTarget.querySelector<HTMLButtonElement>(".pm-more")?.click()}}>
                <button
                  className="aw-row"
                  title={label+"\n"+item.entry+"\n双击进入项目管理"}
                  disabled={opening || sending}
                  onClick={e=>visitProject(item,e.detail)}
                >
                  <Glyph icon={item.pinned?"pin":"folder"} size={16}/>
                  <span>{label}</span>
                </button>
                {tasks.length > 0 && (
                  <button
                    className={closed ? "aw-fold folded" : "aw-fold"}
                    title={closed ? "展开历史会话" : "收起历史会话"}
                    aria-expanded={!closed}
                    onClick={() =>
                      fold(closed ? hidden.filter((k) => k !== item.entry) : [...hidden, item.entry])
                    }
                  >
                    <Glyph icon="down" size={15} />
                  </button>
                )}
                <div className="pm-controls">
                  {!!count && <button data-agent-action="standard" className="aw-manage" disabled={opening || sending}
                    aria-label={label+"，"+count+" 项待处理"}
                    title={"查看待处理事项 · "+(selected?"":"上次检查 ")+count+" 项"}
                    onClick={()=>perform(()=>manageProject(item,"checks"))}><small>{count}</small></button>}
                  <ProjectActions item={item} label={label} archived={index.tasks.filter(t=>t.archived&&sameProject(t,item))}/>
                </div>
              </div>
              {!closed && <TaskList items={tasks} />}
            </section>
          )
        })}
        {otherArchived.length>0 && <details className="pm-archive"><summary>已归档会话（{otherArchived.length}）</summary><TaskList items={otherArchived}/></details>}
        {archived.length>0 && <details className="pm-archive">
          <summary>已归档项目（{archived.length}）</summary>
          {archived.map(item=><div key={item.entry} className="pm-restore">
            <span title={item.root}>{shortName(item)}</span>
            <button disabled={opening||sending} onClick={()=>perform(()=>invoke("agentProject",{item,action:"restore"}))}>恢复</button>
          </div>)}
        </details>}
        {history.length > 0 && (
          <section className="aw-group aw-plain" aria-label="历史项目">
            <div className="aw-folder">
              <span className="aw-row">历史项目</span>
            </div>
            <TaskList items={history} />
          </section>
        )}
        {plain.length > 0 && (
          <section className="aw-group aw-plain">
            <div className="aw-folder">
              <button className="aw-row" onClick={() => perform(() => selectProject({ source: "none" }))}>
                普通对话
              </button>
              <button title="新建普通对话" onClick={() => perform(() => selectProject({ source: "none" }))}>
                <Glyph icon="add" />
              </button>
            </div>
            <TaskList items={plain} />
          </section>
        )}
        {needle &&
          !found.length &&
          !index.projects.some((p) => [p.alias,p.title].join(" ").toLowerCase().includes(needle)) && (
            <div className="aw-no-results">没有匹配的任务</div>
          )}
      </div>
      <ProfileMenu />
    </aside>
  )
}
function Projects() {
  const { index, transfer: link, opening, error } = useAgent()
  const [section, show]=useState<"open"|"svn"|"">("")
  const [url, setUrl] = useState("")
  const [name, setName] = useState("")
  const [rev, setRev] = useState("")
  const { host, p } = useIDE()
  const entries = [...new Set([...index.projects.map((x) => x.entry), ...(host?.recent || [])])].filter(
    (entry) => entry !== host?.sample && !index.removedEntries?.includes(entry) && !index.projects.some(x=>x.entry===entry && x.archived)
  )
  const recent=entries.map(entry=>{
    const item=index.projects.find(x=>x.entry===entry)
    const title=item?shortName(item):entry.split(/[\\/]/).filter(Boolean).pop()||entry
    return {entry,title,selected:item?sameProject(item,p):p?.entry===entry}
  })
  const needsTarget=p?.targets.length&&(!p.active||p.product?.selectionBlocked)
  return (
    <div
      className="aw-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !opening) closeDialog()
      }}
    >
      <div className="aw-projects pm-picker" role="dialog" aria-modal="true" aria-label="选择项目">
        <div className="aw-dialog-head">
          <strong>{link ? "将对话转入项目" : "选择项目"}</strong>
          <button title="关闭" disabled={opening} onClick={closeDialog}>
            <Glyph icon="close" size={19} />
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="aw-project-buttons">
          <button className="pm-open" disabled={opening} aria-expanded={section==="open"} onClick={()=>show(section==="open"?"":"open")}>
            <Mark id="open" size={19}/>打开项目
          </button>
          {!link && <button disabled={opening} onClick={() => openTool("wizard")}>
            <Mark id="plus" size={19}/>新建项目
          </button>}
          {!link && <button disabled={opening} aria-expanded={section==="svn"} onClick={() => show(section==="svn"?"":"svn")}>
            <Glyph icon="branch" size={18}/>SVN 检出
          </button>}
        </div>
        {section==="open" && <div className="pm-sources">
          <button disabled={opening} data-agent-source="folder" onClick={()=>perform(()=>selectProject({source:"folder"}))}>
            <Mark id="open"/>打开文件夹
          </button>
          <button disabled={opening} data-agent-source="file" title="选择 Keil 工程文件" onClick={()=>perform(()=>selectProject({source:"file"}))}>
            <Glyph icon="file"/>打开工程
          </button>
        </div>}
        {!link&&!entries.length&&!p&&section!=="svn"&&<p className="pm-help">选择项目文件夹或 Keil 工程文件，查看工程无需登录。</p>}
        {!link&&host&&!host.tools.uv4&&section==="open"&&<p className="pm-help">尚未找到 Keil，浏览工程不受影响。
          <button disabled={opening} onClick={()=>openSettings("paths")}>检查运行环境</button></p>}
        {section==="svn" && !link && (
          <form className="aw-checkout" onSubmit={e => {
            e.preventDefault()
            perform(() => selectProject({ source: "checkout", url: url.trim(), name: name.trim(), revision: rev ? Number(rev) : undefined }))
          }}>
            <label>SVN 工程目录地址<input required type="url" placeholder="https://…/svn/…/trunk" value={url} onChange={e => setUrl(e.target.value)} /></label>
            <label>新目录名<input required maxLength={120} value={name} onChange={e => setName(e.target.value)} /></label>
            <label>修订号<input type="number" min={1} placeholder="最新" value={rev} onChange={e => setRev(e.target.value)} /></label>
            <button disabled={opening || !name.trim() || !url.trim()}>选择父目录并检出</button>
          </form>
        )}
        {p && (!!needsTarget || (section==="open" && p.targets.length>0)) && (
          <>
            <h3>
              {p.title} · {p.active ? "切换目标" : p.targets.length ? "选择工程目标" : "浏览文件"}
            </h3>
            {p.product?.selectionBlocked && <p role="alert">{p.product.issues[0]}</p>}
            {p.targets.map((t) => (
              <button
                className="aw-pick"
                key={t.id}
                data-agent-target={t.backend}
                title={t.project}
                disabled={opening}
                onClick={() => perform(() => selectProject({ source: "target", target: t.id }))}
              >
                <span>
                  {roleLabel(p.product, t)}
                  <small>{[t.project, t.backend, t.device].filter(Boolean).join(" · ")}</small>
                </span>
                {p.active === t.id && <Glyph icon="check" />}
              </button>
            ))}
          </>
        )}
        {!!recent.length && <h3>最近使用</h3>}
        {recent.map(({entry,title,selected}) => (
          <button
            key={entry}
            className="aw-pick pm-recent"
            aria-current={selected}
            disabled={opening}
            title={entry}
            onClick={() => perform(() => selectProject({ source: "recent", entry }))}
          >
            <Glyph icon="folder" size={19}/>
            <span>
              {title}
              {recent.some(x=>x.entry!==entry&&x.title.toLowerCase()===title.toLowerCase())&&<small>{entry}</small>}
            </span>
            {selected&&<Glyph icon="check" size={18}/>}
          </button>
        ))}
        {!link && <div className="pm-footer">
          <button
            className="aw-pick aw-empty-option"
            disabled={opening}
            onClick={() => perform(() => selectProject({ source: "none" }))}
          >
            <Mark id="chat" />
            不选择项目，直接开始对话
          </button>
        </div>}
        {opening && <p>正在读取工程…</p>}
      </div>
    </div>
  )
}

type Menus = "文件" | "编辑" | "查看" | "工具" | "帮助"
type Item = { label: string; click: () => void; key?: string; tool?: string; group?: boolean }
function Bar({ showSearch, showSide,findProject }: { showSearch: () => void; showSide: () => void;findProject:()=>void }) {
  const map=usePersonal(s=>s.value.shortcuts)
  const [menu, toggle] = useState<Menus>()
  const ref = useRef<HTMLDivElement>(null)
  const { task, page } = useAgent()
  const p = useIDE((s) => s.p)
  const labels: Menus[] = ["文件", "编辑", "查看", "工具", "帮助"]
  const shortcuts = "FEVTH"
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) toggle(undefined)
    }
    const keydown = (e: KeyboardEvent) => {
      if (
        e.isComposing ||
        current().settings || current().accountOpen ||
        current().dialog ||
        get().confirm ||
        get().modal ||
        document.querySelector("dialog[open]")
      )
        return
      const hit = e.altKey && !e.ctrlKey ? shortcuts.indexOf(e.key.toUpperCase()) : -1
      const select = (idx: number) => {
        toggle(labels[(idx + labels.length) % labels.length])
        requestAnimationFrame(() => ref.current?.querySelector<HTMLButtonElement>(".aw-menu button")?.focus())
      }
      if (hit !== -1) {
        e.preventDefault()
        select(hit)
        return
      }
      if (!menu) return
      const index = labels.indexOf(menu)
      if (e.key === "Escape") {
        toggle(undefined)
        ref.current?.querySelectorAll<HTMLButtonElement>(":scope>div>button")[index]?.focus()
      } else if (e.key === "ArrowRight" || e.key === "ArrowLeft")
        select(index + (e.key === "ArrowRight" ? 1 : -1))
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>(".aw-menu button") || [])
        const i = buttons.indexOf(document.activeElement as HTMLButtonElement)
        buttons[(i + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus()
      } else return
      e.preventDefault()
    }
    document.addEventListener("pointerdown", outside)
    document.addEventListener("keydown", keydown)
    return () => {
      document.removeEventListener("pointerdown", outside)
      document.removeEventListener("keydown", keydown)
    }
  }, [menu])
  const groups: Record<Menus, Item[]> = {
    文件: [
      { label: "新建任务", click: newChat, key: map.newTask },
      { label: "打开项目…", click: () => chooseProject(), key: map.open },
      { label: "新建普通对话", click: () => perform(() => selectProject({ source: "none" })) },
      ...(!page && task && !task.entry ? [{ label: "将对话转入项目…", click: () => openTool("transfer") }] : []),
      {
        label: "关闭窗口",
        click: () => perform(() => invoke("window", { kind: "quit" })),
        key: "Alt+F4",
        group: true
      },
      {label:"退出 AmbAI",click:()=>perform(()=>invoke("window",{kind:"exit"}))}
    ],
    编辑: [
      { label: "复制", click: () => document.execCommand("copy"), key: "Ctrl+C" },
      {
        label: "全选输入内容",
        click: () => document.querySelector<HTMLTextAreaElement>(".ac-compose textarea")?.select(),
        key: "Ctrl+A"
      },
      ...(!page ? [{ label: "引用其他任务…", click: () => openTool("reference"), group: true }] : []),
      { label: "查找任务", click: showSearch, key: map.search },
      ...(p?[{label:"工程搜索",click:findProject,key:map.project}]:[])
    ],
    查看: [
      {label:"全局会话管理",click:()=>assistantIndex(true)},
      ...(p?[{label:"项目会话管理",click:()=>assistantIndex()}]:[]),
      { label: "显示或隐藏侧栏", click: showSide, key: map.side },
      ...(!page && (task||current().assistant) ? [{ label: "显示或隐藏右侧面板", click: () => { closeSettings(); togglePanel() }, key: map.panel }] : [])
    ],
    工具: [
      { label: "资源中心", tool: "resourceCenter", click: () => openTool("resourceCenter") },
      { label: "通用工具", tool: "utilities", click: () => openTool("utilities") },
      ...(p ? [{label:"当前项目管理", tool:"standard", click:()=>openTool("standard"),group:true}] : []),
      { label: "设置…", click: () => openSettings(), key: map.settings, group: true }
    ],
    帮助: [
      { label: "使用说明", click: () => perform(() => invoke("help", {})) },
      { label: "关于 AmbAI", click: () => set({ modal: "about" }) }
    ]
  }
  return (
    <nav inert={!!current().settings} className="aw-bar" ref={ref} role="menubar">
      {labels.map((name, i) => (
        <div key={name}>
          <button
            data-agent-action={name === "工具" ? "tools" : undefined}
            role="menuitem"
            aria-expanded={menu === name}
            onClick={() => toggle(menu === name ? undefined : name)}
            onPointerEnter={() => {
              if (menu) toggle(name)
            }}
          >
            {name}({shortcuts[i]})
          </button>
          {menu === name && (
            <div className="aw-menu" role="menu">
              {groups[name].map((item) => (
                <Fragment key={item.label}>
                  <button
                    role="menuitem"
                    className={item.group ? "separator" : ""}
                    data-agent-tool={item.tool}
                    onClick={() => {
                      toggle(undefined)
                      item.click()
                    }}
                  >
                    {item.label}
                    {item.key && <kbd>{item.key}</kbd>}
                  </button>
                </Fragment>
              ))}
            </div>
          )}
        </div>
      ))}
    </nav>
  )
}
import {Planning,showPlan} from "./Planning"
function Panel() {
  const { panel, maximized } = useAgent()
  const [width, size] = useState(() => Number(localStorage.getItem("next.agent.width")) || 560)
  const planning=panel==="planning"||panel==="goal"
  const item = planning ? {label:"目标与计划"} : toolItems.find((t) => t.id === panel)
  if (!item) return null
  return (
    <section
      className={"aw-tools" + (maximized ? " full" : "")}
      aria-label={item.label}
      style={{ width: maximized ? "100%" : width }}
    >
      {!maximized && (
        <div
          className="aw-grip"
          role="separator"
          aria-orientation="vertical"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight")
              size(
                Math.min(window.innerWidth - 160, Math.max(390, width + (e.key === "ArrowLeft" ? 25 : -25)))
              )
          }}
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              size(Math.max(390, Math.min(window.innerWidth - 160, e.currentTarget.parentElement!.getBoundingClientRect().right - e.clientX)))
          }}
          onPointerUp={(e) => {
            e.currentTarget.releasePointerCapture(e.pointerId)
            localStorage.setItem("next.agent.width", String(width))
          }}
        />
      )}
      <div className="aw-panel-head">
        <strong>{item.label}</strong>
        <div className="fill" />
        <button title={maximized ? "还原" : "最大化"} onClick={() => update({ maximized: !maximized })}>
          <Mark id={maximized ? "shrink" : "expand"} />
        </button>
        <button data-agent-action="close-panel" title="关闭工具" onClick={closePanel}>
          <Glyph icon="close" size={17} />
        </button>
      </div>
      <div className="aw-panel-body">
        {planning?<Planning key={useAgent.getState().key}/>:<ToolContent tool={panel} open={openTool} />}
      </div>
    </section>
  )
}
function QuickFind({close}:{close:()=>void}){
 const [term,type]=useState(""),[empty,show]=useState(false)
 function search(){
   if(!term.trim())return
   const ok=(window as unknown as Window & {find:(s:string,match:boolean,back:boolean,wrap:boolean)=>boolean}).find(term,false,false,true)
   show(!ok)
 }
 return <section className="gs-find"><div><input autoFocus type="search" maxLength={512} placeholder="在当前页面查找文字" value={term} onChange={e=>type(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"&&!e.nativeEvent.isComposing)search()}}/><button onClick={search}>下一个</button><button onClick={close}>关闭</button></div>
 {empty&&<p>没有找到匹配的文字。</p>}</section>
}
function DependencyNotice({token}: {token:string}) {
  const [issues, show] = useState<string[]>([])
  const onPlatform = useAgent(s => s.page === "platform")
  const uv4 = useIDE(s => s.host?.tools.uv4)
  const python = useIDE(s => s.host?.tools.python)
  useEffect(() => {
    // 详情页自行核对。切换工程或工具后丢弃迟到的旧报告。
    show([])
    if (onPlatform) return
    let live = true
    const accept = (rows:string[]) => {
      if (live && get().p?.token === token) show(rows)
    }
    void invoke("projectDependencies", {}, token).then(accept, e => accept(["工程依赖检查失败：" + String(e)]))
    return () => { live = false }
  }, [token, uv4, python, onPlatform])
  if (onPlatform || !issues.length) return null
  return <div className="aw-error" role="status" data-project-dependencies>
    <span>{issues[0]}{issues.length > 1 && "（共 " + issues.length + " 项待核对）"}</span>
    <button onClick={() => openTool("platform")}>平台与依赖</button>
    <button aria-label="收起依赖提示" onClick={() => show([])}><Glyph icon="close" /></button>
  </div>
}

function App() {
  const s = useAgent()
  const {value:prefs,notice,undo}=usePersonal()
  const [lookup,locate]=useState("")
  const [source,preview]=useState<{name:string;text:string}>()
  async function dropped(file:File){
    if(/\.(c|h|s|cpp|hpp|inc|asm)$/i.test(file.name)){
      if(file.size>8*1024*1024)throw Error("源码预览支持 8 MiB 以内的文件。")
      const bytes=await file.arrayBuffer()
      let text:string
      try{text=new TextDecoder("utf-8",{fatal:true}).decode(bytes)}
      catch{text=new TextDecoder("gbk",{fatal:true}).decode(bytes)}
      preview({name:file.name,text})
    }else await selectProject({source:"drop",entry:window.ambai.droppedPath(file)})
  }
  useEffect(()=>{
    if(!notice||s.settings)return
    const timer=setTimeout(()=>usePersonal.setState({notice:""}),6500)
    return ()=>clearTimeout(timer)
  },[notice,s.settings,undo])
  const {skin}=useSkin()
  const { p, busy, error, modal } = useIDE()
  useEffect(() => {
    if (p) void checkStandard(p)
    else standardScan.setState({token: "", result: undefined, error: ""})
  }, [p?.token])
  const [side, setSide] = useState(true),
    [search, setSearch] = useState(false)
  const [width, resize] = useState(window.innerWidth)
  const compact = width < 910 || (!!s.panel && width < 1280)
  const [fly, overlay] = useState(false)
  const visible = compact ? fly : side
  const toggleSide = () => {
    closeSettings()
    if (compact) overlay((x) => !x)
    else setSide((x) => !x)
  }
  const find = () => {
    closeSettings()
    if(search)document.querySelector<HTMLInputElement>('.aw-aside input[type=search]')?.focus()
    setSearch(true)
    if (compact) overlay(true)
    else setSide(true)
  }
  useEffect(() => connect(), [])
  useEffect(() => {
    document.title = "AmbAI · Agent"
    const size = () => resize(window.innerWidth)
    window.addEventListener("resize", size)
    return () => window.removeEventListener("resize", size)
  }, [])
  useEffect(() => {
    overlay(false)
  }, [s.key, s.panel, s.dialog, s.page])
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || get().modal || get().confirm || current().accountOpen ||
          document.querySelector("dialog[open]")) return
      if (e.key === "Escape") {
        if(source)preview(undefined)
        else if(lookup)locate("")
        else if (current().dialog) closeDialog()
        else if (current().settings) closeSettings()
        else if (fly) overlay(false)
        else if (current().page && !document.querySelector(":popover-open")) perform(returnToChat)
        else if (current().panel && !document.querySelector(":popover-open")) closePanel()
        return
      }
      if(current().dialog||current().settings||(!e.altKey&&!e.ctrlKey))return
      const combo=chord(e)
      const id=keyIds.find(k=>prefs.shortcuts[k]===combo) || (combo==="Ctrl+N"?"newTask":undefined)
      if(!id)return
      e.preventDefault()
      locate("")
      switch(id){
        case "settings":openSettings();break
        case "side":toggleSide();break
        case "panel":togglePanel();break
        case "newTask":newChat();break
        case "open":chooseProject();break
        case "search":find();break
        case "daily":closePanel();if(current().page)perform(returnToChat);break
        case "split":previewTask(current().task?.id);break
        case "find":case "project":locate(id);break
      }
    }
    window.addEventListener("keydown", shortcut)
    return () => window.removeEventListener("keydown", shortcut)
  })
  const issue = s.error || ((!s.panel || toolItems.some((i) => i.id === s.panel && i.task)) && !modal ? error : "")
  const task = s.task
  const prompt=usePromptMotion(!task&&!s.assistant,s.sending,prefs.motion)
  const last = task?.messages.at(-1)
  const retryText = task?.status==="failed" && last?.role==="系统" && /^(模型网关 HTTP|未能连接模型网关)/.test(last.text)
    ? task.messages.findLast(m=>m.role==="用户")?.text : undefined
  const chatting=s.assistant&&!s.page
  const scope=p?(s.index.projects.find(item=>sameProject(item,p))?.alias||p.title):undefined
  const toolbar=(
    <div className={"aw-toolbar"+(chatting?" ab-toolbar":"")}>
      {chatting&&<button onClick={()=>assistantIndex()} title="会话与助理管理" aria-label="会话与助理管理"><Glyph icon="summary" size={16}/></button>}
      {!visible && (
        <button title="展开侧栏" aria-label="展开侧栏" onClick={toggleSide}>
          <Mark id="panel" />
        </button>
      )}
      <MailReturn/>
      {s.page ? <PageBar/> : <>
      {p && !visible && !s.assistant && <strong title={p.root}>{projectTitle(s.index.projects.find(item=>sameProject(item,p)) || p,s.index.projects)}</strong>}
      {p && !s.assistant && <button data-agent-action="project-assistant" disabled={s.opening || s.sending}
        title={"回到项目专属"+s.assistantName} aria-label={"项目专属"+s.assistantName} onClick={() => perform(() => openAssistant("projectAssistant"))}>
        <Glyph icon="chip"/>
      </button>}
      {task && !s.assistant && <strong title={task.title}>{task.title}</strong>}
      {(task?.goal||task?.plan||s.draft.goal)&&<button title="目标与计划" onClick={()=>showPlan()}><Glyph icon="review"/>{task?.goal?task.goal.checks.filter(x=>x.done).length+"/"+task.goal.checks.length+" 项":"计划书"}</button>}
      {busy && <span className="ab-busy" title={busy}>{busy}</span>}
      {chatting && <AssistantIdentity project={scope}/>}
      <div className="fill" />
      {task && !s.assistant && <button title={s.assistantName+"的工作台"} aria-label="任务工作台" aria-expanded={s.panel==="desk"}
        onClick={()=>s.panel==="desk"?closePanel():previewTask(s.deskActive)}><Glyph icon="layers"/>{s.assistantName}的工作台</button>}
      {task && !task.entry && (
        <button
          title="仅带入你选定的摘要和附件"
          data-agent-action="transfer"
          onClick={() => openTool("transfer")}
        >
          转入项目
        </button>
      )}
      {p&&<button className="ws-manage" onClick={()=>openTool("standard")} title="项目管理" aria-label="项目管理"><Glyph icon="overview"/><span>项目管理</span></button>}
      <TaskCenter key={p?.token||"personal"} current={task?.id}/>
      <WorkbenchTools />
      </>}
    </div>
  )
  return (
    <div className={"agent-workbench"+(chatting?" assistant-view":"")+(prefs.motion?"":" gs-static")+(prefs.compact?" gs-dense":"")} data-skin={skin} style={{"--ui":prefs.font+", sans-serif","--gs-size":prefs.size+"px"} as React.CSSProperties}>
      {source&&!s.settings&&<section className="gs-find gs-source"><div><b>{source.name} · 只读预览</b><button onClick={()=>preview(undefined)}>关闭</button></div><pre>{source.text}</pre></section>}
      {lookup==="project"&&!s.settings&&<ProjectFind key={s.key+p?.token} close={()=>locate("")}/>}
      {lookup==="find"&&!s.settings&&<QuickFind key={s.key} close={()=>locate("")}/>} 
      {notice&&!s.settings&&<div className="gs-toast" role="status">{notice}{undo&&<button onClick={undo}>撤销</button>}<button aria-label="关闭通知" onClick={()=>usePersonal.setState({notice:""})}>×</button></div>}
      <MailWatcher/>
      <Bar showSearch={find} showSide={toggleSide} findProject={()=>locate("project")}/>
      {s.settings && <Preferences />}
      <div className={"aw-frame" + (compact ? " compact" : "")} inert={!!s.settings} style={{zoom:prefs.zoom/100}} onDragOver={e=>{if(e.dataTransfer.types.includes("Files"))e.preventDefault()}} onDrop={e=>{
        if(e.defaultPrevented||s.dialog||s.accountOpen||!e.dataTransfer.files.length)return
        e.preventDefault()
        const f=e.dataTransfer.files[0],multi=e.dataTransfer.files.length>1
        perform(async()=>{if(multi)throw Error("请一次拖入一个工程或源码文件。");await dropped(f)})
      }}>
        {visible && (
          <>
            {compact && <div className="aw-shade" onClick={() => overlay(false)} />}
            <Sidebar collapse={toggleSide} search={search} toggleSearch={() => setSearch((x) => !x)} />
          </>
        )}
        <div className={"aw-canvas" + (s.panel ? " has-tool" : "")}>
          {!chatting&&toolbar}
          {issue && s.dialog !== "projects" && (
            <div className="aw-error" role="alert">
              <Mark id="alert" />
              <span>{issue}</span>
              {/授权/.test(issue) && <button onClick={() => openTool("permissions")}>资料授权</button>}
              <button
                aria-label="关闭提示"
                onClick={() => {
                  update({ error: "" })
                  set({ error: "" })
                }}
              >
                <Glyph icon="close" />
              </button>
            </div>
          )}
          {p && !s.page && <KeilBar />}
          {p && <DependencyNotice key={p.token} token={p.token} />}
          <FirstUseTips />
          <div className="aw-work">
            {s.page ? <CenterPage key={s.page + (p?.token || "")}/> : <>
            <div className={"aw-talk" + (s.assistant ? " ab-chat" : !task?" fresh":"")} hidden={s.maximized}>
              {chatting&&toolbar}
              {!task&&chatting&&<AssistantWelcome project={scope}/>}
              {task && (
                <Conversation
                  task={task}
                  links={<TaskLinks task={task}/>}
                  act={act}
                  open={openTool}
                  reveal={() => perform(() => invoke("agentReveal", { id: task.id }))}
                />
              )}
              <div className="aw-prompt" ref={prompt}>
                {!task && !s.assistant && <WorkspaceStart/>}
                {task && !taskInProject(task, p) ? (
                  <p>当前仅可查看历史记录。请打开原工程后再继续此任务。</p>
                ) : (
                  <Composer
                    key={s.key + "|" + (p?.token || "")}
                    draft={s.draft}
                    retryText={retryText}
                    change={change}
                    send={send}
                    open={openTool}
                    selectProject={() => chooseProject()}
                    empty={!task}
                    running={task?.status === "running"}
                    catalog={s.catalog}
                    loading={s.sending || s.opening}
                    error={inform}
                    stop={() => act("stop")}
                  />
                )}
              </div>
            </div>
            {s.panel!=="desk" && <><Panel /><TaskRail /></>}
            </>}
            {s.panel==="desk" && <TaskDesk key={(p?.token||"global")+String(s.assistant)}/>}
          </div>
        </div>
      </div>
      {s.dialog === "projects" && <Projects />}
      {["extensions", "transfer", "reference"].includes(s.dialog) && (
        <Auxiliary
          tool={s.dialog}
          tasks={s.index.tasks}
          active={task}
          close={closeDialog}
          transfer={transfer}
          reference={(text) => {
            change({ text: [s.draft.text, text].filter(Boolean).join("\n\n") })
            closeDialog()
          }}
          catalog={s.catalog}
          save={saveExtensions}
          error={inform}
        />
      )}
      <Dialogs />
      {s.accountOpen && (s.welcome ? <WelcomeFlow /> : <AccountDialog />)}
    </div>
  )
}
function WelcomeFlow() {
  const [account, showAccount] = useState(false)
  return <>
    <Onboarding login={() => showAccount(true)} finish={action => {
      put("intro.v1", true)
      put("localFirst", 1)
      if (action === "skip") setPersonal({guide:"精简引导"}, "已跳过引导")
      openAccount(false)
      if (action === "project") chooseProject()
      if (action === "create") openTool("wizard")
      if (action === "chat") perform(() => openAssistant("globalAssistant"))
    }} />
    {account && <AccountDialog returnToGuide={() => showAccount(false)} />}
  </>
}
createRoot(document.getElementById("root")!).render(<App />)
