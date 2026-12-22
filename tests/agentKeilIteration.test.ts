import { randomUUID } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { AgentService } from "../src/main/agentService"
import { AgentKnowledge } from "../src/main/agentKnowledge"
import { AgentCli } from "../src/main/agentCli"
import { canEdit, keilRequest } from "../src/main/agentRoles"
import { KeilIteration, combinedEdits } from "../src/main/agentKeilIteration"
import { KeilTools } from "../src/main/keilTools"
import { setConfirmHandler } from "../src/main/permissions"
import * as hardware from "../src/main/hardwareGrant"
import * as products from "../src/main/productBuild"
import { failEnvelope, okEnvelope } from "../src/main/keilDriver"
import { delta, Versions } from "../src/main/svn"
import { sha } from "../src/main/files"
import * as verification from "../src/main/agentVerify"
import { defaultOptions, type AgentTask } from "../src/shared/agent"
import type { Build, Project } from "../src/shared/types"
import type { LocalInfo } from "../src/shared/svn"

vi.mock("electron",()=>({app:{getAppPath:()=>process.cwd()}}))
vi.mock("../src/main/modelSession",()=>({
  ModelSession:class {gateway={key:()=>"local",account:()=>undefined}}
}))
const dirs:string[]=[]
afterEach(()=>{
  setConfirmHandler(null)
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) {
    if (path.dirname(dir)===fs.realpathSync.native(os.tmpdir()) && path.basename(dir).startsWith("ambai-cycle-"))
      fs.rmSync(dir,{recursive:true,force:true})
  }
})

function answer(tool="",args:object={},text="核对下一步") {
  return {action:"answer",answer:text,plan:"",tool,args:JSON.stringify(args)}
}
function change(before:number,after:number) {
  return [
    {action:"change",plan:"只调整已授权的 counter，复编。",tool:"",answer:"提出改动",args:"{}"},
    {summary:"修改 counter",patches:[{file:"counter.c",old:"int n = "+before+";",replacement:"int n = "+after+";"}]},
    {approved:true,summary:"已核对本轮范围。"}
  ]
}

// 真实 AgentService → 角色、主进程、候选复核、临时工程写入与检查点。模型、SVN、编译和设备均为软件替身。
function fixture(...replies:unknown[]) {
  const data=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),"ambai-cycle-")))
  dirs.push(data)
  const root=path.join(data,"project")
  fs.mkdirSync(root)
  const file=path.join(root,"counter.c")
  const original="int n = 0;\n"
  fs.writeFileSync(file,original)
  const entry=path.join(root,"test.uvprojx")
  fs.writeFileSync(entry,"<Project/>")
  const p={uid:randomUUID(),root,entry,active:"app",title:"模拟工程",files:["counter.c"],
    targets:[{name:"APP",label:"APP",id:"app",project:"test.uvprojx",backend:"AC5",hooks:[],
      groups:[{name:"Source",files:["counter.c"]}]}]} as unknown as Project
  const db=new Map<string,unknown>([["permissions.mode","auto"]])
  const set=(k:string,v:unknown)=>db.set(k,structuredClone(v))
  const store={
    data, key:()=>p.uid, set, folder:()=>path.join(data,"state"), recover:()=>[], lastBuild:()=>undefined,
    get:(k:string,v:unknown)=>structuredClone(db.get(k)??v),
    saveAgent:(id:string,task:unknown,index:unknown,origin?:{id:string})=>{
      set("agent/task/"+id,task)
      if(origin)set("agent/task/"+origin.id,origin)
      set("agent/index",index)
    }
  }
  const files=()=>[{path:"counter.c",size:fs.statSync(file).size,hash:sha(fs.readFileSync(file))}]
  let saved=files(), head=1, message="初始"
  const info=()=>({head,changes:delta(files(),saved),snapshot:{files:saved,message}} as LocalInfo)
  vi.spyOn(Versions.prototype,"inventory").mockImplementation(async()=>({list:files(),excluded:[]}))
  vi.spyOn(Versions.prototype,"status").mockImplementation(async()=>info())
  vi.spyOn(Versions.prototype,"save").mockImplementation(async(_ticket,description)=>{
    head++;saved=files();message=description
    return info()
  })
  vi.spyOn(AgentKnowledge.prototype,"context").mockResolvedValue({
    text:"counter.c\n"+original,allowed:["counter.c"],sources:{"counter.c":original},revisions:{"counter.c":sha(original)}
  })
  vi.spyOn(AgentKnowledge.prototype,"writable").mockResolvedValue(true)
  vi.spyOn(AgentKnowledge.prototype,"currentSources").mockImplementation(async(_p,revs)=>revs["counter.c"]===sha(fs.readFileSync(file)))
  const verify=vi.spyOn(verification,"verifyAgent").mockResolvedValue({passed:true,summary:"模拟复验通过"})
  const build=vi.spyOn(products,"buildProduct").mockResolvedValue({passed:true,issues:[]} as unknown as Build)
  const prompts:string[]=[]
  const model=vi.spyOn(AgentCli.prototype,"run").mockImplementation(async({prompt})=>{
    prompts.push(prompt)
    if(!replies.length)throw Error("意外的模型请求")
    return JSON.stringify(replies.shift())
  })
  const signals=new Set<AbortSignal>()
  const tools=vi.spyOn(KeilTools.prototype,"execute")
  // 只替换设备证据和编译器。真实工具校验和授权机制仍经过 authorizeHardware，无需枚举本机设备。
  vi.spyOn(hardware,"hardwareAccess").mockImplementation(async(_driver,_store,_worker,project,signal,input,task,details)=>{
    const binding={...hardware.bindingFor(project),connectionId:"simulated"}
    const decision=await hardware.authorizeHardware(input,signal,task,details,async()=>({
      device:"SIM-01",configuration:"test.uvprojx:APP",connection:"simulated",image:sha(fs.readFileSync(file)),
      download:input.action==="keil.flash"||input.action==="keil.enter_debug"
    }))
    return {decision,binding}
  })
  const approved=vi.fn(():boolean|"task"=>"task")
  setConfirmHandler(approved)
  const fake=(data:object,debug=false)=>vi.fn(async(...args:unknown[])=>{
    const signal=args.find((v):v is AbortSignal=>v instanceof AbortSignal)
    if(!signal)throw Error("缺少本轮停止信号")
    signals.add(signal)
    return okEnvelope(data,"read_only",debug?"debugging":"ready")
  })
  const keil={verifyTarget:fake({project:entry,target:"APP",connectionId:"simulated"}),
    flash:fake({downloaded:true}),enterDebug:fake({},true),
    setBreakpoint:fake({breakpoint:{number:1,enabled:true,address:"0x08000040",location:"main"}},true),
    run:fake({},true),waitForStop:fake({pc:"0x08000041",registers:[{name:"PC",value:"0x08000041"}]},true),
    readVariable:fake({value:"37u"},true),exitDebug:fake({})}
  const service=new AgentService({
    base:data,store,worker:{tools:{codex:"",python:""},run:async(op:string)=>{
      if(op!=="inspect")throw Error("不应执行命令")
      return structuredClone(p)
    }},notify:vi.fn(),refreshRecords:vi.fn(),sync:vi.fn(),dirty:async()=>[],keil
  } as unknown as ConstructorParameters<typeof AgentService>[0])
  let id=""
  const stop=()=>service.command(p,"agentAction",{id,action:"stop"})
  const send=async(text:string,isolated=false)=>{
    const task=await service.command(p,"agentSend",{text,correct:false,options:{...defaultOptions,isolated},refs:[],attachments:[],selections:[]}) as AgentTask
    id=task.id
    await vi.waitFor(()=>expect(service.active()).toBe(false),{timeout:5000})
    return service.command(p,"agentTask",{id:task.id}) as Promise<AgentTask>
  }
  return {p,send,stop,tools,keil,approved,signals,verify,model,build,prompts,file,service}
}

describe("A 宝按本轮授权连续执行",()=>{
  it.each(["只读，编译一下","为什么编译失败？","参考\n【对话选段】\n> 进入调试","请不要烧录","先讨论怎么调试","解释编译报错"])("只读或被引用的动作不可执行 %s",text=>{
    expect(keilRequest(text)).toBeUndefined()
  })
  it("编译和断点命令不授予源码修改权限",async()=>{
    expect(canEdit("给 main 添加断点")).toBe(false)
    expect(canEdit("只编译我刚修改的代码")).toBe(false)
    expect(canEdit("仅构建刚优化的程序",true)).toBe(false)
    expect(keilRequest("不修改源码，只编译")).toMatchObject({build:true,hardware:false})
    expect(keilRequest("不改代码，进入调试")).toMatchObject({hardware:true,flash:false})
    expect(keilRequest("启动调试，在 main 下断点读变量")).toMatchObject({hardware:true,flash:false})
    expect(keilRequest("修复并验证，不连接硬件")).toMatchObject({hardware:false,build:true})
    expect(keilRequest("修复编译错误")).toMatchObject({hardware:false,build:true})
    expect(keilRequest("修复验证函数并编译验证")).toMatchObject({hardware:false,build:true})
    const f=fixture(answer("keil_build",{action:"build"}),answer("",{},"构建通过"))
    const task=await f.send("编译一下，不要修改源码")
    expect(task.status).toBe("done")
    expect(task.toolCalls?.map(c=>c.tool)).toEqual(["keil_build"])
    expect(f.build).toHaveBeenCalledTimes(1)
    expect(f.model.mock.calls[0][0].schema).toMatchObject({properties:{args:{type:"string"}},required:expect.arrayContaining(["args"])})
    expect(f.prompts[0]).not.toContain("keil_flash")
    expect(JSON.parse(f.prompts[0].split("\n").at(-1)!).files).toEqual([])
    expect(f.prompts[1]).toContain("toolResults")
    expect(fs.readFileSync(f.file,"utf8")).toBe("int n = 0;\n")
    await f.service.shutdown()
  })
  it("禁止编译时不通过候选应用和副本试编触发构建",async()=>{
    const f=fixture(...change(0,1))
    await f.send("修复 counter.c，不要编译")
    expect(f.verify).not.toHaveBeenCalled()
    expect(f.build).not.toHaveBeenCalled()
    expect(fs.readFileSync(f.file,"utf8")).toBe("int n = 0;\n")
    await f.service.shutdown()
  })
  it.each(["project.write","svn.local"])("项目禁止 %s 时自动应用也不能写入",async action=>{
    const f=fixture(...change(0,1))
    fs.mkdirSync(path.join(f.p.root,".ambai"),{recursive:true})
    fs.writeFileSync(path.join(f.p.root,".ambai","permissions.json"),JSON.stringify({version:1,never:[action]}))
    const task=await f.send("修复 counter.c 并验证")
    expect(task.status).toBe("failed")
    expect(f.verify).not.toHaveBeenCalled()
    expect(fs.readFileSync(f.file,"utf8")).toBe("int n = 0;\n")
    await f.service.shutdown()
  })
  it.each(["project.copy","svn.local","project.build"])("隔离执行先核对原工程 %s 禁令",async action=>{
    const f=fixture(...change(0,1))
    fs.mkdirSync(path.join(f.p.root,".ambai"),{recursive:true})
    fs.writeFileSync(path.join(f.p.root,".ambai","permissions.json"),JSON.stringify({version:1,never:[action]}))
    const task=await f.send("修复 counter.c 并验证",true)
    expect(task.status).toBe("failed")
    expect(task.messages.at(-1)?.text).toContain(action)
    expect(Versions.prototype.save).not.toHaveBeenCalled()
    expect(f.verify).not.toHaveBeenCalled()
    expect(fs.readFileSync(f.file,"utf8")).toBe("int n = 0;\n")
    await f.service.shutdown()
  })
  it("暂停位置与断点不符时不得读值或宣称命中",async()=>{
    const f=fixture(answer("keil_enter_debug"),answer("keil_set_breakpoint",{location:"main"}),
      answer("keil_run",{waitMs:3000}),answer("keil_read_variable",{expression:"n"}))
    f.keil.waitForStop.mockResolvedValueOnce(okEnvelope({pc:"0x08001000",registers:[]},"debug_control","debugging"))
    const task=await f.send("启动调试，在 main 下断点读变量")
    expect(task.status).toBe("failed")
    expect(task.messages.at(-1)?.text).toContain("暂停地址")
    expect(f.keil.readVariable).not.toHaveBeenCalled()
    await f.service.shutdown()
  })
  it("纯编译返回真实诊断给模型，失败时禁止模型直接报告成功或写入",async()=>{
    const f=fixture(answer("keil_build"),answer("",{},"构建失败，未写入文件。"))
    f.build.mockResolvedValueOnce({passed:false,issues:[{file:"counter.c",line:3,column:2,text:"C199 expected expression"}]} as unknown as Build)
    const task=await f.send("编译一下不要改代码")
    expect(task.status).toBe("failed")
    expect(f.prompts[1]).toContain("C199 expected expression")
    expect(f.verify).not.toHaveBeenCalled()
    expect(fs.readFileSync(f.file,"utf8")).toBe("int n = 0;\n")
    await f.service.shutdown()
  })
  it("单纯读取变量不装载调试控制和下载能力",async()=>{
    const f=fixture(answer("keil_read_variable",{expression:"n"}),answer("",{},"读取到 37u"))
    const task=await f.send("读取变量 n")
    expect(task.status).toBe("done")
    expect(f.prompts[0]).not.toContain("keil_enter_debug")
    expect(f.prompts[0]).not.toContain("keil_flash")
    expect(f.prompts[1]).toContain("37u")
    await f.service.shutdown()
  })
  it("工具等待中点击停止会撤销同一信号，后续模型和工具都不会执行",async()=>{
    const f=fixture(answer("keil_enter_debug"),answer("keil_run"))
    let waiting:AbortSignal|undefined
    f.tools.mockImplementationOnce(async(_name,_args,ctx)=>new Promise(resolve=>{
      waiting=ctx.signal
      waiting!.addEventListener("abort",()=>resolve(failEnvelope("CANCELLED","终止")),{once:true})
    }))
    const done=f.send("启动调试")
    await vi.waitFor(()=>expect(waiting?.aborted).toBe(false))
    await f.stop()
    const task=await done
    expect(waiting?.aborted).toBe(true)
    expect(task.status).toBe("stopped")
    expect(task.messages.some(m=>m.text.includes("目标运行状态"))).toBe(true)
    expect(f.model).toHaveBeenCalledTimes(1)
    expect(f.tools).toHaveBeenCalledTimes(1)
    await f.service.shutdown()
  })
  it.each(["目标","源码"])("在下一次调用模型和操作前拦截%s发生变化",async item=>{
    const f=fixture(answer("keil_build",{action:"build"}),...change(0,1))
    f.tools.mockImplementationOnce(async()=>{
      if(item==="目标")f.p.targets[0].name="IAP"
      else fs.writeFileSync(f.file,"int n = 42;\n")
      return okEnvelope({})
    })
    const task=await f.send("修复并编译")
    expect(task.status).toBe("failed")
    expect(f.model).toHaveBeenCalledTimes(1)
    expect(f.tools).toHaveBeenCalledTimes(1)
    expect(fs.readFileSync(f.file,"utf8")).toBe(item==="目标"?"int n = 0;\n":"int n = 42;\n")
    await f.service.shutdown()
  })
  it("编译失败后修复，模拟断点取值，再次修改复编并下载。同一执行共享信号且完成时失效",async()=>{
    const f=fixture(...change(0,1),...change(1,2),answer("keil_flash"),answer("keil_enter_debug"),
      answer("keil_set_breakpoint",{location:"main"}),answer("keil_run",{waitMs:3000}),
      answer("keil_read_variable",{expression:"n"}),answer("keil_exit_debug"),...change(2,3),
      answer("keil_flash"),answer("",{},"已完成第二次模拟下载，未连接实物。"))
    f.verify.mockResolvedValueOnce({passed:false,summary:"构建失败",diagnostics:[{file:"counter.c",line:1,text:"error C102"}]})
    const task=await f.send("修复 counter.c 并验证，烧录后调试变量")
    expect(task.status,task.messages.at(-1)?.text).toBe("done")
    expect(f.verify).toHaveBeenCalledTimes(3)
    expect(f.prompts[3]).toContain("error C102")
    expect(f.prompts[3]).toContain("int n = 1;")
    expect(f.prompts[11]).toContain("37u")
    expect(f.prompts[10]).toContain("停止原因未核实")
    expect(f.prompts[12]).toContain("int n = 2;")
    expect(f.tools.mock.calls.map(c=>c[0])).toEqual(["keil_flash","keil_enter_debug","keil_set_breakpoint","keil_run","keil_read_variable","keil_exit_debug","keil_flash"])
    expect(f.signals.size).toBe(1)
    expect(f.keil.waitForStop).toHaveBeenCalledWith(3000,[...f.signals][0])
    expect(f.keil.flash).toHaveBeenCalledTimes(2)
    expect(f.approved).toHaveBeenCalledWith(expect.objectContaining({action:"keil.flash"}))
    expect(f.approved).toHaveBeenCalledTimes(1)
    expect([...f.signals][0].aborted).toBe(true)
    expect(task.checkpointInfo?.roundIndex).toBe(3)
    expect(fs.readFileSync(f.file,"utf8")).toBe("int n = 3;\n")
    await f.service.shutdown()
  })
  it("独立硬件授权取消后，不进入驱动也不请求下一步",async()=>{
    const f=fixture(answer("keil_enter_debug"),answer("keil_run"))
    f.approved.mockReturnValue(false)
    const task=await f.send("启动调试")
    expect(task.status).toBe("stopped")
    expect(f.approved).toHaveBeenCalledWith(expect.objectContaining({action:"keil.enter_debug"}))
    expect(f.keil.enterDebug).not.toHaveBeenCalled()
    expect(f.model).toHaveBeenCalledTimes(1)
    await f.service.shutdown()
  })
  it.each(["PERMISSION_DENIED","UVSOCK_TIMEOUT","CANCELLED"] as const)("收到 %s 立即终止后续请求",async code=>{
    const f=fixture(answer("keil_enter_debug"),answer("keil_run"))
    f.tools.mockResolvedValueOnce(failEnvelope(code,"模拟终止"))
    const task=await f.send("启动调试")
    expect(task.status).toBe(code==="CANCELLED"?"stopped":"failed")
    expect(f.model).toHaveBeenCalledTimes(1)
    expect(f.tools).toHaveBeenCalledTimes(1)
    await f.service.shutdown()
  })
  it("无进展时停止，不重复烧录、擅自清理或在调试中写入",()=>{
    const cycle=new KeilIteration()
    cycle.beforeTool("keil_flash",{},false)
    expect(()=>cycle.beforeTool("keil_flash",{},false)).toThrow(/重复/)
    expect(()=>cycle.beforeTool("keil_build",{action:"clean"},false)).toThrow(/未要求清理/)
    cycle.recordTool("keil_enter_debug",{},okEnvelope({},"hardware_write","debugging"))
    cycle.recordTool("keil_status",{},okEnvelope({}))
    expect(()=>cycle.beforeChange([])).toThrow(/调试中/)
  })
  it("隔离复编只合并匹配的候选，不使用旧副本继续覆盖",()=>{
    const old=[{file:"a.c",before:"A",after:"B"}]
    expect(combinedEdits(old,[{file:"a.c",before:"B",after:"C"}])).toEqual([{file:"a.c",before:"A",after:"C"}])
    expect(()=>combinedEdits(old,[{file:"a.c",before:"失效",after:"C"}])).toThrow(/不匹配/)
  })
})
