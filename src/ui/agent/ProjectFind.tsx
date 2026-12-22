import {useEffect,useRef,useState} from "react"
import type {SearchHit,SearchResult} from "../../shared/agentKnowledge"
import {get,invoke,nameOf,useIDE} from "../store"
import {change,current,openTask,openTool,perform,useAgent} from "./session"
import "./projectFind.css"

type Preview={start:number;end:number;text:string}
type Mode="工程"|"引脚与网络"|"历史记录"|"原文查找"
const modes:Mode[]=["工程","引脚与网络","历史记录","原文查找"]
const tabs=["全部","定义","引用与影响","资料"]
const category=(h:SearchHit)=>/定义|声明/.test(h.kind)?1:/调用|赋值|代码引用/.test(h.kind)?2:/资料|地址区间/.test(h.kind)?3:0
const keyOf=(h:SearchHit)=>[h.file,h.line,h.digest].join("\0")
function PassagePreview({preview,hit}:{preview:Preview;hit:SearchHit}){
  const lines=preview.text.split("\n")
  // 表头保留工作表与单元格原坐标，不占用正文的行号。
  const lead=Math.max(0,lines.length-(preview.end-preview.start+1))
  return <pre>{lines.map((line,i)=>{
    const number=preview.start+i-lead
    return <span key={i} data-hit={i>=lead&&number===hit.line}>{i<lead?"":number+"  "}{line}{"\n"}</span>
  })}</pre>
}
export function ProjectFind({close}:{close:()=>void}){
  const p=useIDE(s=>s.p)
  const page=useAgent(s=>s.page)
  const [term,type]=useState(""),[mode,pick]=useState<Mode>("工程")
  const [result,show]=useState<SearchResult>(),[notice,note]=useState("")
  const [busy,lock]=useState(false),[tab,filter]=useState(0),[limit,more]=useState(24)
  const [active,select]=useState<SearchHit>(),[preview,view]=useState<Preview>()
  const [chosen,choose]=useState<SearchHit[]>([])
  const generation=useRef(0),pending=useRef(false)
  function stop(){
    generation.current++
    if(pending.current)void invoke("agentRetrieve",{query:"",cancel:true},p?.token).catch(()=>{})
    pending.current=false
  }
  useEffect(()=>{
    reset()
    return ()=>stop()
  },[p?.token,p?.active])
  function reset(){
    stop();lock(false);show(undefined);select(undefined);view(undefined);choose([]);filter(0);more(24);note("")
  }
  async function search(value=term,to=mode){
    const query=value.trim()
    reset();pick(to);type(value)
    if(!p||!query)return
    const id=generation.current
    lock(true)
    try{
      let data:SearchResult
      if(to==="工程"||to==="历史记录"){
        pending.current=true
        data=await invoke("agentRetrieve",{query,history:to==="历史记录"},p.token)
      }else{
        const start=performance.now()
        const hits:SearchHit[]=[]
        const warnings:string[]=[]
        if(to==="原文查找"){
          const rows=await invoke("find",{term:query},p.token)
          for(const row of rows)hits.push({file:row.file,line:row.line,text:row.text,kind:"原文"})
        }else{
          const diagram=await invoke("schematic",{},p.token)
          if(!diagram?.pages.length)warnings.push("当前项目还没有已上传的原理图。")
          if(diagram){
            const pin=query.match(/\bP[A-K]\d{1,2}\b/i)?.[0]||query
            warnings.push(...diagram.warnings)
            for(const row of diagram.rows){
              const match=(text:string)=>/^P[A-K]\d{1,2}$/i.test(pin)?row.pin.toLowerCase()===pin.toLowerCase():text.toLowerCase().includes(pin.toLowerCase())
              const refs=row.refs.map(r=>[r.signal,r.port,r.pin,...r.uses].filter(Boolean).join(" · "))
              const pads=row.pads.map(a=>[a.part,a.pad,a.function,a.net,a.projectNet,...a.neighbors,...(a.endpoints||[])].filter(Boolean).join(" · "))
              if(!match([row.pin,...refs,...pads].join("\n")))continue
              const text=[row.pin+" · "+row.state,...pads.map((s,i)=>row.pads[i].page+" · "+s),...refs.map(s=>"源码候选 · "+s)].join("\n")
              hits.push({file:row.pin,line:0,text,kind:pads.length?"图纸引脚":"仅源码",place:pads.length?[diagram.revision,pads[0]].filter(Boolean).join(" · "):refs[0]})
            }
          }
        }
        data={hits,warnings,indexed:0,changed:0,skipped:0,elapsed:Math.round(performance.now()-start)}
      }
      if(id===generation.current)show(data)
    }catch(e){if(id===generation.current)note(String(e))}
    finally{if(id===generation.current){pending.current=false;lock(false)}}
  }
  function passage(hit:SearchHit){
    return invoke("agentPassage",{file:hit.file,line:hit.line,digest:hit.digest!},p?.token)
  }
  async function inspect(hit:SearchHit){
    const id=++generation.current
    select(hit);view(undefined);note("")
    if(!hit.digest)return
    try{const text=await passage(hit);if(id===generation.current)view(text)}
    catch(e){if(id===generation.current)note(String(e))}
  }
  async function add(list:SearchHit[]){
    if(!p||!list.length)return
    const id=++generation.current
    lock(true)
    try{
      const added=[]
      for(const h of list){
        const data=await passage(h)
        if(id!==generation.current||get().p?.token!==p.token)return
        added.push({...data,file:p.root.replace(/[\\/]+$/,"")+"\\"+h.file.replaceAll("/","\\"),dirty:false,hit:{line:h.line,digest:h.digest!}})
      }
      const selections=[...current().draft.selections]
      for(const ref of added)if(!selections.some(x=>x.file===ref.file&&x.hit?.digest===ref.hit.digest&&x.hit?.line===ref.hit.line))selections.push(ref)
      if(selections.length>12)throw Error("每次最多引用 12 个选段，请减少选择。")
      change({selections});close()
    }catch(e){if(id===generation.current)note(String(e))}
    finally{if(id===generation.current)lock(false)}
  }
  const rows=result?.hits.filter(h=>!tab||category(h)===tab)||[]
  return <section className="gs-find pf" aria-label="工程搜索">
    <div className="pf-top"><b>工程搜索</b><small>{p?.title||"请先打开项目"}</small>
      {p&&<button onClick={()=>{close();openTool("permissions")}}>资料授权</button>}
      <button onClick={close}>关闭</button></div>
    <div><input type="search" autoFocus maxLength={512} placeholder="搜索变量、地址、引脚或描述问题" aria-label="工程检索词" value={term}
      onChange={e=>{reset();type(e.target.value)}} onKeyDown={e=>{if(e.key==="Enter"&&!e.nativeEvent.isComposing)void search()}}/>
      {busy?<button onClick={reset}>取消</button>:<button className="pf-go" disabled={!term.trim()||!p} onClick={()=>search()}>搜索</button>}</div>
    <div className="pf-tabs">{modes.map(m=><button key={m} aria-pressed={mode===m} onClick={()=>search(term,m)}>{m}</button>)}</div>
    {busy&&<small role="status">正在本机核对文件与来源…</small>}
    {notice&&<p role="alert">{notice}</p>}
    {!result&&!busy&&<small>{mode==="工程"?"仅检索当前目标已授权的文件。首次检索建立本地索引，调用和赋值为静态候选。":mode==="历史记录"?"当前目标 · 已核验记忆、最近 50 条本地 SVN 缓存、60 个会话、12 次编译、12 次调试和 30 次测试。":mode==="原文查找"?"按原文查找工程代码，仅供本机查看。":"本机查看源码引脚候选与已上传图纸，连接关系需按板卡版本核对。"}</small>}
    {result&&<>
      {mode==="工程"&&<div className="pf-tabs">{tabs.map((t,i)=><button key={t} aria-pressed={i===tab} onClick={()=>{filter(i);more(24);select(undefined)}}>{t} {i?result.hits.filter(h=>category(h)===i).length:result.hits.length}</button>)}</div>}
      <small>{mode==="工程"?"已核对 "+result.indexed+" 份 · 更新 "+result.changed+" 份 · 跳过 "+result.skipped+" 份 · ":""}{result.elapsed} ms {mode==="工程"&&"· 最多展示 120 条相关结果，单文件最多 12 条"}</small>
      {mode==="历史记录"&&<small>当前目标核对了 {result.indexed} 份本地记录 · 每份最多检索末尾 16 万字，展示最相关的一处及相邻原文，最多 40 份。历史内容需结合后续更正核实。</small>}
      {!!result.warnings.length&&<details open={!rows.length}><summary>范围提示</summary>{result.warnings.map((w,i)=><p key={i}>{w}</p>)}</details>}
      {!rows.length&&<p>本次范围内没有匹配结果。</p>}
      {!!rows.length&&<article className="pf-results">
        <section>{rows.slice(0,limit).map((h,i)=>{
          const selected=chosen.some(x=>keyOf(x)===keyOf(h))
          return <div className="pf-row" key={i} data-current={active===h}>
            {h.digest&&!page&&<input type="checkbox" aria-label={"选择 "+h.file+" "+h.line} checked={selected} onChange={()=>choose(selected?chosen.filter(x=>keyOf(x)!==keyOf(h)):[...chosen,h])}/>}
            <button disabled={busy} onClick={()=>inspect(h)} title={h.file}><b>{nameOf(h.file)}{h.line>0?" · "+h.line:""}</b> <em>{h.kind}</em>
              <span>{h.place||h.text}</span>{h.place&&<span>{h.text}</span>}</button></div>
        })}{rows.length>limit&&<button onClick={()=>more(limit+24)}>显示更多</button>}</section>
        <section className="pf-preview">{active?<><strong>{active.file}</strong><p>{active.place} {active.kind} {active.digest&&!active.listed&&/\.[chs]$/i.test(active.file)&&" · 未列入当前文件清单"}</p>
          {preview?<PassagePreview preview={preview} hit={active}/>:<pre>{active.text}</pre>}
          {active.task&&<button onClick={()=>{const t=current().index.tasks.find(t=>t.id===active.task);if(t){close();perform(()=>openTask(t))}}}>打开会话</button>}
          {active.digest&&preview&&!page&&<button disabled={busy} onClick={()=>add([active])}>引用当前选段</button>}
          {mode!=="历史记录"&&<div>{[...new Set(active.text.match(/\b(?:0x[\da-f]{2,8}|\d{2,8}|[a-z_]\w{2,})\b/gi))].filter(x=>x!==term).slice(0,7).map(x=><button key={x} onClick={()=>search(x,"工程")} title="在工程中追查此项">{x} ↗</button>)}</div>}
        </>:<small>选择结果预览原文，点击标识符继续查找。</small>}</section>
      </article>}
      {!!chosen.length&&<div className="pf-top"><small>已选择 {chosen.length} 个选段 · 发送时再次核对原文</small><button disabled={busy} onClick={()=>add(chosen)}>添加到对话</button></div>}
    </>}
  </section>
}
