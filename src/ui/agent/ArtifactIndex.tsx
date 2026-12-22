import { useEffect,useState } from "react"
import {TracePanel} from "./TaskTrace"
import type { AgentTask, ArtifactEntry } from "../../shared/agent"
import type { Project } from "../../shared/types"
import { invoke, useIDE } from "../store"
import { openTask,perform,useAgent } from "./session"
import "./artifact-index.css"

export function ArtifactIndex({project,task,record}:{project:Project;task?:string;record?:AgentTask}) {
  const {index}=useAgent()
  const records=useIDE(s=>s.records)
  const [rows,setRows]=useState<ArtifactEntry[]>()
  const [filter,select]=useState("全部")
  const [refresh,update]=useState(0)
  const [error,report]=useState("")
  useEffect(()=>{
    let live=true
    setRows(undefined)
    report("")
    invoke("agentArtifacts",{task},project.token)
      .then(result=>{if(live) setRows(result)})
      .catch(e=>{if(live) report(String(e.message || e))})
    return ()=>{live=false}
  },[project.token,project.active,task,refresh,records])
  const visible=rows?.filter(row=>filter==="全部" || row.kind===filter)
  return <section className="aa-index" aria-label="产物与验证">
    <header><b>{task?"本任务关联产物":"产物与验证"}</b>
      <select aria-label="筛选记录" value={filter} onChange={e=>select(e.target.value)}>
        {["全部","构建","软件回放","仿真","实物测试","交付"].map(name=><option key={name}>{name}</option>)}
      </select>
      <button disabled={!error && !rows} onClick={()=>update(refresh+1)}>重新核对</button>
    </header>
    {record&&<TracePanel key={record.id+project.token} task={record} project={project} rows={rows}/>}
    <p>只读快照 · 最近 12 条构建、30 条测试、12 条调试及 4 个关联副本。仅显示记录，不预览文件内容。</p>
    {error || (!visible?"更新中… 正在核对记录和磁盘文件":!visible.length?(task?"本任务暂无匹配的批次。":"当前目标暂无匹配记录。"):null)}
    {visible?.map((r,i)=>{
      const source=!task && r.task && index.tasks.find(t=>t.id===r.task)
      return <article key={i} data-kind={r.kind}>
        <div><span>{r.kind} · {r.copy?"副本 "+r.copy:"当前工程"}</span>
          <strong data-ok={/^当前.+通过$|^与重算内容一致$/.test(r.status)}>{r.status}</strong></div>
        <b>{r.file || r.label}</b>
        <small>{[r.file && r.label,r.bytes!=null && r.bytes.toLocaleString()+" B",r.detail].filter(Boolean).join("　·　")}</small>
        <div>
          <small title={r.batch}>{[r.batch && "批次 "+r.batch.slice(0,8),r.time && new Date(r.time).toLocaleString()].filter(Boolean).join("　")}</small>
          {source && <button title={source.title} onClick={()=>perform(()=>openTask(source))}>返回原任务 ↗</button>}
        </div>
      </article>
    })}
  </section>
}
