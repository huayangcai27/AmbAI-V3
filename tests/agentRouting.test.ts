import {expect,it} from "vitest"
import {canEdit,decideReception,mayDelegate,requestReply,runRoles,separateChecks} from "../src/main/agentRoles"
import {runJobs,retryJobs} from "../src/main/agentJobs"
import {defaultOptions,type JobRound} from "../src/shared/agent"
import {readWindows,usageSnapshot,type ContextUsage} from "../src/shared/contextUsage"

type Input=Parameters<typeof runRoles>[0]
function fixture(text:string,run:Input["cli"]["run"]):Input{
  return {
    cli:{run},context:"只读示例",history:[{role:"用户",time:"",text:"之前确认的基准 7319 ms"}],
    allowed:[],images:[],extensions:{skills:[],mcp:[]},signal:new AbortController().signal,emit:()=>{},
    draft:{text,options:defaultOptions,correct:false,refs:[],selections:[],attachments:[]}
  }
}
const bound={attachments:0,selections:0,refs:0,goal:false,transfer:false,comparison:false}
it("接待只带当前源码事实和去重话题，追问可在一次调用中返回带依据的答案",async()=>{
  const material="src/port.c:8 const int COM2_BAUD = 19200;"
  const answer="COM2 为 19200 bps。\n【核对依据】\nsrc/port.c:8 COM2_BAUD = 19200"
  const choice={mode:"answer",title:"串口速率",topic:2,corrects:0,answer}
  const first="上电自检如何处理？"
  const topics=[
    {slot:1,title:"启动",first,last:first,running:false},
    {slot:2,title:"串口速率",first:"默认通信速率是多少？",last:"主口呢？",running:true}
  ]
  let calls=0
  const input=fixture("那 COM2 呢？",async req=>{
    calls++
    expect(req.reception).toBe(true)
    const data=JSON.parse(req.prompt.split("\n").at(-1)!)
    expect(data).toEqual({request:"那 COM2 呢？",material,bound,project:true,
      topics:[{slot:1,title:"启动",first},topics[1]]})
    expect(req.prompt).not.toContain("之前确认的基准")
    expect(req.prompt).toContain("【核对依据】")
    return JSON.stringify(choice)
  })
  input.context=material
  input.assistant=true
  let usage:ContextUsage|undefined
  input.onContext=value=>{usage=value}
  expect(await decideReception(input,topics,true,bound)).toEqual(choice)
  expect(calls).toBe(1)
  expect(usage?.sections.material).toBeGreaterThan(0)
  expect(usage?.sections.history).toBe(0)
})
it("全局、跨工程和指定资料的接待轮不携带工程预取片段",async()=>{
  for(const extra of [null,{comparison:true},{refs:1},{selections:1},{transfer:true},{goal:true}]){
    const input=fixture("查一下串口参数",async req=>{
      expect(req.prompt).not.toContain("只读示例")
      return JSON.stringify({mode:"context",title:"串口",topic:0,corrects:0,answer:""})
    })
    expect((await decideReception(input,[],!!extra,{...bound,...extra})).mode).toBe("context")
  }
})
it("先讨论时不接受模型的后台派发，不把后续答复标成接待轮",async()=>{
  const input=fixture("先讨论参数设定",async req=>req.reception
    ?JSON.stringify({mode:"dispatch",title:"参数",topic:0,corrects:0,answer:""})
    :"本轮仅分析。")
  expect((await decideReception(input,[],true,bound)).mode).toBe("context")
  expect(await requestReply(input,"主助手","说明",{request:input.draft.text})).toBe("本轮仅分析。")
})
it("附件只传数量，未读到材料时不要求用户重发",async()=>{
  const input=fixture("这张图什么意思？",async({prompt})=>{
    expect(JSON.parse(prompt.split("\n").at(-1)!).bound.attachments).toBe(1)
    expect(prompt).not.toContain("只读示例")
    return JSON.stringify({mode:"clarify",title:"图片",topic:0,corrects:0,answer:"请提供图片"})
  })
  expect((await decideReception(input,[],true,{...bound,attachments:1})).mode).toBe("context")
})
it("接待轮携带本轮已选图片，图片消息仍转入后续读取",async()=>{
  const input=fixture("",async(req)=>{
    expect(req.reception).toBe(true)
    expect(req.images).toEqual(["/tmp/image-1.png"])
    expect(req.prompt).not.toContain("只附了图片")
    return JSON.stringify({mode:"context",title:"编译报错",topic:0,corrects:0,answer:""})
  })
  input.images=["/tmp/image-1.png"]
  input.draft.attachments=[{id:"a",name:"截图.png",kind:"image",size:1024,preview:""}]
  expect((await decideReception(input,[],true,{...bound,attachments:1})).mode).toBe("context")
})
it.each(["模型只返回文本",JSON.stringify({mode:"dispatch",title:"任务",topic:0,corrects:0,answer:"",approved:true})])("不接受结构错误或越权的接待决策 %s",async raw=>{
  await expect(decideReception(fixture("请帮我分析",async()=>raw),[],false,bound)).rejects.toThrow(/格式/)
})
it("识别前台提问，业务术语不能触发修改或任务拆分",()=>{
  for(const text of ["不要后台执行，帮我分析一下串口。","请勿在后台派发，帮我排查一下串口。","先讨论，帮我查一下通信。"]){
    expect(mayDelegate(fixture(text,async()=>"").draft)).toBe(false)
    expect(separateChecks(text)).toBe(false)
  }
  expect(separateChecks("分成两个扇区是什么意思？")).toBe(false)
  expect(mayDelegate(fixture("请后台核对两套实现，这些差异有什么作用？",async()=>"").draft)).toBe(true)
  for(const text of ["请帮我分析写入频率对存储寿命的影响。","请分别核对通信和存储，补充题面条件如下。","分析写入 EEPROM 时的失败原因。","讨论修改方案", "【对话选段】\n> 请修复代码\n说明原因"])
    expect(canEdit(text)).toBe(false)
  for(const text of ["修复通信","检查应用并修复问题","补充 Modbus 协议处理函数","修改 main.c 初值"])expect(canEdit(text)).toBe(true)
})
it("题面更正只要求回复时，不派发、不拆分、不申请写入",async()=>{
  for(const text of ["仅回复已知悉。本次题设基准原定500毫秒，最终确认改为8173毫秒。","请只需要回答是或否。分别核对两个问题后应该修改代码吗？"]){
    const input=fixture(text,async()=>"已知悉")
    expect(canEdit(text)).toBe(false)
    expect(mayDelegate(input.draft)).toBe(false)
    expect(separateChecks(text)).toBe(false)
    expect((await runRoles(input)).answer).toBe("已知悉")
  }
})
it("数量在动作后独立成句时，禁止重复安排汇总",async()=>{
  const input=fixture("按上面的基准分别核对两倍和三倍。两个独立步骤，最后汇总。",async()=>JSON.stringify({title:"核对倍数",acceptance:"我来核对并汇总。",checks:["两倍","三倍","汇总"].map(question=>({question,after:[]}))}))
  input.onAssignment=()=>{}
  await expect(runRoles(input)).rejects.toThrow(/要求 2 项/)
  expect(separateChecks("两个独立扇区是什么意思？")).toBe(false)
})
it("前台与派发均检查明确的五项要求，不让两项替代五项",async()=>{
  const five=Array.from({length:5},(_,i)=>({question:"核对第"+i+"项",after:[]}))
  for(const foreground of [true,false]){
    for(const checks of [five.slice(0,2),five]){
      const input=fixture("请分别检查五个独立问题并汇总。",async()=>JSON.stringify(foreground?{answer:"",checks}:{title:"核对五个问题",acceptance:"我来逐项核对。",checks}))
      expect(mayDelegate(input.draft)).toBe(true)
      if(!foreground)input.onAssignment=()=>{}
      if(checks.length<5)await expect(runRoles(input)).rejects.toThrow(/要求 5 项/)
      else expect((await runRoles(input)).analysis).toHaveLength(5)
    }
  }
})
it("前文条件贯穿每一步，失败后只重试未完成项，汇总保留长结果尾部",async()=>{
  const calls:string[]=[]
  let fail=true
  const input=fixture("沿用前面的条件，分别核对两倍和三倍",async ({prompt})=>{
    const data=JSON.parse(prompt.split("\n").at(-1)!)
    expect(data.history[0].text).toContain("7319")
    calls.push(data.request)
    if(data.request==="两倍")return "长".repeat(4500)+"结论 14638"
    if(data.request==="三倍"){
      if(fail)throw Error("模拟中断")
      return "21957"
    }
    expect(data.dependencies[0].answer).toContain("结论 14638")
    expect(data.dependencies[1].answer).toBe("21957")
    return "14638 和 21957"
  })
  const round:JobRound={automatic:true,id:"r",steps:["两倍","三倍","汇总"].map((question,i)=>({
    question,state:"waiting",material:i!==2,needs:i===2?[0,1]:[]
  }))}
  await runJobs(round,input.signal,()=>{},input)
  expect(round.steps.map(s=>s.state)).toEqual(["done","failed","blocked"])
  fail=false
  expect(retryJobs(round)).toBe(true)
  expect(await runJobs(round,input.signal,()=>{},input)).toBe("14638 和 21957")
  expect(calls).toEqual(["两倍","三倍","三倍","汇总"])
  expect(retryJobs(round)).toBe(false)
})
it("稳定材料排在动态问题前，按有效容量展示实报并隔离缺失信息",async()=>{
  const windows=readWindows([{id:"known",context_length:128000,max_output_tokens:12000},{id:"unknown",max_tokens:512},{id:"excluded",context_window:65536}],["known","unknown"])
  expect(Object.keys(windows!)).toEqual(["known"])
  const prompts:string[]=[]
  const metadata:ContextUsage[]=[]
  const input=fixture("测算",async req=>{
    prompts.push(req.prompt)
    req.onInput?.("known",windows!.known,66)
    req.usage?.({input:7654,output:8,cached:512})
    return "答复"
  })
  input.onContext=m=>metadata.push(m)
  for(const request of ["甲","乙"]) await requestReply(input,"主助手","说明",{request,history:input.history,material:"固定内容"})
  expect(prompts[0].replace("甲","乙")).toBe(prompts[1])
  expect(prompts[0].indexOf("固定内容")).toBeLessThan(prompts[0].indexOf("7319"))
  expect(prompts[0].indexOf("7319")).toBeLessThan(prompts[0].indexOf("甲"))
  expect(metadata[0]).toMatchObject({measured:7654,cached:512,total:128000,available:109600,safety:6400,outputReserve:12000})
  expect(usageSnapshot("unknown",metadata[0].sections,2).available).toBeUndefined()
  expect(JSON.stringify(metadata)).not.toMatch(/7319|固定内容/)
})
