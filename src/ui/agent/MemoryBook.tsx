import { useEffect, useState } from "react"
import { sameProject, type MemoryItem, type MemoryPreview, type MemoryQuery, type MemoryView } from "../../shared/agent"
import type { Project } from "../../shared/types"
import { invoke } from "../store"
import { change, current, openTool, perform, selectProject, startInProject, useAgent } from "./session"
import {openLearningBatch} from "./Learning"

export function MemoryBook({project}:{project?:Project}) {
  const [view,setView]=useState<MemoryView>({})
  const [selected,select]=useState<MemoryItem>()
  const [preview,show]=useState<MemoryPreview>()
  const [form,edit]=useState<Omit<Extract<MemoryQuery,{action:"save"}>,"action">>()
  const [history,versions]=useState<MemoryView["history"]>()
  const active=useAgent(s=>s.task)
  const task=active&&project&&sameProject(active,project)&&active.target===project.active?active.id:undefined
  const [error,report]=useState("")
  const [busy,setBusy]=useState(false)
  const global=!project
  async function load(op?:MemoryQuery) {
    report("")
    setBusy(true)
    try {
      if (op) await invoke("agentMemory",op)
      setView(await invoke("agentMemory",{action:"list",global}))
      edit(undefined)
      select(undefined)
      show(undefined)
    } catch(e){report(String(e))}
    finally {setBusy(false)}
  }
  useEffect(()=>{void load()},[project?.token])
  async function inspect(item:MemoryItem) {
    select(item)
    versions(undefined)
    show(undefined)
    edit(undefined)
    setBusy(true)
    report("")
    try {
      const reply=await invoke("agentMemory",{action:"preview",global,id:item.id,task})
      show(reply.preview)
      versions(reply.history)
    }
    catch {report(item.range==="任务"&&task!==item.task?"请在原任务中打开该记忆。":"来源未通过复查。请检查原项目、目标、资料授权、冲突或文件变化。")}
    finally {setBusy(false)}
  }
  async function quote(value:MemoryPreview) {
    if(selected?.range==="任务"){
      if(current().task?.id!==selected.task)throw Error("请回到原任务。")
      if(current().page)throw Error("请回到任务对话，在右侧项目记忆中引用。")
    }else if (project) await startInProject()
    else await selectProject({source:"none"})
    if (!current().page) change({memory:value})
  }
  const mine=selected && (!selected.origin || (sameProject(selected.origin,project) && selected.origin.active===project?.active))
  return <section className="ah-book" aria-label="记忆与复用">
    <div className="ah-heading"><h2>记忆与复用</h2>
      {project ? <>
        <button onClick={()=>openTool("knowledge")}>查看项目知识</button>
        <button disabled={busy || !project.active} onClick={()=>{select(undefined);edit({title:"",text:"",fact:""});report("")}}>保存检查方法</button>
      </> : <button disabled={busy} onClick={()=>{select(undefined);edit({title:"",text:""});report("")}}>新增个人偏好</button>}
    </div>
    <p>只在你预览并引用后用于一次只读提问。跨项目只发送选中的正文，来源信息留在本机。</p>
    {error && <p role="alert">{error}</p>}
    {form && <form className="ah-edit" onSubmit={e=>{
      e.preventDefault()
      if(selected?.pinned&&!window.confirm("要修正固定记忆吗？原文将保留在修订历史中。"))return
      if(form.fact&&form.range&&form.range!==(selected?.range||"项目")&&!window.confirm("适用范围将变为"+form.range+"，仍只保存在本机。确认变更？"))return
      void load({action:"save",...form})
    }}>
      {form.fact!==undefined && <label>来源知识
        <select required value={form.fact} onChange={e=>edit({...form,fact:e.target.value})}>
          <option value="">请先在项目知识中确认来源</option>
          {view.facts?.map(f=><option key={f.id} value={f.id} disabled={!!f.issue}>{f.label} {f.issue}</option>)}
        </select>
      </label>}
      {form.fact!==undefined&&<div>适用范围　
        {(["任务","项目","系列","全局"] as const).map(r=><button type="button" key={r}
          disabled={r==="任务"&&!task} aria-pressed={(form.range||"项目")===r}
          onClick={()=>edit({...form,range:r,task:r==="任务"?task:undefined})}>{(form.range||"项目")===r?"✓ ":""}{r}</button>)}
        {form.range==="系列"&&<input aria-label="产品系列" placeholder="填写适用的产品系列" required maxLength={60}
          value={form.series||""} onChange={e=>edit({...form,series:e.target.value})}/>}
        <small>仅调整适用范围，不共享到其他项目。跨项目沿用本轮预览引用。</small>
      </div>}
      <div>类型　
        {(["方法","决定","经验","偏好"] as const).map(k=><button key={k} type="button"
          aria-pressed={(form.kind||(form.fact===undefined?"偏好":"方法"))===k}
          onClick={()=>edit({...form,kind:k})}>{(form.kind||(form.fact===undefined?"偏好":"方法"))===k?"✓ ":""}{k}</button>)}
      </div>
      <input aria-label="记忆名称" placeholder="记忆名称" maxLength={60} required value={form.title} onChange={e=>edit({...form,title:e.target.value})}/>
      <input aria-label="核对主题" placeholder="核对主题（可选，同一事项使用相同名称）" maxLength={80} value={form.subject||""} onChange={e=>edit({...form,subject:e.target.value})}/>
      <textarea aria-label="记忆正文" rows={4} maxLength={1200} required value={form.text} onChange={e=>edit({...form,text:e.target.value})}
        placeholder={form.fact!==undefined?"只写通用检查步骤，去掉地址、项目编号、源码和版本。":"例如，先用一句话说明结论，再列验证依据。"} />
      <div><button type="submit" disabled={busy || !form.title.trim() || !form.text.trim() || form.fact===""}>确认保存</button>
      <button type="button" onClick={()=>edit(undefined)}>取消</button></div>
    </form>}
    {!form && selected && <div className="ah-edit">
      <b>{selected.title}</b>
      <small>{selected.range||(selected.origin?"项目":"全局")} {selected.series} · {selected.kind||(selected.origin?"方法":"偏好")} · 第 {selected.revision||1} 版　{selected.subject}</small>
      {selected.batch&&<small>{selected.location} {selected.reportId&&"· 验证记录 "+selected.reportId}
        <button onClick={()=>openLearningBatch(selected.batch)}>查看学习批次</button></small>}
      {selected.origin && <small>{selected.origin.root} · {selected.origin.active} · {selected.location}</small>}
      {preview && <p>{preview.text}</p>}
      <div>
        {preview && <button disabled={busy} onClick={()=>perform(()=>quote(preview))}>引用到本轮</button>}
        {mine && preview && <button onClick={()=>edit({id:selected.id,title:selected.title,text:preview.text!,fact:selected.fact,revision:selected.revision,
          kind:selected.kind,range:selected.range,subject:selected.subject,series:selected.series,task:selected.task})}>修正</button>}
        {mine&&<button disabled={busy||!preview&&!selected.pinned} onClick={()=>void load({action:"pin",id:selected.id,revision:selected.revision||1})}>{selected.pinned?"取消固定":"固定"}</button>}
        <button disabled={busy||selected.pinned} onClick={()=>{if(window.confirm("忘记「"+selected.title+"」及修订历史？已发送的历史对话会保留。")) void load({action:"forget",id:selected.id,revision:selected.revision})}}>忘记</button>
      </div>
      {mine&&!!history?.length&&<details><summary>修订历史 · {history.length}</summary>
        {history.map(v=><article key={v.revision}><b>第 {v.revision} 版 · {v.title}</b>
          <small>　{v.range||"原范围"} {v.series} · {new Date(v.time).toLocaleString()}</small>
          <p>{v.text}</p><button disabled={busy} onClick={()=>{
            if(window.confirm("恢复第 "+v.revision+" 版内容和适用范围？"))void load({action:"restore",id:selected.id,revision:selected.revision||1,from:v.revision!})
          }}>恢复此版</button></article>)}
      </details>}
    </div>}
    {!view.items?.length && !busy && <p>还没有保存偏好或方法。</p>}
    {view.items?.map(item=><button className="ah-line" key={item.id} disabled={busy} onClick={()=>void inspect(item)}>
      <b>{item.invalid&&<em>{item.invalid} · </em>}{item.pinned?"固定 · ":""}{item.title}</b><span>{item.series||item.range||item.origin?.title||"个人偏好"} · {item.kind||"记忆"}</span><time>{new Date(item.time).toLocaleDateString("zh-CN")}</time>预览
    </button>)}
  </section>
}
