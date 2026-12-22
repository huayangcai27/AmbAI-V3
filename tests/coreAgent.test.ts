import { it, expect, vi, afterEach } from "vitest"
import path from "node:path"
import fs from "node:fs"
import { execFileSync } from "node:child_process"
import {AgentService} from "../src/main/agentService"
import {AgentCli} from "../src/main/agentCli"
import {TaskRuntime,installRuntime} from "../src/main/coreRuntime"
import {Store} from "../src/main/store"
import {defaultOptions,type AgentTask} from "../src/shared/agent"
vi.mock("electron",()=>({app:{getAppPath:()=>process.cwd()},shell:{},safeStorage:{},powerMonitor:{getSystemIdleTime:()=>100}}))
vi.mock("../src/main/modelSession",()=>({ModelSession:class{gateway={key:()=>"local",account:()=>undefined}}}))
const exe=path.resolve("out/ambai-core.exe")
if(!fs.existsSync(exe))execFileSync(process.execPath,["scripts/build-core.mjs"])
let svc:AgentService,rt:TaskRuntime,store:Store
afterEach(async()=>{await svc?.shutdown();rt?.client.close();store?.close();vi.restoreAllMocks()})
function fixture(){
  fs.mkdirSync("out/test",{recursive:true})
  const dir=fs.mkdtempSync(path.resolve("out/test/qa49-agent-"))
  store=new Store(dir)
  rt=new TaskRuntime(store,exe,{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()},path.join(dir,"locks"))
  installRuntime(rt)
  svc=new AgentService({store,base:process.cwd(),worker:{tools:{codex:"",python:""}},notify:vi.fn()} as unknown as ConstructorParameters<typeof AgentService>[0])
  const send=(text:string)=>svc.command(undefined,"agentSend",{text,companion:true,options:defaultOptions,refs:[],attachments:[],selections:[],correct:false}) as Promise<AgentTask>
  return send
}
it.each(["pause","takeover","correct"] as const)("真实任务调度 %s 后以纠正目标接替旧执行，不复用旧计划",async action=>{
  const send=fixture()
  let release!:(s:string)=>void
  const waiting=new Promise<string>(r=>release=r)
  const model=vi.spyOn(AgentCli.prototype,"run").mockRejectedValue(Error("模拟模型不允许下一步")).mockImplementationOnce(async()=>waiting)
  const {id}=await send("帮我梳理原方案")
  await vi.waitFor(()=>expect(model).toHaveBeenCalled(),{timeout:5000})
  const change=()=>svc.takeControl(undefined,id,"correct","/mdk_guide keil_build")
  if(action==="correct")await change()
  else await svc.takeControl(undefined,id,action)
  release(JSON.stringify({mode:"context",title:"旧目标",topic:0,corrects:0,answer:""}))
  await vi.waitFor(()=>expect(svc.active()).toBe(false),{timeout:5000})
  if(action!=="correct"){
    expect(svc.canResume(id)).toBe(true)
    await change()
    await vi.waitFor(()=>expect(svc.active()).toBe(false),{timeout:5000})
  }
  const task=await rt.inspect(id)
  expect(task.runs).toHaveLength(2)
  expect(task.goal).toBe("/mdk_guide keil_build")
  expect(task.status).toBe("completed")
  expect(model).toHaveBeenCalledTimes(1)
},15000)
