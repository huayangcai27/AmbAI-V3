import {randomUUID} from "node:crypto"
import {it,expect,vi} from "vitest"
import {AgentMemory} from "../src/main/agentMemory"
import {Inbox} from "../src/main/inbox"
import {Learning} from "../src/main/learning"
import type {Store} from "../src/main/store"
import type {AgentKnowledge} from "../src/main/agentKnowledge"
import type {Worker} from "../src/main/tools"
import type {Project} from "../src/shared/types"
import type {TaskSummary,AgentIndex} from "../src/shared/agent"

function setup(){
  const db=new Map<string,unknown>()
  const store={get:(k:string,d:unknown)=>structuredClone(db.get(k)??d),set:(k:string,v:unknown)=>db.set(k,structuredClone(v)),key:()=>"4660"} as unknown as Store
  const account={external:true,baseUrl:"https://personal.invalid",models:["m"]}
  const ask=vi.fn(async(_model:string,material:string)=>"整理"+material)
  const learning=new Learning(store,()=>account,ask,()=>false)
  const inbox=new Inbox(store)
  const p={entry:"4660",uid:"4660",title:"4660",active:"app",root:"4660",targets:[{id:"app"}]} as Project
  const index:AgentIndex={tasks:[],projects:[p]}
  const rows=()=>inbox.command({action:"list"},index,p,false,vi.fn()).rows
  const source={id:randomUUID(),label:"灯参数",fingerprint:"v1"}
  const memory=new AgentMemory(store,{run:async()=>p} as unknown as Worker,
    {memorySources:async()=>[source]} as unknown as AgentKnowledge)
  const plan={enabled:true,start:"01:00",end:"23:00",daily:20,monthly:40,dailyCents:100,monthlyCents:200,estimateCents:1,model:"m"}
  async function run(material:string,reportId?:string){
    await learning.command({action:"save",plan:{...plan,material,reportId}})
    await learning.tick(new Date(2026,11,19,10))
    return (await learning.command({action:"read"})).batches!
  }
  return {store,run,rows,source,p,index,learning,ask,memory}
}

it("两批均可回访，按报告号和材料去重，拒绝、采纳、撤销、清除同步到待审提醒",async()=>{
  const {learning,run,ask,rows,memory}=setup()
  const [first]=await run("原文甲","r1")
  const [second,older]=await run("原文乙","r2")
  expect(first).toEqual(older)
  expect(older.result).toBe("整理原文甲")
  await run("原文甲","r1")
  await run("再转述甲","r1")
  expect(ask).toHaveBeenCalledTimes(2)
  const pending=()=>rows().filter(x=>x.group==="review"&&x.phase==="待处理")
  expect(pending().map(x=>x.sourceId)).toEqual([second.id,first.id])
  expect(JSON.stringify(rows())).not.toMatch(/原文甲|原文乙/)
  await learning.command({action:"review",id:second.id,dismiss:true})
  const save={action:"save",title:"复盘",text:"检查步骤",batch:first.id}
  await memory.command(undefined,save)
  await expect(memory.command(undefined,save)).rejects.toThrow()
  expect(pending()).toHaveLength(0)
  const adopted=(await learning.command({action:"read"})).batches![1].adopted
  await memory.command(undefined,{action:"forget",id:adopted})
  expect(pending().map(x=>x.sourceId)).toEqual([first.id])
  await memory.command(undefined,save)
  await learning.command({action:"clear"})
  expect(rows()).toEqual([])
  await expect(memory.command(undefined,save)).rejects.toThrow()
  expect((await memory.command(undefined,{action:"list",global:true})).items![0].reportId).toBe("r1")
})

it("派发后后台仍在运行不提前报完成，回传只通知一次，后续主问题正常通知",()=>{
  const {index,rows}=setup()
  const parent={id:"parent",status:"done",title:"发起对话"} as TaskSummary
  const child={id:"child",status:"running",title:"执行",dispatchedBy:parent.id} as TaskSummary
  index.tasks=[parent,child]
  expect(rows()).toHaveLength(0)
  child.status="done"
  expect(rows()).toMatchObject([{sourceId:"child",source:"已完成"}])
  parent.dispatchOnly=false
  expect(rows()).toHaveLength(2)
})

it("关联收件事项跟随本轮后台任务，早先回传不触发待验证，失败恢复后只留一条",()=>{
  const {index,store,p}=setup()
  const parent={id:"parent",dispatchOnly:true,status:"done",entry:p.entry,uid:p.uid,root:p.root,target:"app"} as TaskSummary
  const child={...parent,id:"child",dispatchedBy:parent.id,dispatchOnly:false,status:"running"} as TaskSummary
  const prior={...child,id:"prior",status:"done"} as TaskSummary
  index.tasks.push(parent,child,prior)
  store.set("agent/task/parent",{messages:[
    {role:"用户"},{dispatch:prior.id},{role:"用户"},{dispatch:child.id},{reportFor:prior.id}
  ]})
  store.set("agent/inbox/v1",{quiet:false,rows:{issue:{id:"issue",group:"checks",task:parent.id,phase:"已接受"}}})
  const inbox=new Inbox(store)
  const current=()=>inbox.command({action:"list"},index,p,false,vi.fn()).rows
  expect(current().find(r=>r.id==="issue")?.phase).toBe("处理中")
  child.status="failed"
  expect(current().find(r=>r.id==="issue")?.phase).toBe("待处理")
  child.status="done"
  expect(current().find(r=>r.id==="issue")?.phase).toBe("待验证")
  expect(current().filter(r=>r.group==="tasks").map(r=>r.sourceId)).toEqual([prior.id])
})

it("同主题异名提示差异，相同正文去重。修订与回退保留版本，固定保护删除",async()=>{
  const {rows,memory}=setup()
  const save={action:"save",title:"运行指示灯",text:"500 ms 翻转"}
  await memory.command(undefined,save)
  await memory.command(undefined,{...save,title:"RUN 灯周期"})
  expect(rows()).toHaveLength(0)
  const id=(await memory.command(undefined,{action:"list",global:true})).items![0].id
  await memory.command(undefined,{...save,id,revision:1,text:"1000 ms 翻转"})
  expect(rows()[0].phase).toBe("待处理")
  await expect(memory.command(undefined,{...save,id,revision:1})).rejects.toThrow()
  await memory.command(undefined,{action:"restore",id,revision:2,from:1})
  expect(rows()[0].phase).toBe("已完成")
  const preview=await memory.command(undefined,{action:"preview",global:true,id})
  expect(preview.preview?.text).toBe(save.text)
  expect(preview.history?.map(h=>h.revision)).toEqual([2,1])
  await memory.command(undefined,{action:"pin",id,revision:3})
  await expect(memory.command(undefined,{action:"forget",id})).rejects.toThrow(/固定/)
})

it("任务级不参与全项目检索，主动扩大范围后仍复查来源版本",async()=>{
  const {memory,p,source,index,store}=setup()
  const task=randomUUID()
  index.tasks.push({...p,target:"app",id:task} as unknown as TaskSummary)
  store.set("agent/index",index)
  const save={action:"save",title:"任务要求",text:"保留对照",fact:source.id}
  await memory.command(p,{...save,range:"任务",task})
  const id=(await memory.command(p,{action:"list",global:false})).items![0].id
  expect(await memory.searchable(p)).toEqual([])
  await expect(memory.preview(id,p,"其他")).rejects.toThrow()
  expect((await memory.preview(id,p,task)).text).toBe(save.text)
  await memory.command(p,{...save,id,range:"系列",series:"AMB"})
  expect(await memory.searchable(p)).toHaveLength(1)
  source.fingerprint="v2"
  await expect(memory.preview(id,p)).rejects.toThrow()
  expect(await memory.searchable(p)).toEqual([])
})
