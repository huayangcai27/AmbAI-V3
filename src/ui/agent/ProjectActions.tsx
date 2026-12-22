import { useLayoutEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import type { AgentProject, TaskSummary } from "../../shared/agent"
import { invoke } from "../store"
import { Glyph } from "./ComposerIcon"
import { manageProject, openTool, perform, selectProject, update, useAgent } from "./session"
import "./project-actions.css"

export function ProjectActions({item,label,archived}:{item:AgentProject;label:string;archived:TaskSummary[]}) {
  const [view,show]=useState<""|"menu"|"rename"|"remove"|"archived">("")
  const anchor=useRef<HTMLButtonElement>(null)
  const dialog=useRef<HTMLDialogElement>(null)
  const disabled=useAgent(s=>s.sending||s.opening)
  const create=()=>selectProject({source:"recent",entry:item.entry})
  useLayoutEffect(()=>{
    const el=dialog.current
    if (!el || !view) return
    el.showModal()
    if (view==="menu") {
      const box=anchor.current!.getBoundingClientRect()
      el.style.left=Math.max(8,box.right-el.offsetWidth+24)+"px"
      el.style.top=Math.max(8,Math.min(innerHeight-el.offsetHeight-8,box.bottom+4))+"px"
    } else el.querySelector("input")?.select()
    return ()=>el.close()
  },[view])
  function run(fn:()=>unknown) {
    show("")
    if(!disabled) perform(fn)
  }
  return <>
    <button type="button" className="pm-add" disabled={disabled} title="新建对话" aria-label={"新建对话 "+label} onClick={()=>perform(create)}>
      <Glyph icon="add"/>
    </button>
    <button type="button" className="pm-more" ref={anchor} disabled={disabled} title="更多操作"
      aria-label={"项目操作 "+label} aria-haspopup="dialog" aria-expanded={!!view} onClick={()=>show("menu")}>
      <Glyph icon="more"/>
    </button>
    {view && createPortal(<dialog ref={dialog} key={view} className={"pm-dialog pm-"+view} aria-label={view==="archived"?"已归档会话":"项目操作"}
      onCancel={()=>show("")} onKeyDown={e=>e.stopPropagation()} onContextMenu={e=>e.stopPropagation()}
      onClick={e=>{if(e.target===e.currentTarget)show("")}}>
      {view==="menu" ? <div>
        <button onClick={()=>run(()=>invoke("agentProject",{item,action:item.pinned?"unpin":"pin"}))}>
          <Glyph icon="pin"/>{item.pinned?"取消置顶":"置顶项目"}</button>
        <button onClick={()=>run(create)}><Glyph icon="add"/>新建对话</button>
        <button onClick={()=>run(()=>manageProject(item))}><Glyph icon="overview"/>项目管理</button>
        <button onClick={()=>run(async()=>{await manageProject(item);openTool("keilTree")})}><Glyph icon="arrow"/>查看 Keil 工程树</button>
        <hr/>
        <button onClick={()=>run(()=>manageProject(item,"resources"))}><Glyph icon="folder"/>文件管理</button>
        <button onClick={()=>run(()=>invoke("agentProject",{item,action:"reveal"}))}><Glyph icon="arrow"/>在资源管理器中打开</button>
        <button onClick={()=>show("rename")}><Glyph icon="pencil"/>重命名</button>
        <hr/>
        <button onClick={()=>show("archived")}><Glyph icon="archive"/>已归档会话</button>
        <button onClick={()=>run(()=>invoke("agentProject",{item,action:"archive"}))}><Glyph icon="archive"/>归档项目</button>
        <button className="pm-danger" onClick={()=>show("remove")}><Glyph icon="trash"/>移除项目</button>
      </div> : view==="archived" ? <section>
        <header><strong>已归档会话</strong><button title="关闭" onClick={()=>show("")}><Glyph icon="close"/></button></header>
        {!archived.length&&<p>没有已归档的会话。</p>}
        {archived.map(t=><div key={t.id} className="pm-restore">
          <span title={t.title}>{t.title}</span>
          <button disabled={disabled} onClick={()=>run(async()=>{
            await invoke("agentOrganize",{id:t.id,action:"restore"})
            update({index:await invoke("agentIndex",{})})
          })}>恢复</button>
        </div>)}
      </section> : <form onSubmit={e=>{
        e.preventDefault()
        const alias=String(new FormData(e.currentTarget).get("alias") || "").trim()
        run(()=>invoke("agentProject",{item,action:view,alias}))
      }}>
        <strong>{view==="rename"?"重命名":"从列表移除「"+label+"」？"}</strong>
        {view==="rename" ? <label>项目显示名称
          <input autoFocus name="alias" maxLength={64} defaultValue={item.alias ?? item.title} placeholder={item.title}/>
          <small>留空恢复原名。工程文件夹名称保持不变。</small>
        </label> : <p>保留磁盘上的文件、SVN 记录和历史对话。重新打开项目可恢复入口。</p>}
        <footer><button type="button" onClick={()=>show("")}>取消</button>
          <button type="submit" disabled={disabled}>{view==="rename"?"保存":"确认移除"}</button></footer>
      </form>}
    </dialog>,document.body)}
  </>
}
