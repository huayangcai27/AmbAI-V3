import fs from "node:fs"
import path from "node:path"
import {randomUUID} from "node:crypto"
import {execFileSync} from "node:child_process"
import {beforeEach,afterEach,it,expect,vi} from "vitest"
import {Store} from "../src/main/store"
import {ensure} from "../src/main/files"
import {modelEvidence} from "../src/main/coreEvidence"
import {KeilIteration} from "../src/main/agentKeilIteration"
import type {Project} from "../src/shared/types"
import {authorizeHardware} from "../src/main/hardwareGrant"
import {setConfirmHandler} from "../src/main/permissions"
import {installRuntime,TaskRuntime,dispatchCore,guardedOperation,inExecution,saveCycle,readEvidence,requireFreshBuild,invalidateBuild} from "../src/main/coreRuntime"

let runtime:TaskRuntime,store:Store,root:string,t:string,p:Project
const exe=path.resolve("out/ambai-core.exe")
if(!fs.existsSync(exe))execFileSync(process.execPath,["scripts/build-core.mjs"])
beforeEach(()=>{
  root=fs.mkdtempSync(path.join(ensure(path.resolve("out/test")),"core49-"))
  fs.writeFileSync(path.join(root,"work.txt"),"before")
  p={active:"app",entry:path.join(root,"project.json"),files:["work.txt"],targets:[],uid:"test",root,token:"t"} as unknown as Project
  t=randomUUID()
  store=new Store(path.join(root,"data"))
  runtime=new TaskRuntime(store,exe,{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()},path.join(root,"locks"))
  installRuntime(runtime)
})
afterEach(()=>{runtime.client.close();store.close();setConfirmHandler(null)})
const start=<T>(body:()=>Promise<T>,id=t,resume=false)=>runtime.begin(id,p,"模拟任务",new AbortController(),resume,body,()=>({action:"complete"}))
const device={device:"fixture",connection:"simulator",configuration:"AC5",download:true,image:"test"}
async function flash(fn=async()=>({ok:true}),identity=device){
  return guardedOperation("keil_flash",{hardware:true,defer:true},async()=>{
    const grant=await authorizeHardware({action:"keil.flash",globalMode:"full"},inExecution()!.controller.signal,true,{},async()=>identity)
    if(!grant.allowed)return {ok:false}
    await dispatchCore()
    return fn()
  })
}
it("实进程授权同一任务多版固件复用、撤销和设备变化失效",async()=>{
  const grant=vi.fn(()=>"task" as const);setConfirmHandler(grant)
  await start(async()=>{
    await flash();await flash(undefined,{...device,image:"new"})
    await guardedOperation("keil_run",{hardware:true,defer:true},async()=>{
      const approval=await authorizeHardware({action:"keil.debug.control",globalMode:"full"},inExecution()!.controller.signal,true,{},
        async()=>({...device,connection:"session-123",download:false}))
      expect(approval.confirmed).toBe(false)
      await dispatchCore()
      return {ok:true}
    })
    expect(grant).toHaveBeenCalledTimes(1)
    await runtime.control(t,"revoke","用户撤销")
    await flash();await flash(undefined,{...device,device:"other"})
    expect(grant).toHaveBeenCalledTimes(3)
  })
  await start(()=>flash())
  expect(grant).toHaveBeenCalledTimes(4)
  const task=await runtime.inspect(t,p)
  expect(task.grants.every(g=>g.revokedAt)).toBe(true)
  expect(task.runs).toHaveLength(2)
})
it("长诊断全文加密保存、按页读取、跨轮和外部编辑拦截",async()=>{
  const log="AC5 detail".repeat(25000)+"秘密尾部"
  let id=""
  await start(async()=>{
    await guardedOperation("keil_build",{build:true},async()=>({ok:true,data:{log}}))
    id=inExecution()!.lastEvidence!
    const page=await readEvidence(id,0)
    expect(page.text.length).toBe(4000)
    expect((await readEvidence(id,page.total-10)).text).toContain("秘密尾部")
    fs.writeFileSync(path.join(root,"work.txt"),"external")
    await expect(readEvidence(id,0)).rejects.toThrow(/现场/)
  })
  const task=await runtime.inspect(t,p)
  expect(runtime.vault.read(task,id).result.data.log).toBe(log)
  const folder=path.join(store.data,"evidence-v1")
  for(const file of fs.readdirSync(folder))expect(fs.readFileSync(path.join(folder,file)).includes(Buffer.from("秘密尾部"))).toBe(false)
  await expect(start(async()=>{},t,true)).rejects.toThrow(/现场/)
  expect((await runtime.check(t,p)).changed).toContain("work.txt")
  await start(async()=>{expect(inExecution()!.previous).toBeUndefined()},t,true)
  await expect(runtime.inspect(t,{...p,uid:"other"})).rejects.toThrow(/其他工程/)
  await expect(runtime.begin(t,{...p,active:"iap"},"换目标",new AbortController(),true,async()=>{},()=>({action:"complete"}))).rejects.toThrow(/目标/)
})
it.each(["agent.apply","keil_build","keil_flash"])("进程死于 %s 派发后，现场隔离，手动核对前不能重放",async tool=>{
  setConfirmHandler(()=>"task")
  let calls=0
  async function crash(){
    calls++
    if(tool==="agent.apply")fs.writeFileSync(path.join(root,"work.txt"),"modified")
    const {pid}=await runtime.client.call<{pid:number}>("ping")
    process.kill(pid)
    await new Promise(r=>setTimeout(r,150))
    return {ok:true}
  }
  await expect(start(()=>tool==="keil_flash"?flash(crash):guardedOperation(tool,{build:tool==="keil_build",write:tool==="agent.apply"},crash))).rejects.toThrow()
  await vi.waitFor(()=>expect(runtime.client.online).toBe(true),{timeout:8000})
  const task=await runtime.inspect(t,p)
  expect(task.status).toBe("interrupted")
  expect(task.operations[0].phase).toBe("unknown")
  expect(task.grants.every(g=>g.revokedAt)).toBe(true)
  await expect(start(crash,t,true)).rejects.toThrow(/未知/)
  expect(calls).toBe(1)
  const check=await runtime.check(t,p)
  if(tool==="agent.apply")expect(check.changed).toContain("work.txt")
  await runtime.reconcile(t,task.operations[0].operationId,"已确认模拟驱动退出",p)
  expect((await runtime.inspect(t,p)).operations[0].phase).toBe("reconciled")
},15000)
it("持久化轮次、重复下载保护和候选状态，纠正不继承旧计划",async()=>{
  const cycle=new KeilIteration()
  cycle.beforeTool("keil_flash",{},false)
  await start(async()=>{await saveCycle(cycle.state())})
  await start(async()=>{
    const resumed=new KeilIteration();resumed.restore(inExecution()!.previous)
    expect(()=>resumed.beforeTool("keil_flash",{},false)).toThrow(/重复/)
    await saveCycle(resumed.state())
  },t,true)
  await start(async()=>{expect(inExecution()!.previous).toBeUndefined()})
})
it.each(["pause","takeover","correct","stop"] as const)("控制 %s 后不会派发下一步",async action=>{
  const send=vi.fn(async()=>true)
  await expect(start(async()=>{
    await runtime.control(t,action,"用户控制")
    await guardedOperation("agent.apply",{write:true},send)
  })).rejects.toThrow()
  expect(send).not.toHaveBeenCalled()
  expect((await runtime.inspect(t,p)).status).not.toBe("running")
})
it("两个写请求竞争一份源码时等待，取消后不遗留写入",async()=>{
  let unlock!:()=>void
  const hold=new Promise<void>(r=>unlock=r)
  const send=vi.fn(async()=>true)
  const first=start(()=>guardedOperation("agent.apply",{write:true},()=>hold))
  await vi.waitFor(async()=>expect((await runtime.inspect(t,p)).operations[0]?.phase).toBe("dispatched"))
  const other=randomUUID()
  const second=start(()=>guardedOperation("agent.apply",{write:true},send),other).catch(e=>e)
  await vi.waitFor(async()=>expect((await runtime.inspect(other,p)).operations[0]?.phase).toBe("preparing"))
  await runtime.control(other,"stop","停止等待")
  unlock();await first;await second
  expect(send).not.toHaveBeenCalled()
})
it("模型回读先脱敏再分页，不泄漏实例及命令行",()=>{
  const raw={data:{log:"C:\\private\\secret\\file.c\nBearer sk-secret",instances:["forbidden"],keil:{state:"idle",path:"host"}}}
  expect(modelEvidence("keil_build",raw)).not.toMatch(/private|secret|forbidden/)
  expect(JSON.parse(modelEvidence("keil_status",raw))).toEqual({state:"idle"})
})
it("回滚使旧构建身份失效",()=>{
  vi.spyOn(store,"lastBuild").mockReturnValue({id:"old"} as any)
  invalidateBuild(p,store)
  expect(()=>requireFreshBuild(p,store,"old")).toThrow(/回滚/)
  expect(()=>requireFreshBuild(p,store,"new")).not.toThrow()
})

