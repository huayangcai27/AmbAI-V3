import { z } from "zod"
import fs from "node:fs"
import { dialog, type BaseWindow } from "electron"
import type { AgentService } from "./agentService"
import { currentRuntime } from "./coreRuntime"
import { projectId } from "./coreEvidence"
import type { CoreTask, CoreStatus } from "../shared/core"
import type { Project } from "../shared/types"
import type { KeilDriverClient } from "./keilDriver"
import { loadDriverSchema, validateToolCatalog } from "./toolGroups"
import { KEIL_TOOLS } from "../shared/toolGroups"

const request=z.strictObject({
  action:z.enum(["status","detail","check","export","evidence","reconcile","revoke","pause","stop","correct","takeover","continue"]),
  id:z.uuid().optional(),operation:z.uuid().optional(),offset:z.int().nonnegative().optional(),text:z.string().trim().max(64000).optional()
})
export async function taskCenter(parent:BaseWindow,p:Project|undefined,raw:unknown,agent:AgentService,driver:KeilDriverClient){
  const {action,id,operation,offset,text}=request.parse(raw)
  const rt=currentRuntime(),{client}=rt
  if(action==="status"){
    const result:CoreStatus={online:false,message:client.message,tasks:[],owners:[]}
    try{
      result.tasks=(await client.call<CoreTask[]>("list",{project:projectId(p)})).sort((a,b)=>b.updatedAt-a.updatedAt)
      result.online=client.online;result.message=client.message
      result.owners=Array.from(client.owners.values())
    }catch(e){result.message=(e as Error).message}
    return result
  }
  if(!id)throw Error("请指定任务")
  const t=await rt.inspect(id,p)
  if(action==="evidence"&&operation)return rt.vault.page(t,operation,offset)
  if(action==="detail"||action==="check"||action==="export"){
    const detail=await rt.check(id,p,action==="check")
    if(action==="export"){
      const status:Record<string,string>={completed:"已完成",failed:"失败",stopped:"已停止",paused:"已暂停",interrupted:"中断",running:"执行中",corrected:"已纠正",takeover:"人工接管",unknown:"结果未知",reconciled:"已核实",waiting:"等待授权",authorized:"已授权",preparing:"准备",dispatched:"已派发",returned:"驱动已返回",verified:"已核实",cancelled:"已取消"}
      const report=["# AmbAI 任务执行报告",t.goal,"任务 "+id+" · "+(status[t.status]??t.status),"目标 "+t.target,
        "生成时间 "+new Date().toLocaleString(),"未决事项 "+(t.reason||"无"),
        "现场变化 "+(detail.changed.join("、")||"未发现"),"仅列出实际记录。软件结果不能证明硬件行为。"]
      for(const run of t.runs){
        report.push("## "+run.goal,"执行 "+run.runId+" · "+new Date(run.at).toLocaleString())
        for(const op of t.operations.filter(o=>o.runId===run.runId)){
          report.push("### "+op.tool+" · "+(status[op.phase]??op.phase),op.reason||op.result?.summary||"无回执",
            "证据 "+(op.result?.evidence||"无")+" · "+(detail.stale.includes(op.operationId)?"历史现场":"当前现场"),
            op.history.map(h=>new Date(h.at).toLocaleTimeString()+" "+(status[h.phase]??h.phase)).join(" → "))
          if(op.tool==="agent.conclusion"&&op.result?.evidence)report.push(rt.vault.read(t,op.operationId).result.answer||"")
        }
      }
      for(const g of t.grants)report.push("授权 "+new Date(g.at).toLocaleString()+" · "+(g.reason||"有效")+" · "+g.scope)
      const file=await dialog.showSaveDialog(parent,{defaultPath:"AmbAI-"+id.slice(0,8)+".md",filters:[{name:"任务报告",extensions:["md"]}]})
      if(file.canceled||!file.filePath)return
      fs.writeFileSync(file.filePath,report.join("\n\n"),{flag:"wx"})
      return
    }
    let tools:string[]=[]
    if(p?.active&&action==="check"){
      const errors=validateToolCatalog(loadDriverSchema())
      if(errors.length)throw Error(errors[0])
      const live=await driver.discover()
      tools=KEIL_TOOLS.filter(x=>live.has(x.method)).map(t=>t.name)
    }
    return {...detail,tools,canResume:agent.canResume(id)}
  }
  if(t.target!==(p?.active||"none")&&!["stop","revoke","takeover"].includes(action))throw Error("请先切回任务原目标")
  if(action==="reconcile"&&driver.hasUnfinishedCommand())throw Error("Keil 仍有未结束指令，不能解除占用")
  if(action==="reconcile"&&operation)return rt.reconcile(id,operation,text??"",p)
  if(action==="revoke")return rt.control(id,"revoke","用户撤销")
  if(action==="evidence"||action==="reconcile")throw Error("缺少操作编号")
  if(t.goal.startsWith("手动 · ")&&!agent.index().tasks.some(task=>task.id===id)){
    if(action!=="stop"&&action!=="takeover")throw Error("手动操作请核对后从工具栏重新发起")
    return rt.control(id,action,"用户停止手动操作")
  }
  return agent.takeControl(p,id,action,text)
}

