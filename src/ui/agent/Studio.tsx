import { useEffect, useRef, useState, type ReactNode } from "react"
import type { AgentTask } from "../../shared/agent"
import { readLocal,put,invoke } from "../store"
import { current, openTool, useAgent, openTask, perform, update } from "./session"
import { quoteFromChat } from "./SideChat"
import "./studio.css"

import {useSkin,skins,choose,type Skin} from "../skin"
import {usePersonal} from "./personal"
export {useSkin}

export function AssistantPortrait({skin,size,children}:{skin:Skin;size:number;children?:ReactNode}) {
  const ref=useRef<HTMLSpanElement>(null)
  const motion=usePersonal(s=>s.value.motion)
  useEffect(()=>{
    const portrait=ref.current!
    const panel=portrait.closest<HTMLElement>(".ab-page,.aw-talk")
    if(!motion||!panel) return
    const reduce=window.matchMedia("(prefers-reduced-motion: reduce)")
    let frame=0
    let pointer:PointerEvent|undefined
    function update(){
      frame=0
      const field=document.activeElement
      // 仅响应本页输入区，分屏或其他会话的焦点不影响头像。
      const input=field&&panel!.contains(field)&&field.matches(".ab-profile input,.ac-compose textarea")
      if(reduce.matches||(!input&&!pointer)){
        portrait.style.removeProperty("--ab-look")
        return
      }
      const box=portrait.getBoundingClientRect()
      const target=input?field.getBoundingClientRect():undefined
      const dx=(target?target.left+target.width/2:pointer!.clientX)-box.left-box.width/2
      const dy=(target?target.top+target.height/2:pointer!.clientY)-box.top-box.height/2
      const offset=(d:number)=>Math.abs(d)<8?0:Math.max(-4,Math.min(4,Math.round(d/12)/2))
      portrait.style.setProperty("--ab-look",`translate(${offset(dx)}%,${offset(dy)}%)`)
    }
    function schedule(event:Event){
      pointer=event.type==="pointermove"?event as PointerEvent:undefined
      if(!frame) frame=requestAnimationFrame(update)
    }
    for(const name of ["pointermove","pointerleave","focusin","focusout"]) panel.addEventListener(name,schedule)
    reduce.addEventListener("change",schedule)
    update()
    return ()=>{
      for(const name of ["pointermove","pointerleave","focusin","focusout"]) panel.removeEventListener(name,schedule)
      reduce.removeEventListener("change",schedule)
      cancelAnimationFrame(frame)
      portrait.style.removeProperty("--ab-look")
    }
  },[motion])
  return <span className="ab-portrait" ref={ref} data-motion={motion}>
    <StudioAvatar skin={skin} size={size}/>{children}
  </span>
}

export function StudioAvatar({skin,size=38,preview=false}:{skin:Skin;size?:number;preview?:boolean}){
  const image=usePersonal(s=>s.value.botAvatar)
  const pet=usePersonal(s=>s.value.pet)
  if(!preview&&pet!=="主题")skin=pet==="狗狗"?"dog":"cat"
  if(image&&!preview)return <img src={image} width={size} height={size} style={{borderRadius:"50%"}} alt=""/>
  if(skin==="white"||skin==="black")return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 40 40">
    <rect width="40" height="40" rx="12" fill="#183f36"/>
    <g className="ab-mark"><path fill="white" d="M6 30 18 9h7L13 30Z"/><path fill="#8ee4bd" d="m19 26 7-11 8 15h-7l-2-4Z"/></g>
  </svg>
  const dog=skin==="dog"
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 48 48">
    <circle cx="24" cy="24" r="23" fill={dog?"#f4d298":"#d6e3cf"}/>
    <g stroke="#513e32" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round">
      <path d="M10 41Q13 29 24 30T38 41Q24 51 10 41" fill={dog?"#ae603d":"#356853"}/>
      <path d={dog?"M8 23C8 1 40 1 40 23Q42 36 24 36T8 23Z":"M8 24 9 6Q14 6 20 13Q23 12 28 13Q34 7 39 6L40 24Q41 36 24 36T8 24Z"} fill="#fff6de"/>
      {dog?<path d="M15 10Q10 6 5 17T11 27Q15 25 15 10ZM33 10Q40 6 44 18T37 27Q34 23 33 10Z" fill="#a86c41"/>:
        <path d="M9 6Q15 7 19 13Q12 25 8 19ZM39 6Q33 8 29 13Q35 24 40 19Z" fill="#c6955c"/>}
      <g className="ab-mark">
        <path d="M16 22v2m16-2v2M21 27q3 3 6 0" fill="none"/>
        <path d="m22 24 2 2 2-2Z" fill="#513e32"/>
      </g>
      <circle cx="24" cy="39" r="2.6" fill="#efc36a"/>
    </g>
  </svg>
}
export function SkinPicker(){
  const {choice}=useSkin()
  return <div className="studio-skins">{(Object.keys(skins) as Skin[]).map(id=>
    <button key={id} data-skin-choice={id} aria-pressed={choice===id} onClick={()=>choose(id)}>
      <StudioAvatar skin={id}/>{skins[id]}
    </button>)}<button data-skin-choice="system" aria-pressed={choice==="system"} onClick={()=>choose("system")}>跟随系统</button></div>
}

import { roundReply } from "../../shared/rounds"
export function ReadingTools({task}:{task:AgentTask}) {
  const prefs=usePersonal(s=>s.value)
  const name=useAgent(s=>s.assistantName)
  const [quote,show]=useState("")
  const [error,warn]=useState("")
  const [position,setPosition]=useState(0)
  const rows=task.messages.flatMap((m,index)=>m.role==="用户" && !m.evidence?[{...m,index}]:[])
  const marksKey="studio.marks."+task.id
  const [marks,setMarks]=useState<string[]>(()=>readLocal(marksKey,[]))
  const [preview,peek]=useState(-1)
  const [menu,expand]=useState(false)
  const selected=rows[preview]
  const key=selected && selected.time+"-"+selected.index
  const answer=selected?roundReply(task.messages,selected.index):""
  const title=answer.match(/^#{1,5}\s+(.+)$/m)?.[1]
  function jump(i:number) {
    document.querySelectorAll(".ac-thread [data-question]")[i]?.scrollIntoView({block:"start"})
  }
  function mark(){
    const next=marks.includes(key)?marks.filter(k=>k!==key):[...marks,key]
    put(marksKey,next)
    setMarks(next)
  }
  function close(){peek(-1);expand(false);warn("")}
  function fork(){
    const round={index:selected.index,time:selected.time}
    close()
    perform(async()=>{
      const branch=await invoke("agentOrganize",{id:task.id,action:"branch",round})
      update({index:await invoke("agentIndex",{})})
      if(current().task?.id===task.id)await openTask(branch)
    })
  }
  useEffect(()=>{
    const el=document.querySelector<HTMLElement>(".ac-thread .ac-scroll")
    if(!el)return
    function selection(){
      const s=window.getSelection()
      if(!s || s.isCollapsed || !el?.contains(s.anchorNode) || !el.contains(s.focusNode)){ show("");return }
      show(s.toString().trim());warn("")
    }
    const scroll=()=>{
      const top=el.getBoundingClientRect().top+64
      const list=Array.from(el.querySelectorAll('[data-question]'))
      const i=list.findLastIndex(x=>x.getBoundingClientRect().top<=top)
      setPosition(el.scrollHeight-el.scrollTop-el.clientHeight<8?list.length-1:Math.max(i,0))
    }
    scroll()
    document.addEventListener("selectionchange",selection)
    el.addEventListener("scroll",scroll)
    return ()=>{document.removeEventListener("selectionchange",selection);el.removeEventListener("scroll",scroll)}
  },[task.id,task.messages.length])
  function insert(side:boolean) {
    if(!quote || current().task?.id!==task.id)return
    const problem=quoteFromChat(task,quote,side)
    if(problem) return warn(problem)
    if(side)openTool("sideChat")
    window.getSelection()?.removeAllRanges()
    show("")
  }
  return <>
    {prefs.selection&&!!quote && <div className="studio-selection" onMouseDown={e=>e.preventDefault()}>
      <button onClick={()=>insert(false)}>添加到对话</button>
      <button onClick={()=>insert(true)}>在侧边聊天中提问</button>
      {error&&<small role="alert">{error}</small>}
    </div>}
    {prefs.timeline&&rows.length>1&&<nav className="studio-map" aria-label="对话时间轴"
      onMouseLeave={close} onKeyDown={e=>{if(e.key==="Escape")close()}}
      onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget) && !e.currentTarget.matches(":hover"))close()}}>
      {rows.map((m,i)=>{
        const starred=marks.includes(m.time+"-"+m.index)
        const parts=task.messages.slice(m.index,rows[i+1]?.index)
        const state=i===rows.length-1?task.status:""
        const kind=state==="failed"?"failed":state==="waiting"||state==="copy"?"waiting":
          parts.some(p=>p.changes?.some(c=>c.written))?"changed":state==="done"?"done":""
        return <button key={m.index} className="studio-tick" data-event={kind} data-star={starred}
          aria-label={m.text.slice(0,80)} aria-current={i===position} aria-expanded={preview===i}
          onMouseEnter={e=>{if(prefs.hover)peek(i);expand(false);if(e.buttons===1)jump(i)}} onFocus={()=>peek(i)}
          onContextMenu={e=>{e.preventDefault();peek(i);expand(true)}}
          onKeyDown={e=>{if(e.key==="ArrowLeft"){expand(true);e.currentTarget.parentElement?.querySelector<HTMLButtonElement>(".studio-card button")?.focus()}}}
          onClick={()=>jump(i)} onDoubleClick={e=>{
            const el=e.currentTarget.closest(".ac-thread")?.querySelector(".ac-scroll")
            if(el && (i===0 || i===rows.length-1))el.scrollTop=i===0?0:el.scrollHeight
          }}/>
      })}
      {selected&&<div className="studio-card" style={{top:(preview+.5)*100/rows.length+"%"}}>
        <small>{name}　·　第 {preview+1} 轮</small>
        <button className="studio-star" aria-label={marks.includes(key)?"取消收藏":"收藏本轮"} aria-pressed={marks.includes(key)} onClick={mark}>{marks.includes(key)?"★":"☆"}</button>
        <strong>{selected.text.slice(0,96)}</strong>
        <p>{answer.replace(/^#{1,5}\s+.+$/gm,"").trim().slice(0,128)}</p>
        {title&&<b>{title.slice(0,72)}</b>}
        {menu&&<footer>
          <button onClick={()=>{
            const problem=quoteFromChat(task,[selected.text,answer].filter(Boolean).join("\n"),false)
            if(problem)warn(problem);else close()
          }}>引用本轮</button>
          <button onClick={()=>{perform(()=>navigator.clipboard.writeText([selected.text,answer].filter(Boolean).join("\n\n")));close()}}>复制</button>
          <button onClick={fork}>从此处分支</button>
        </footer>}
        {error&&<small role="alert">{error}</small>}
      </div>}
    </nav>}
  </>
}
