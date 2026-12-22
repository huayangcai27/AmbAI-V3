import { Fragment, useEffect, useRef, useState } from "react"
import { createRoot } from "react-dom/client"
import type { AgentTask, AgentRequest } from "../../shared/agent"
import { put, readLocal } from "../store"
import { AnswerDetail, CacheNote, MessageText, ModelStep, copyToClipboard } from "./Conversation"
import { StudioAvatar, useSkin } from "./Studio"
import "../main.css"
import "./conversation-window.css"

function WindowChat({id}:{id:string}){
  const key="conversation.draft."+id
  const [draft,edit]=useState(()=>readLocal(key,""))
  const [task,render]=useState<AgentTask>()
  const [busy,wait]=useState(false)
  const [error,notify]=useState("")
  const seq=useRef(0)
  const panel=useRef<HTMLDivElement>(null)
  const bottom=useRef(true)
  const {skin}=useSkin()
  function change(text:string){
    edit(text)
    try {put(key,text)} catch {notify("本地草稿未保存，请保留输入内容。")}
  }
  async function run(op:AgentRequest["conversation"][0]){
    const request=++seq.current
    if(op.action!=="read"){wait(true);notify("")}
    try{
      const next=await window.ambai.call("conversation",op,"")
      if(next.id!==id)throw Error("任务已变化")
      if(request===seq.current)render(next)
      if(op.action==="send")change("")
    }catch(e){notify(e instanceof Error?e.message.replace(/^Error invoking remote method .*?Error: /,""):String(e))}
    finally{if(op.action!=="read")wait(false)}
  }
  useEffect(()=>{
    const unsubscribe=window.ambai.subscribe(event=>{if(event.type==="agent")void run({action:"read"})})
    void run({action:"read"})
    return ()=>{unsubscribe()}
  },[])
  useEffect(()=>{
    document.title=task?task.title+" · AmbAI":"AmbAI"
    if(bottom.current&&panel.current)panel.current.scrollTop=panel.current.scrollHeight
  },[task])
  const blocked=!task||busy||task.archived||["copy","interrupted"].includes(task.status)
  function send(correct:boolean){
    if(!blocked&&draft.trim())void run({action:"send",text:draft,correct})
  }
  const [copied,setCopied]=useState(-1)
  async function branch(index:number,time:string){
    try { await window.ambai.call("agentOrganize",{id,action:"branch",round:{index,time}},"") }
    catch(e){notify(e instanceof Error?e.message:"分支创建失败")}
  }
  return <main className="agent-workbench conversation-window" data-skin={skin}>
    <header><StudioAvatar skin={skin}/><div><strong>{task?.title}</strong>
      <small>{task?.root || "普通对话"}　{task?.options.model||"默认模型"}　{task?.options.review?"计划模式":"执行模式"}</small></div>
      {task?.status==="running"&&<button disabled={busy} onClick={()=>void run({action:"stop"})}>停止任务</button>}</header>
    <div className="ac-thread"><div className="ac-scroll" ref={panel}
      onScroll={({currentTarget:el})=>{bottom.current=el.scrollHeight-el.scrollTop-el.clientHeight<60}}>
      <div className="ac-content">{task?.messages.map((m,i)=>m.evidence?
        <Fragment key={i}>
          <details><summary>{m.role} · 操作记录</summary><MessageText text={m.text}/></details>
          {m.thinking && <ModelStep key={m.time} item={m} running={task.status==="running" && i>task.messages.findLastIndex(x=>x.role==="用户")}/>}
        </Fragment>:
        <article key={i} className={"ac-message"+(m.role==="用户"?" ac-user":"")}>
          <div className="ac-author">{m.role}</div>
          <div className="ac-body">
            <MessageText text={m.text}/>
            <AnswerDetail detail={m.detail}/>
            {m.cacheHit&&<CacheNote item={m}/>}
          </div>
          {(m.role==="用户"||m.role==="主助手")&&<div className="ac-message-actions">
            <button type="button" title="复制" onClick={async()=>{if(await copyToClipboard(m.text)){setCopied(i);setTimeout(()=>setCopied(-1),1400)}}}>{copied===i?"已复制":"复制"}</button>
            {m.role==="用户"&&<button type="button" title="从此处分支" onClick={()=>branch(i,m.time)}>分支</button>}
          </div>}
        </article>)}</div>
    </div></div>
    <footer>
      {error&&<p role="alert">{error}</p>}
      {blocked&&task&&!busy&&<p>请在主窗口处理归档、审批或恢复任务。</p>}
      <textarea rows={3} readOnly={busy} value={draft} aria-label="独立会话草稿" placeholder="在这段会话中继续提问"
        maxLength={64000} onChange={e=>change(e.target.value)} onKeyDown={e=>{
          if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();send(e.ctrlKey)}
        }}/>
      <div><small>{task?.status==="running"?"执行中 · 排队 "+task.queued+" 条 · Ctrl + Enter 立即纠正":"此窗口单独保存草稿，关闭不停止任务"}</small>
        <button disabled={blocked||!draft.trim()} onClick={()=>send(false)}>{task?.status==="running"?"排队发送":"发送"}</button></div>
    </footer>
  </main>
}

export function showConversation(id:string){
  createRoot(document.getElementById("root")!).render(<WindowChat id={id}/>)
}
