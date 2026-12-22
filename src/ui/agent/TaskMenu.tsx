import {usePersonal} from "./personal"
import {useLayoutEffect,useRef,useState} from "react"
import {createPortal} from "react-dom"
import type {BranchView, TaskSummary} from "../../shared/agent"
import {invoke} from "../store"
import {openTask,perform,update} from "./session"

export function TaskMenu({at,dismiss}:{at:{item:TaskSummary;x:number;y:number};dismiss:()=>void}){
  const {item,x,y}=at
  const [rename,edit]=useState(false)
  const [comparison,show]=useState<BranchView>()
  const u=usePersonal(s=>s.value.usage)&&item.usage
  const ref=useRef<HTMLDialogElement>(null)
  useLayoutEffect(()=>{
    const el=ref.current!
    el.showModal()
    el.style.left=Math.max(8,Math.min(innerWidth-el.offsetWidth-8,x))+"px"
    el.style.top=Math.max(8,Math.min(innerHeight-el.offsetHeight-8,y))+"px"
    if(rename)el.querySelector("input")?.select()
    return ()=>el.close()
  },[rename,comparison])
  function act(action:"rename"|"pin"|"unpin"|"read"|"unread"|"branch"|"archive"|"restore"|"markdown"|"folder",title?:string){
    dismiss()
    perform(async()=>{
      if(action==="folder")return navigator.clipboard.writeText(item.root!)
      if(action==="markdown"){
        const task=await invoke("agentTask",{id:item.id})
        return navigator.clipboard.writeText(["# "+task.title,...task.messages.filter(m=>!m.evidence&&!m.transient)
          .map(m=>"## "+m.role+"\n\n"+m.text)].join("\n\n"))
      }
      const result=await invoke("agentOrganize",{id:item.id,action,title})
      update({index:await invoke("agentIndex",{})})
      if(action==="branch")await openTask(result)
    })
  }
  return createPortal(<dialog ref={ref} className="v1-task-menu" aria-label="会话操作" onCancel={dismiss}
    onClick={e=>{if(e.target===e.currentTarget)dismiss()}}>
    {comparison?<section className="branch-compare">
      <header><strong>分支对比</strong> · 已折叠 {comparison.common} 条相同消息<button onClick={dismiss}>关闭</button></header>
      <div>{comparison.sides.map((side,i)=><article key={i}>
        <h3>{i?"聊天分支":"原会话"} · {side.title}</h3>
        {!side.messages.length && <p>暂无不同消息</p>}
        {side.messages.map((m,k)=><section key={k}><strong>{m.role}</strong><p>{m.text}</p></section>)}
      </article>)}</div>
    </section>:rename?<form onSubmit={e=>{e.preventDefault();act("rename",String(new FormData(e.currentTarget).get("title")))}}>
      <label>会话名称<input name="title" required maxLength={60} defaultValue={item.title}/></label>
      <button>保存名称</button><button type="button" onClick={dismiss}>取消</button>
    </form>:<div>
      {u && <div className="task-usage">
        <strong>模型用量 · 已统计 {u.calls} 轮</strong>
        {u.calls>0 && <div>输入 {u.input.toLocaleString()} · 输出 {u.output.toLocaleString()}</div>}
        {u.calls>0 && u.cached!=null && <div>其中缓存输入 {u.cached.toLocaleString()}</div>}
        {!!u.missing && <div>{u.missing} 轮未返回用量</div>}
      </div>}
      <button onClick={()=>edit(true)}>重命名</button>
      <button onClick={()=>act(item.pinned?"unpin":"pin")}>{item.pinned?"取消置顶":"置顶"}</button>
      <button onClick={()=>act(item.unread?"read":"unread")}>{item.unread?"标为已读":"标为未读"}</button>
      <button onClick={()=>{dismiss();perform(()=>invoke("agentPopout",{id:item.id}))}}>在新窗口中打开</button>
      <button onClick={()=>act("branch")}>创建聊天分支</button>
      {item.parent && <button onClick={()=>perform(async()=>{
        try {show(await invoke("agentCompare",{id:item.id}))}
        catch(e) {dismiss();throw e}
      })}>与原会话对比</button>}
      <hr/><button onClick={()=>act("markdown")}>复制为 Markdown</button>
      {item.root&&<button onClick={()=>act("folder")}>复制工作目录</button>}
      <hr/><button onClick={()=>act(item.archived?"restore":"archive")}>{item.archived?"恢复会话":"归档会话"}</button>
    </div>}
  </dialog>,document.body)
}
