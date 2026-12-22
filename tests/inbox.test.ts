import {it,expect,vi} from "vitest"
import {Inbox} from "../src/main/inbox"
import type {Store} from "../src/main/store"
import type {AgentIndex,TaskSummary} from "../src/shared/agent"
import {naturalQuery,pending,type Letter} from "../src/shared/inbox"
import type {StandardReport} from "../src/shared/product"
import type {Project} from "../src/shared/types"

function setup(){
  const data=new Map<string,unknown>()
  const db={get:(k:string,f:unknown)=>data.get(k)??f,set:(k:string,v:unknown)=>data.set(k,structuredClone(v))} as unknown as Store
  const p={entry:"4660",uid:"4660",title:"4660",active:"app",root:"4660"} as Project
  const q={...p,entry:"4545",root:"4545",title:"4545",uid:"4545"}
  const index:AgentIndex={tasks:[],projects:[p,q]}
  const create=vi.fn(()=>({id:"local",title:"分析",entry:p.entry,uid:p.uid,root:p.root,target:p.active,status:"idle"} as TaskSummary))
  const box=new Inbox(db)
  vi.spyOn(box,"materials").mockImplementation(()=>{})
  const run=(op:unknown={action:"list"},project=p)=>box.command(op,index,project,false,create)
  const scan=(project=p,n=1,absent=false)=>box.scan(project,{checkedAt:new Date(n*1000).toISOString(),
    findings:absent?[]:[{message:"Flash 不一致",level:"warning",path:"App",action:"核对",category:"partition"}]} as StandardReport)
  const request=(r:Letter,action:string)=>({id:r.id,evidence:r.evidence,action})
  return {box,db,p,q,create,index,run,request,scan,data}
}
it("重复检测合并，忽略不重报，修复再发现保留首次时间并标复发",()=>{
  const {run,p,request,scan}=setup()
  scan()
  const row=run().rows[0]
  run(request(row,"ignore"))
  for(let i=2;i<=100;i++)scan(p,i)
  expect(run().rows).toMatchObject([{count:100,phase:"已忽略"}])
  scan(p,101,true);scan(p,102)
  expect(run().rows).toMatchObject([{count:101,first:row.first,phase:"待处理",recurrence:true}])
})
it("本机重启与事件提醒隔离，跨项目拒绝接单",()=>{
  const {run,p,q,box,db,index,scan,request,create}=setup()
  scan()
  const row=run().rows[0]
  run({...request(row,"snooze"),alarm:"编译"})
  box.signal(q,"编译")
  expect(new Inbox(db).command({action:"list"},index,q,false,create).rows[0].phase).toBe("稍后处理")
  box.signal(p,"编译")
  expect(pending(run().rows[0])).toBe(true)
  expect(()=>run(request(row,"accept"),q)).toThrow()
  expect(create).not.toHaveBeenCalled()
})
it("关联任务只显示一次，答复完成仍待验证，重新检查才关闭",()=>{
  const {p,scan,run,index,request}=setup()
  scan()
  const t=run(request(run().rows[0],"accept")).created!
  index.tasks.push(t)
  t.status="running"
  expect(run().rows).toMatchObject([{phase:"处理中"}])
  t.status="done"
  expect(run().rows).toMatchObject([{phase:"待验证"}])
  scan(p,2,true)
  expect(run().rows).toMatchObject([{phase:"已完成"}])
})
it("同日学习结果仅汇总一次，未把学习正文和费用估算当成实付",()=>{
  const {data,run}=setup()
  for(const hour of ["01","02"]){
    data.set("personal/dream/v1",{model:"test",result:"个人资料",attempts:[],completed:"2026-12-12T"+hour+":00:00.000Z"})
    run()
  }
  expect(run().rows).toMatchObject([{count:2,phase:"通知"}])
  expect(JSON.stringify(run())).not.toContain("个人资料")
  expect(run().rows.filter(pending)).toHaveLength(0)
})
it("提醒到期恢复、过期依据被拒绝、本周和截止日期本机筛选",()=>{
  const {run,scan,request}=setup()
  scan()
  const r=run().rows[0]
  expect(()=>run({...request(r,"done"),evidence:"0".repeat(64)})).toThrow()
  vi.useFakeTimers()
  try{
    run({...request(r,"snooze"),alarm:Date.now()+1000})
    vi.advanceTimersByTime(1100)
    expect(run().rows[0].phase).toBe("待处理")
    expect(naturalQuery("哪些需求已经超过预计完成时间")!({...r,deadline:"2000-01-01"})).toBe(true)
    expect(naturalQuery("本周研发工作")!({...r,last:new Date().toISOString()})).toBe(true)
  }finally{vi.useRealTimers()}
})
