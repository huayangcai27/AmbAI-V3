import {expect,it,vi} from "vitest"
import {related,roundReply,isDispatch} from "../src/shared/rounds"
import type {AgentMessage} from "../src/shared/agent"
import {checkpointHistory} from "../src/main/taskContext"
import {freezeDelivery,traceTask} from "../src/main/taskTrace"
import {linkBuild} from "../src/main/agentArtifacts"
import type {Project,Build} from "../src/shared/types"
import type {Store} from "../src/main/store"
vi.mock("../src/main/materials",()=>({
 listMaterials:()=>[{id:"doc",title:"点表",revision:"A",kind:"协议"}],
 verifyMaterial:()=>({row:{id:"doc",title:"点表",revision:"A",kind:"协议",digest:"v1"}})
}))
it("pairs all 18 answers without changing arrival order",()=>{
 for(const order of ["012","021","102","120","201","210"]){
   const msgs:AgentMessage[]=[]
   for(const id of "012")msgs.push({role:"用户",text:id,time:id},{role:"主助手",text:"已接单",time:id,dispatch:id,transient:true})
   for(const id of order)msgs.push({role:"主助手",time:id,text:id+"答",reportFor:id})
   const copy=structuredClone(msgs)
   expect(isDispatch(msgs)).toBe(true)
   for(let i=0;i<3;i++)expect(roundReply(msgs,2*i)).toBe(i+"答")
   expect(related(msgs).filter(x=>x.reportFor).map(x=>x.reportFor)).toEqual(["0","1","2"])
   expect(msgs).toEqual(copy)
   expect(related(msgs.slice(6))).toEqual([])
 }
})
it("keeps a correction across handoff, excludes tools, does not inherit authorization",()=>{
 const msgs:AgentMessage[]=[{role:"用户",text:"原定500。"+"测".repeat(4500)+"最终改为1000毫秒。",time:"1",refs:["a"]},
 {role:"系统",text:"隐藏",time:"2"}]
 for(let i=3;i<18;i++)msgs.push({role:"用户",time:String(i),text:"后续问题"})
 const data=checkpointHistory(msgs)
 expect(JSON.stringify(data)).toContain("1000毫秒")
 expect(JSON.stringify(data)).not.toMatch(/隐藏|refs/)
 expect(checkpointHistory(msgs.slice(2)).map(x=>x.text).join("")).not.toContain("1000毫秒")
})
it("keeps older decisions before the latest correction during dispatch",()=>{
 const msgs:AgentMessage[]=[{role:"用户",text:"基准最终确认为7319毫秒",time:"1"}]
 for(let i=2;i<9;i++)msgs.push({role:"主助手",text:"按旧基准计算",time:String(i)})
 msgs.push({role:"用户",text:"仅回复已知悉。最终确认改为8257毫秒。",time:"9"},{role:"主助手",text:"已知悉",time:"10"})
 const data=checkpointHistory(msgs)
 expect(data[0].text).toContain("7319")
 expect(data.filter(m=>m.role==="用户").at(-1)?.text).toContain("8257")
 expect(data.at(-1)?.text).toBe("已知悉")
})
it("records only matching original builds and keeps distinct same-name revisions after unlink",()=>{
 const db=new Map()
 const store={get:(k:string,v:unknown)=>structuredClone(db.get(k)??v),set:(k:string,v:unknown)=>db.set(k,structuredClone(v)),key:()=>"scope"} as unknown as Store
 const p={uid:"p",entry:"app",active:"app",targets:[{id:"app"}]} as Project
 linkBuild(store,p,p,{id:"A"} as Build,"task")
 linkBuild(store,p,p,{id:"A"} as Build,"other","copy")
 const d={stem:"T101",source:"src",inputs:[{id:"A",replay:"rep"}],outputs:[]}
 traceTask(store,p,{task:"task",material:"doc",link:true})
 freezeDelivery(store,p,2,d)
 traceTask(store,p,{task:"task",material:"doc",link:false})
 freezeDelivery(store,p,3,d)
 freezeDelivery(store,p,4,{...d,inputs:[{id:"C",replay:"else"}]})
 const r=traceTask(store,p,{task:"task"}).releases
 expect(r.map(x=>x.revision)).toEqual([3,2])
 expect(r.map(x=>x.documents)).toEqual([[],["协议 · 点表 · A"]])
 expect(traceTask(store,p,{task:"other"}).releases).toHaveLength(0)
})
