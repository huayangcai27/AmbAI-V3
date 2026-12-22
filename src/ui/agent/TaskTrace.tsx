import {useEffect,useState} from "react"
import type {AgentTask,ArtifactEntry,TaskTrace} from "../../shared/agent"
import type {Project} from "../../shared/types"
import {invoke} from "../store"
import {statusText} from "./Conversation"

export function TracePanel({task,project,rows}:{task:AgentTask;project:Project;rows?:ArtifactEntry[]}){
  const [data,set]=useState<TaskTrace>()
  const [error,notice]=useState("")
  const [busy,lock]=useState(false)
  useEffect(()=>{
    let live=true
    invoke("agentTrace",{task:task.id},project.token).then(r=>{if(live)set(r)}).catch(e=>{if(live)notice(String(e.message||e))})
    return ()=>{live=false}
  },[project.token,task.id])
  async function toggle(material:string,link:boolean){
    lock(true)
    notice("")
    try{set(await invoke("agentTrace",{task:task.id,material,link},project.token))}
    catch(e){notice(String((e as Error).message||e))}
    finally{lock(false)}
  }
  const files=[...new Set([...task.messages.flatMap(m=>m.changes||[]),...task.changes].filter(c=>c.written).map(c=>c.file))]
  const req=task.goal?.title||task.messages.find(m=>m.role==="用户")?.text||task.title
  const pending=task.goal?.checks.filter(c=>!c.done).map(c=>c.text)||[]
  const notes=[...new Set((rows||[]).map(r=>[r.kind,r.copy?"验证副本":"当前工程",r.status,r.batch&&r.batch.slice(0,8),r.detail].filter(Boolean).join(" · ")))]
  const problems=task.messages.filter(m=>m.role==="系统"&&!m.evidence).slice(-2).map(m=>m.text.slice(0,240))
  const log=[
    task.title+" · "+statusText[task.status],
    "目标　"+req.slice(0,500),
    ...(data?.materials.filter(m=>m.linked).map(m=>"依据　"+m.label+" "+(m.issue||""))||[]),
    "本任务已记录写入　"+(files.join("、")||"无"),
    ...notes,...problems,
    ...(!rows?.some(r=>r.kind==="实物测试")?["本任务无匹配的实物测试记录"]:[]),
    ...pending.map(t=>"待核对　"+t),
    ...(data?.releases.map(r=>"本地 r"+r.revision+"　"+r.stem)||[])
  ].join("\n")
  return <details>
    <summary>需求、验证与复盘　{data?.materials.filter(m=>m.linked).length||0} 份资料</summary>
    <p>关联当前任务的资料版本。不会自动发送给模型。</p>
    {data&&!data.materials.length&&<p>在「需求与协议」上传资料后可在此关联。</p>}
    {data?.materials.map(m=><div key={m.id}><label>
      <input type="checkbox" disabled={busy||task.archived} checked={m.linked} onChange={()=>toggle(m.id,!m.linked)}/>
      {m.label} {m.issue}</label></div>)}
    {error&&<p role="alert">{error}</p>}
    {rows&&data&&<><h3>研发日志</h3><p style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{log}</p>
      <button disabled={busy} onClick={()=>navigator.clipboard.writeText(log).then(()=>notice("已复制研发日志"),()=>notice("复制失败"))}>复制本次复盘</button></>}
    {data?.releases.map(r=><details key={r.revision}><summary>交付时的记录 · 本地 r{r.revision}</summary>
      <p>{new Date(r.time).toLocaleString()} · {r.stem}</p><p>{r.documents.join("、")||"当时未关联资料"}</p>
      <p>批次 {r.batches.join("、")}</p><p>软件回归 {r.replays.join("、")||"无"}</p><p>{r.files.join("、")}</p></details>)}
  </details>
}
