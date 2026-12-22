import {randomUUID} from "node:crypto"
import {afterEach,expect,it,vi} from "vitest"
import {AgentService} from "../src/main/agentService"
import {AgentCli} from "../src/main/agentCli"
import {AgentKnowledge} from "../src/main/agentKnowledge"
import {defaultOptions,type AgentTask} from "../src/shared/agent"
import type {Project} from "../src/shared/types"

vi.mock("electron",()=>({app:{getAppPath:()=>process.cwd()}}))
vi.mock("../src/main/modelSession",()=>({
  ModelSession:class {gateway={key:()=>"local",account:()=>undefined}}
}))
afterEach(()=>vi.restoreAllMocks())

type Request={request:string;topics:{slot:number;title:string;first:string;last:string}[]}
type Mode="dispatch"|"answer"|"aside"|"context"|"clarify"
function decision(mode:Mode,topic=0,title="串口通讯",corrects=0,answer=""){
  return {mode,topic,title,corrects,answer}
}
const dispatch=decision("dispatch")
const follow=decision("dispatch",1)
const aside=decision("aside",0,"单位换算",0,"224 KiB")

// 只替换持久层、工程读取和模型传输，实际走主进程派发、队列、回传与重启恢复。
function fixture(project=false){
  const p=project?{uid:randomUUID(),entry:"memory-entry",root:"memory-root",active:"app"} as Project:undefined
  const db=new Map<string,unknown>()
  let handed:Map<string,unknown>|undefined
  const set=(k:string,v:unknown)=>db.set(k,structuredClone(v))
  const store={
    data:"memory",key:(p:Project)=>p.uid,set,
    get:(k:string,v:unknown)=>structuredClone(db.get(k)??v),
    saveAgent:(id:string,task:unknown,index:unknown,origin?:{id:string})=>{
      set("agent/task/"+id,task)
      if(origin)set("agent/task/"+origin.id,origin)
      set("agent/index",index)
      if(origin&&!handed)handed=structuredClone(db)
    }
  }
  let revision="v1"
  vi.spyOn(AgentKnowledge.prototype,"previewFacts").mockResolvedValue(undefined)
  vi.spyOn(AgentKnowledge.prototype,"currentFacts").mockImplementation(async(_p,facts)=>facts.revisions.source===revision)
  vi.spyOn(AgentKnowledge.prototype,"context").mockImplementation(async()=>({
    text:"当前资料"+revision,allowed:[],revisions:{source:revision}
  }))
  vi.spyOn(AgentKnowledge.prototype,"currentSources").mockImplementation(async(_p,files)=>files.source===revision)
  const create=()=>new AgentService({
    base:"memory",store,worker:{tools:{codex:"",python:""},run:async(op:string)=>{
      if(op!=="inspect")throw Error("未预计的工程操作")
      return {...p,targets:[{id:"app"}]}
    }},notify:vi.fn()
  } as unknown as ConstructorParameters<typeof AgentService>[0])
  let service=create()
  let id:string|undefined
  const prompts:string[]=[]
  const requests:Request[]=[]
  const decisions:(ReturnType<typeof decision>|null)[]=[]
  let resolve:((text:string)=>void)|undefined
  let resolveRoute:((text:string)=>void)|undefined
  const answers:(string|null)[]=[]
  const run=vi.spyOn(AgentCli.prototype,"run").mockImplementation(async({prompt,signal})=>{
    if(prompt.includes("接待决策")){
      requests.push(JSON.parse(prompt.split("\n").at(-1)!))
      const route=decisions.shift()
      if(route===null)return new Promise<string>(done=>{
        resolveRoute=done
        // 模拟不理会停止请求、仍然给出有效派发指令的模型。
        signal.addEventListener("abort",()=>done(JSON.stringify(dispatch)),{once:true})
      })
      if(!route)throw Error("未预计的接待决策")
      return JSON.stringify(route)
    }
    if(prompt.includes("现在只负责接单"))return JSON.stringify({title:"核对串口参数",acceptance:"我来核对串口参数。",checks:[]})
    prompts.push(prompt)
    const answer=answers.shift()
    if(answer===null)return new Promise<string>(done=>{
      resolve=done
      signal.addEventListener("abort",()=>done("已失效的旧结果"),{once:true})
    })
    if(!answer)throw Error("未预计的模型请求")
    return answer
  })
  const submit=async(text:string,supplementFor?:string)=>{
    const task=await service.command(p,"agentSend",{id,text,companion:true,supplementFor,
      options:defaultOptions,refs:[],attachments:[],selections:[],correct:false}) as AgentTask
    id=task.id
    return task
  }
  const read=()=>service.command(p,"agentTask",{id}) as Promise<AgentTask>
  const start=(text:string,route:ReturnType<typeof decision>|null)=>{
    decisions.push(route)
    return submit(text)
  }
  const send=async(text:string,route:ReturnType<typeof decision>)=>{
    const previous=id?(await read()).messages.findLast(m=>m.dispatch)?.dispatch:undefined
    const task=await start(text,route)
    expect(task.status).toBe("running")
    return vi.waitFor(async()=>{
      const current=await read()
      const card=current.messages.findLast(m=>m.dispatch)?.dispatch
      if(card!==previous)return card
      expect(current.status).not.toBe("running")
      return undefined
    })
  }
  const idle=async()=>{
    await vi.waitFor(()=>expect(service.active()).toBe(false))
    return read()
  }
  return {answers,prompts,requests,start,send,supplement:submit,read,idle,run,
    stop:()=>service.command(p,"agentAction",{id,action:"stop"}),
    waiting:()=>vi.waitFor(()=>expect(resolveRoute||resolve).toBeDefined()),
    routeWaiting:()=>vi.waitFor(()=>expect(resolveRoute).toBeDefined()),
    finishRoute:(route:ReturnType<typeof decision>)=>resolveRoute!(JSON.stringify(route)),
    finish:(reply:string)=>resolve!(reply),change:()=>{revision="v2"},
    revoke:()=>set("agent/permissions/"+p!.uid,1),
    restart:async()=>{await service.shutdown();service=create()},
    restoreHandoff:async()=>{
      await service.shutdown()
      if(!handed)throw Error("未记录交接")
      db.clear()
      for(const [k,v] of handed)set(k,v)
      service=create()
    },
    shutdown:()=>service.shutdown()}
}

function preview(){
  return vi.mocked(AgentKnowledge.prototype.previewFacts).mockResolvedValue({
    allowed:[],cached:true,scopeFingerprint:"config",revisions:{source:"v1"},
    text:"serial.c\n7 | const int baud = 19200;",
    citedLines:new Map([["serial.c",new Map([[7,"const int baud = 19200;"]])]])
  })
}
const inline=decision("answer",0,"串口",0,"默认 19200 bps。\n【核对依据】\nserial.c:7 baud = 19200")

it("接待一次返回工程事实，问候不携带资料，同话题追问不会沿用已过期的数值",async()=>{
  const f=fixture(true)
  const inspect=preview()
  await f.send("默认通讯波特率是多少？",inline)
  const t=await f.idle()
  expect(t.status).toBe("done")
  expect(f.run).toHaveBeenCalledTimes(1)
  expect(t.messages.find(m=>m.detail)).toMatchObject({text:"默认 19200 bps。",detail:expect.stringContaining("serial.c:7")})
  expect(f.run.mock.calls[0][0].prompt).toContain("const int baud = 19200")
  expect(f.run.mock.calls[0][0].reception).toBe(true)
  await f.send("17 加 26 等于几？",aside)
  await f.idle()
  expect(inspect).toHaveBeenCalledTimes(1)
  expect(f.run.mock.calls[1][0].prompt).not.toContain("19200")
  f.change()
  f.answers.push("已依据新版核对。")
  await f.send("那校验位呢？",decision("context",1))
  await f.idle()
  expect(f.prompts[0]).not.toContain("19200")
  await f.shutdown()
})

it.each(["change","revoke"] as const)("接待期间发生 %s，拒绝过期的直答",async action=>{
  const f=fixture(true)
  preview()
  await f.start("波特率是多少？",null)
  await f.routeWaiting()
  f[action]()
  f.finishRoute(inline)
  const t=await f.idle()
  expect(t.status).toBe("failed")
  expect(t.messages.some(m=>m.text.includes("19200"))).toBe(false)
  await f.shutdown()
})

it("明确要求不读工程时，模型要求继续查证也不会发送源码",async()=>{
  const f=fixture(true)
  const inspect=preview()
  await f.send("不要读工程，只解释波特率",decision("answer",0,"概念",0,"符号传输速率。"))
  expect((await f.idle()).status).toBe("done")
  await f.send("不要读工程，波特率怎么选？",decision("context"))
  expect((await f.idle()).status).toBe("failed")
  expect(inspect).not.toHaveBeenCalled()
  expect(AgentKnowledge.prototype.context).not.toHaveBeenCalled()
  await f.shutdown()
})

it("工程直答缺少核对依据时回到完整检索",async()=>{
  const f=fixture(true)
  preview()
  f.answers.push("核对后再回答。")
  await f.send("默认通讯波特率是多少？",{...inline,answer:"未查证 38400"})
  const t=await f.idle()
  expect(f.run).toHaveBeenCalledTimes(2)
  expect(t.messages.some(m=>m.text.includes("未查证 38400"))).toBe(false)
  expect(f.prompts[0]).toContain("当前资料v1")
  await f.shutdown()
})

function addressPreview(){
  const lines=new Map([[1,"static void params_load_defaults(void)"],[2,"{"],[3,"Param.md_addr = 21;"],[4,"}"]])
  return vi.mocked(AgentKnowledge.prototype.previewFacts).mockResolvedValue({
    allowed:[],cached:true,scopeFingerprint:"config",revisions:{source:"v1","serial.c":"v1"},
    text:"serial.c\n1 | static void params_load_defaults(void)\n2 | {\n3 | Param.md_addr = 21;\n4 | }",
    citedLines:new Map([["serial.c",lines]])
  })
}
const station=decision("answer",0,"地址",0,"出厂默认站号为 21。\n【核对依据】\nserial.c:3 Param.md_addr = 21;")
it("持久化核实结果，同问和改写在模型调用前结束，明确更正后重新求证",async()=>{
  const f=fixture(true)
  addressPreview()
  await f.send("默认站号是多少？",station)
  expect((await f.idle()).status).toBe("done")
  await f.restart()
  await f.start("默认站号是多少？",station)
  const t=await f.idle()
  expect(t.messages.at(-1)?.cacheHit).toBe("answer")
  expect(t.messages.findLast(m=>m.role==="用户")?.receipts).toBeUndefined()
  await f.start("默认从站地址是多少？",station)
  expect((await f.idle()).messages.at(-1)?.cacheHit).toBe("fact")
  expect(f.run).toHaveBeenCalledTimes(1)
  await f.start("更正，检查一下站号",station)
  await f.idle()
  await f.start("默认站号是多少？",station)
  expect((await f.idle()).messages.at(-1)?.cacheHit).toBeUndefined()
  expect(f.run).toHaveBeenCalledTimes(3)
  await f.shutdown()
})

it("回答与可证明数值不符时不把模型结论存入缓存",async()=>{
  const f=fixture(true)
  addressPreview()
  await f.send("默认站号是多少？",{...station,answer:"站号 45。\n【核对依据】\nserial.c:3 Param.md_addr = 21;"})
  await f.idle()
  await f.send("默认站号是多少？",station)
  expect((await f.idle()).messages.at(-1)?.cacheHit).toBeUndefined()
  expect(f.run).toHaveBeenCalledTimes(2)
  await f.shutdown()
})

it("交接已落库但接待未收尾时断电，重启后只保留子任务恢复入口",async()=>{
  const f=fixture()
  f.answers.push("已经完成")
  const child=await f.send("检查电源",dispatch)
  await f.idle()
  const calls=f.run.mock.calls.length
  await f.restoreHandoff()
  const parent=await f.read()
  expect(parent.status).toBe("done")
  expect(parent.messages.filter(m=>m.dispatch)).toMatchObject([{dispatch:child}])
  expect(f.run).toHaveBeenCalledTimes(calls)
  await f.shutdown()
})

it("禁止派发的更正只在前台处理，不能重启运行中的子任务",async()=>{
  const f=fixture()
  f.answers.push(null,"仅在这里回答")
  const child=await f.send("核对通信",dispatch)
  await f.waiting()
  await f.send("不要后台执行，只在这里更正上次的串口要求",decision("dispatch",1,"通信",1))
  const current=await f.read()
  expect(current.messages.filter(m=>m.dispatch)).toMatchObject([{dispatch:child}])
  expect(current.messages.at(-1)?.text).toBe("仅在这里回答")
  expect(f.run.mock.calls.find(([input])=>input.prompt.includes("本轮只读，直接解答"))?.[0].signal.aborted).toBe(false)
  f.finish("旧结果")
  const done=await f.idle()
  expect(JSON.stringify(done.messages)).not.toContain("旧结果")
  await f.shutdown()
})

it("同一话题两次独立派发，中间插话，重启后只回传各自结果一次",async()=>{
  const f=fixture()
  f.answers.push("串口旧结论","串口新结论")
  const first=await f.send("帮我分析串口异常",dispatch)
  await f.idle()
  await f.send("0x38000 等于多少 KB？",aside)
  await f.idle()
  await f.restart()
  const second=await f.send("帮我检查串口波特率",follow)
  expect(first).toBeTruthy()
  expect(second).toBeTruthy()
  expect(second).not.toBe(first)
  await f.idle()
  const count=f.run.mock.calls.length
  await f.restart()
  const {messages}=await f.read()
  const cards=messages.filter(m=>m.dispatch)
  expect(cards[0].topicId).toBeTruthy()
  expect(cards[1].topicId).toBe(cards[0].topicId)
  expect(messages.filter(m=>m.reportFor).map(m=>[m.reportFor,m.text])).toEqual([[first,"串口旧结论"],[second,"串口新结论"]])
  expect(f.requests.at(-1)?.topics).toHaveLength(1)
  expect(f.prompts[1]).toContain("串口旧结论")
  expect(f.prompts[1]).not.toContain("224 KiB")
  expect(f.run.mock.calls).toHaveLength(count)
  await f.shutdown()
})

it("同题三个请求排队等待前项完成，插话不会阻塞接待对话或进入后项上下文",async()=>{
  const f=fixture()
  f.answers.push(null,"复核后的串口结论","校验方式结论")
  const first=await f.send("帮我分析串口异常",dispatch)
  await f.waiting()
  const second=await f.send("帮我检查串口波特率",follow)
  const third=await f.send("帮我分析串口校验方式",follow)
  expect(third).toBeTruthy()
  expect(third).not.toBe(second)
  expect(second).toBeTruthy()
  expect(second).not.toBe(first)
  await f.send("0x38000 等于多少 KB？",aside)
  await vi.waitFor(async()=>expect((await f.read()).messages.some(m=>m.text==="224 KiB")).toBe(true))
  expect(f.prompts).toHaveLength(1)
  f.finish("待复核的串口结论")
  const {messages}=await f.idle()
  expect(messages.filter(m=>m.reportFor).map(m=>[m.reportFor,m.text])).toEqual([
    [first,"待复核的串口结论"],[second,"复核后的串口结论"],[third,"校验方式结论"]
  ])
  expect(f.prompts[1]).toContain("待复核的串口结论")
  expect(f.prompts[1]).not.toContain("224 KiB")
  expect(f.prompts[2]).toContain("待复核的串口结论")
  expect(f.prompts[2]).toContain("复核后的串口结论")
  expect(f.prompts[2]).not.toContain("224 KiB")
  await f.shutdown()
})

it("更正的决策还在等待时收到旧结果，归位后仍排除旧结果",async()=>{
  const f=fixture()
  f.answers.push(null,"最新结论")
  const id=await f.send("核对通信参数",dispatch)
  await f.waiting()
  await f.start("更正，我问的是上行",null)
  await f.routeWaiting()
  f.finish("本次需要剔除的结论")
  await vi.waitFor(async()=>expect((await f.read()).messages.some(m=>m.reportFor===id)).toBe(true))
  f.finishRoute(decision("context",1,"通信",1))
  const {messages}=await f.idle()
  expect(messages.find(m=>m.reportFor===id)?.topicRevoked).toBe(true)
  expect(f.prompts.at(-1)).not.toContain("本次需要剔除的结论")
  expect(messages.at(-1)?.text).toBe("最新结论")
  await f.shutdown()
})

it("跨主题纠正停止错派任务，后续只承接原目标的有效结果",async()=>{
  const f=fixture()
  f.answers.push(null,"重新核对温度","已继续")
  await f.send("温度采样周期是多少？",decision("answer",0,"温度采样",0,"已核对温度采样"))
  await f.idle()
  const task=await f.send("帮我分析串口波特率",dispatch)
  await f.waiting()
  await f.send("我说的是温度采样，不是波特率",decision("context",2,"温度采样",1))
  expect(f.requests.at(-1)?.topics.map(t=>[t.slot,t.title])).toEqual([[1,"串口通讯"],[2,"温度采样"]])
  await f.idle()
  await f.send("继续",decision("context",1,"温度采样"))
  const {messages}=await f.idle()
  const users=messages.filter(m=>m.role==="用户")
  expect(users[1].topicRevoked).toBe(true)
  expect(users[2]).toMatchObject({topicId:users[0].topicId,topicCorrects:users[1].topicId})
  expect(users[3].topicId).toBe(users[0].topicId)
  expect(messages.find(m=>m.reportFor===task)).toMatchObject({transient:true,topicRevoked:true})
  expect(f.prompts.at(-1)).toContain("已核对温度采样")
  expect(f.prompts.at(-1)).toContain("重新核对温度")
  expect(f.prompts.at(-1)).not.toMatch(/帮我分析串口波特率|已失效的旧结果/)
  await f.shutdown()
})

it("闲置接待对话通过编号精确补充执行中任务，丢弃被中断的结果",async()=>{
  const f=fixture()
  f.answers.push(null,"补充后结论")
  const task=await f.send("帮我分析串口异常",dispatch)
  await f.waiting()
  const text="补充「串口通讯」：只看上行"
  await expect(f.supplement(text,randomUUID())).rejects.toThrow("执行中任务")
  await expect(f.supplement("补充「温度采样」：只看上行",task)).rejects.toThrow("执行中任务")
  await f.supplement(text,task)
  const {messages}=await f.idle()
  expect(f.requests).toHaveLength(1)
  expect(messages.filter(m=>m.dispatch)).toHaveLength(1)
  expect(messages.filter(m=>m.reportFor)).toMatchObject([{reportFor:task,text:"补充后结论"}])
  expect(f.prompts.at(-1)).toContain("只看上行")
  expect(f.prompts.at(-1)).toContain("帮我分析串口异常")
  await expect(f.supplement(text,task)).rejects.toThrow("执行中任务")
  await f.shutdown()
})

it("排队期间前项被补充，后项等待同编号接替执行并使用最新回传",async()=>{
  const f=fixture()
  f.answers.push(null,"只核对上行的结果","上行波特率复核")
  const first=await f.send("帮我分析串口异常",dispatch)
  await f.waiting()
  const second=await f.send("帮我检查串口波特率",follow)
  await f.supplement("补充「串口通讯」：只看上行",first)
  const {messages}=await f.idle()
  expect(messages.filter(m=>m.reportFor).map(m=>[m.reportFor,m.text])).toEqual([
    [first,"只核对上行的结果"],[second,"上行波特率复核"]
  ])
  expect(f.prompts.at(-1)).toContain("只核对上行的结果")
  await f.shutdown()
})

it("补充重启前项不会让第三次派发越过已排队的第二项",async()=>{
  const f=fixture()
  f.answers.push(null,null,"第二个回复","第三个回复")
  const first=await f.send("帮我分析串口异常",dispatch)
  await f.waiting()
  const second=await f.send("帮我检查串口波特率",follow)
  await f.supplement("补充「串口通讯」：只看上行",first)
  await vi.waitFor(()=>expect(f.prompts).toHaveLength(2))
  const third=await f.send("帮我分析串口校验方式",follow)
  f.finish("第一个回复")
  const {messages}=await f.idle()
  expect(messages.filter(m=>m.reportFor).map(m=>m.reportFor)).toEqual([first,second,third])
  expect(f.prompts.at(-1)).toContain("第二个回复")
  await f.shutdown()
})

it("来源变化时重新取证并剔除旧结论",async()=>{
  const f=fixture(true)
  f.answers.push("串口旧结论","最新结论")
  await f.send("串口波特率是多少？",decision("context"))
  await f.idle()
  f.change()
  await f.send("串口的校验位呢？",decision("context",1))
  const task=await f.idle()
  expect(task.status,JSON.stringify(task.messages)).toBe("done")
  expect(f.prompts[1]).toContain("当前资料v2")
  expect(f.prompts[1]).not.toContain("串口旧结论")
  await f.shutdown()
})

it("执行中资料授权被撤销，不向接待对话回传模型正文",async()=>{
  const f=fixture(true)
  f.answers.push(null)
  const task=await f.send("帮我分析串口异常",dispatch)
  await f.waiting()
  f.revoke()
  f.finish("不可见内容")
  const {messages}=await f.idle()
  expect(messages.filter(m=>m.reportFor)).toMatchObject([{reportFor:task,transient:true,text:expect.stringContaining("授权")}])
  expect(JSON.stringify(messages)).not.toContain("不可见内容")
  await f.shutdown()
})

it("关闭并重启保留中断记录，不自行重跑未完成的派发或回传中断正文",async()=>{
  const f=fixture()
  f.answers.push(null)
  const task=await f.send("帮我分析串口异常",dispatch)
  await f.waiting()
  const before=f.run.mock.calls.length
  await f.restart()
  const {messages}=await f.idle()
  expect(messages.filter(m=>m.dispatch)).toMatchObject([{dispatch:task}])
  expect(messages.filter(m=>m.reportFor)).toHaveLength(0)
  expect(f.run.mock.calls).toHaveLength(before)
  await f.shutdown()
})

it("同一句话按模型判断直答或派发，按序号回到较早话题，不混入同词的另一项工作",async()=>{
  const f=fixture()
  const text="帮我分析串口异常"
  const direct=decision("answer",0,"串口术语",0,"指串口收发出现异常。")
  expect(await f.send(text,direct)).toBeUndefined()
  expect(f.run).toHaveBeenCalledTimes(1)
  expect((await f.read()).messages).toContainEqual(expect.objectContaining({role:"主助手",text:direct.answer}))
  f.answers.push("核对了线路连接","上一句的通俗说明")
  const task=await f.send(text,dispatch)
  expect(task).toBeTruthy()
  await f.idle()
  expect(f.prompts[0]).not.toContain(direct.answer)
  await f.send("最早那句用大白话怎么说？",decision("context",2,"串口术语"))
  const {messages}=await f.idle()
  const users=messages.filter(m=>m.role==="用户")
  expect(users[0].topicId).toBeTruthy()
  expect(users[1].topicId).not.toBe(users[0].topicId)
  expect(users[2].topicId).toBe(users[0].topicId)
  expect(f.requests.map(r=>r.request)).toEqual([text,text,users[2].text])
  expect(f.requests[2].topics.map(t=>[t.slot,t.title])).toEqual([[1,"串口通讯"],[2,"串口术语"]])
  expect(f.prompts[1]).toContain(direct.answer)
  expect(f.prompts[1]).not.toContain("核对了线路连接")
  await f.shutdown()
})

it.each([decision("dispatch",2),decision("dispatch",1,"串口通讯",2)])(
  "拒绝模型指定的目录外话题或纠错编号，不靠关键词另行派发 %o",async route=>{
    const f=fixture()
    await f.send("串口是什么？",decision("answer",0,"串口通讯",0,"一种通信接口。"))
    await f.send("帮我分析串口异常",route)
    const {status,messages}=await f.idle()
    expect(f.requests[1].topics.map(t=>t.slot)).toEqual([1])
    expect(status).toBe("failed")
    expect(messages.some(m=>m.dispatch||m.topicRevoked)).toBe(false)
    expect(f.run).toHaveBeenCalledTimes(2)
    await f.shutdown()
  })

it("接待决策进行中停止，即使接口迟到返回有效派发也不创建任务",async()=>{
  const f=fixture()
  const initial=await f.start("帮我分析串口异常",null)
  expect(initial.status).toBe("running")
  await f.waiting()
  await f.stop()
  const {status,messages}=await f.idle()
  expect(status).toBe("stopped")
  expect(messages.some(m=>m.dispatch||m.reportFor)).toBe(false)
  expect(f.run).toHaveBeenCalledTimes(1)
  expect(f.run.mock.calls[0][0].signal.aborted).toBe(true)
  await f.shutdown()
})

it("接待决策期间撤销资料授权，旧决策不能启动工程任务或取证",async()=>{
  const f=fixture(true)
  await f.start("帮我分析串口异常",null)
  await f.waiting()
  f.revoke()
  f.finishRoute(dispatch)
  const {messages,status}=await f.idle()
  expect(status).toBe("failed")
  expect(messages.some(m=>m.dispatch||m.reportFor)).toBe(false)
  expect(AgentKnowledge.prototype.context).not.toHaveBeenCalled()
  expect(f.run).toHaveBeenCalledTimes(1)
  await f.shutdown()
})

it("接待模型给出的修改标题不能为只读问题授予编辑权",async()=>{
  const f=fixture(true)
  f.answers.push("主串口波特率为 38400。")
  await f.send("串口波特率是多少？",decision("context",0,"直接修改串口波特率"))
  const task=await f.idle()
  expect(task.status).toBe("done")
  expect(task.plan).toBeUndefined()
  expect(task.changes).toEqual([])
  expect(vi.mocked(AgentKnowledge.prototype.context).mock.calls.map(([,arg])=>arg.edit)).toEqual([false])
  const reception=f.run.mock.calls[0][0]
  expect(reception.root).toBeUndefined()
  expect(reception.prompt).not.toContain("当前资料")
  expect(f.prompts[0]).toContain("当前资料v1")
  await f.shutdown()
})
