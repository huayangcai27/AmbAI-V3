import { useLayoutEffect, useRef } from "react"
import { useSkin } from "../skin"
import { usePersonal } from "./personal"
import { StudioAvatar } from "./Studio"

function ReadingPet({dog}:{dog:boolean}){
  return <svg className="hero-art" viewBox="0 0 218 133" fill="none" stroke="#493e32" strokeWidth="2.3" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
 <ellipse cx="110" cy="119" rx="99" ry="7" fill={dog?'#ecd9bb':'#e5e5d5'} stroke="none"/>
 <path d="M145 102q33 2 33-23c0-13 17-15 17 2q-3 36-51 32" strokeWidth="2.6" fill="#dfa36a"/>
 <path d="m173 95 13 6m-8-15 15 3" stroke="#b57a45" strokeWidth="5"/>
 <path d="M62 108Q63 54 128 53q46 3 43 58Q145 126 62 108Z" fill={dog?'#e5b375':'#ffefd6'}/>
 <path d="M134 56Q162 58 168 90q-19 3-27-10-7-8-7-24Z" fill="#a3866d" stroke="none"/>
 <path d="M66 75q30 19 70-1l-3 17q-23 14-57 0Z" fill={dog?'#b55e37':'#518470'}/>
 <circle cx="104" cy="93" r="5" fill="#ffd479"/>
 {dog?<><path d="M57 50Q59 11 99 13q41 0 44 39c12 43-94 49-86-2Z" fill="#f4c887"/>
 <path d="M75 19Q52 8 42 50c-5 24 18 25 24 5Zm47 0q24-11 33 31c5 24-17 25-24 5Z" fill="#bf7842"/>
 <path d="M76 69q0-19 20-17 26-4 26 17Q107 89 76 69Z" fill="#fff0d7" stroke="none"/>
 <path d="M92 68q5 22 13 0" fill="#ee9a80"/><path d="M93 58q6-3 12 0l-6 5Z" fill="#48382a"/>
 <path d="M92 67q4 3 7-3 3 6 7 3"/></>:<><path d="M58 46Q54 28 60 11q4-6 23 12 17-4 32 0 20-19 24-11 5 14 1 35 8 22-12 30-28 13-58-1-20-10-12-30Z" fill="#fff3dc"/>
 <path d="M59 44q-3-15 2-31 3-5 21 12-3 13-23 19Z" stroke="none" fill="#da9856"/>
 <path d="M117 25q17-18 20-12 5 16 1 32-19-4-21-20Z" stroke="none" fill="#8e7864"/>
 <path d="m63 30 1-12 10 9m51-1 10-8-1 13" stroke="#de907a" fill="#f6b49b"/>
 <path d="M94 59q4 5 6-1 2 6 6 1m-8-4h4l-2 2Z" strokeWidth="2.4"/>
 <path d="m61 54-13-3m14 9-12 2m87-8 12-3m-13 9 12 2" strokeWidth="1.6"/></>}
 <path d="M81 47v5m36-5v5" strokeWidth="4.8"/><path d="M72 58h6m44 0h6" strokeWidth="5" stroke="#f1b29a"/>
 <path d="M43 111h119v7H43Z" fill="#366956"/><path d="m45 106 53 5 61-7v10H45Z" fill="#f5e1b7"/>
 <path d="M100 114q-16-10-57-8l9-12q26-1 48 9 18-10 51-9l10 12q-39-2-61 8Z" fill="#fffaf0"/>
 <path d="M100 104v9m-40-14 21 3m56-3-13 2" stroke="#ab9070" strokeWidth="1.4"/>
 <path d="M62 95c-2-12 20-16 21-2 1 12-20 11-21 2Zm60-2c1-12 21-12 22 1 1 11-23 11-22-1Z" fill="#fff3dc"/>
 <path d="M70 96v4m6-4v4m53-4v4m6-4v4" strokeWidth="1.4"/>
 <path d="M30 72Q21 66 23 62T21 52m17 16q-6-5-2-11" stroke="#a08a73" strokeWidth="1.8"/>
 <path d="M16 90q-19-2-10 13 3 5 12 3" strokeWidth="4"/><path d="M13 84h34l-3 26q-1 10-26 5Z" fill={dog?'#e99b64':'#8eaf93'}/>
 <path d="m25 103 5-10 5 10m-8-3h6" stroke="#fffbe7"/>
 <path d="M169 21q-1 9-8 10 7 1 8 10 1-9 9-10-8-2-9-10Z" fill="#ebbd55" stroke="#be8a3c" strokeWidth="1.3"/>
 <path d="M189 43v9m-4-5h8M33 23v8m-4-4h8" stroke="#a58d57"/></svg>
}

export function WorkspaceStart(){
  const skin=useSkin(s=>s.skin)
  const {pet,botAvatar}=usePersonal(s=>s.value)
  const art=pet==="主题"?skin:pet==="狗狗"?"dog":"cat"
  return <div className="ws-start">
    {botAvatar||art==="white"||art==="black"?<StudioAvatar skin={skin} size={58}/>:<ReadingPet dog={art==="dog"}/>}
    <h1>{skin==="dog"?"今天一起做点什么？":"今天想做点什么？"}</h1>
  </div>
}

// 仅在空白会话首次发送时移动输入框，浏览历史会话时不播放动画。
export function usePromptMotion(empty:boolean,sending:boolean,motion:boolean){
  const ref=useRef<HTMLDivElement>(null)
  const top=useRef<number | undefined>(undefined)
  useLayoutEffect(()=>{
    const el=ref.current
    const start=top.current
    top.current=empty&&sending?el?.querySelector(".ac-card")?.getBoundingClientRect().top:undefined
    if(!empty&&el&&start!==undefined&&motion&&!matchMedia("(prefers-reduced-motion: reduce)").matches){
      const end=el.querySelector(".ac-card")?.getBoundingClientRect().top
      if(end&&end>start) el.animate([{transform:"translateY("+(start-end)+"px)"},{transform:"none"}],
        {duration:320,easing:"cubic-bezier(.22,.7,.25,1)"})
    }
  },[empty,sending,motion])
  return ref
}
