import { expect, it } from "vitest"
import { defaultOptions } from "../src/shared/agent"
import { canEdit, runRoles } from "../src/main/agentRoles"
import { checkedCitations, presentAnswer } from "../src/main/agentAnswer"

it("折叠的代码依据只保留在本轮源码行内核对到的数值定位",()=>{
  const files=new Map([["App/bsp/uart.c",new Map([[292,"case 5U:"],[293,"return 38400U;"],[298,"case 7U:"],[299,"return 115200U;"]])]])
  const right="`App/bsp/uart.c` 第292-293行：编码 5 映射至 38400。"
  expect(checkedCitations(right,files)).toBe(right)
  expect(checkedCitations(right.replace("292-293","298-299"),files)).toBe("`App/bsp/uart.c`：编码 5 映射至 38400。")
  expect(checkedCitations("`uart.c:900` 38400 bps",files)).toBe("`uart.c` 38400 bps")
  expect(checkedCitations("uart.c:38400 bps",files)).toBe("uart.c:38400 bps")
  expect(checkedCitations("uart.c：38400",files)).toBe("uart.c：38400")
})

type Input = Parameters<typeof runRoles>[0]
function fixture(text:string,...replies:string[]) {
  const calls:Parameters<Input["cli"]["run"]>[0][]=[]
  const input:Input={
    assistant:true,
    draft:{text,options:defaultOptions,correct:false,refs:[],selections:[],attachments:[]},
    cli:{run:async args=>{calls.push(args);return replies.shift()!}},
    context:"材料甲",history:[{role:"用户",text:"上一轮范围",time:""}],
    sources:{"main.c":"x = 1;"},allowed:["main.c"],images:[],
    extensions:{skills:[],mcp:[]},signal:new AbortController().signal,emit:()=>{}
  }
  return {input,calls}
}

it("工程直接问答一次请求返回短答与依据，保留原话，不给工具权限",async()=>{
  const answer="主通讯口默认 38400 bps，8N1。",detail="init.c 第 15 行将默认值映射为 38400 bps。"
  const {input,calls}=fixture("这个项目的默认通讯波特率是多少",answer+"\r\n【核对依据】\r\n"+detail)
  expect(await runRoles(input)).toEqual({answer,detail})
  expect(calls).toHaveLength(1)
  expect(calls[0].schema).toBeUndefined()
  const data=JSON.parse(calls[0].prompt.split("\n").at(-1)!)
  expect(data).toMatchObject({request:input.draft.text,files:[],brief:{scope:expect.stringContaining("只读"),check:expect.stringContaining("出厂")}})
})

it("源码有双向默认宏时核对两个方向，单向提问不扩展范围",async()=>{
  const {input,calls}=fixture("这个项目的默认波特率是多少","主机口默认 19200 bps。","上行 19200 bps，下行 4800 bps。","下行 4800 bps。")
  input.context="#define UPSTREAM_BAUD_DEFAULT 2\n#define DOWNSTREAM_BAUD_DEFAULT 1"
  expect((await runRoles(input)).answer).toContain("下行 4800")
  expect(calls).toHaveLength(2)
  input.draft.text="下行的默认波特率是多少"
  expect((await runRoles(input)).answer).toEqual("下行 4800 bps。")
  expect(calls).toHaveLength(3)
})

it("同一助手追问共享前缀，材料和新问题逐次重发",async()=>{
  const {input,calls}=fixture("通讯地址是多少","答复甲","答复乙")
  await runRoles(input)
  input.draft.text="出厂值呢"
  input.context="材料乙"
  await runRoles(input)
  const [a,b]=calls.map(c=>c.prompt)
  expect(a.slice(0,a.indexOf("材料甲"))).toEqual(b.slice(0,b.indexOf("材料乙")))
  expect(a.indexOf("上一轮范围")).toBeLessThan(a.indexOf("材料甲"))
  expect(b.indexOf("材料乙")).toBeLessThan(b.indexOf("出厂值呢"))
  expect(b).not.toContain("材料甲")
})

it("仅讨论、询问可行性不得进入写入，即使历史存在授权或模型主动建议修改",async()=>{
  for(const text of ["这个波特率能改成 9600 吗","能不能把通讯波特率改成 9600","可以修改默认值么，先说理由","想问下能否修改上行速率。","先讨论，改成 9600","Can we change the baud rate","如果把波特率改成 9600 会怎样","改成 9600 有什么风险","修改成 9600 是否可行"]){
    expect(canEdit(text,true)).toBe(false)
    const {input,calls}=fixture(text,JSON.stringify({action:"change",plan:"修改",answer:"执行",tool:"permissions"}))
    expect(await runRoles(input)).toEqual({answer:expect.stringContaining("只读")})
    expect(calls).toHaveLength(1)
    expect(JSON.parse(calls[0].prompt.split("\n").at(-1)!).files).toEqual([])
  }
  expect(canEdit("那就改成 9600")).toBe(true)
  expect(canEdit("确认，可以实施")).toBe(true)
  expect(canEdit("补充通讯功能并修改注释")).toBe(true)
})

it("旧渠道的 JSON 只解析答复和文本依据，不采纳附带工具或错误动作",async()=>{
  const ok={answer:"等待核实。",detail:"没有对应的初始化代码。"}
  const {input}=fixture("主口是多少",JSON.stringify({...ok,tool:"permissions"}),JSON.stringify({...ok,action:"change"}))
  expect(await runRoles(input)).toEqual(ok)
  expect(await runRoles(input)).toEqual({answer:expect.stringContaining("只读")})
})

it("保持闲聊、旧答复和明确格式，旧长段落收起且提示末尾风险",async()=>{
  for(const response of ["你好。",JSON.stringify({answer:"你好。",action:"answer",tool:"permissions"})]){
    const {input,calls}=fixture("你好",response)
    expect(await runRoles(input)).toEqual({answer:"你好。"})
    expect(calls).toHaveLength(1)
  }
  const body="采样周期默认 500 ms。\n\n"+"初始化参数。".repeat(32)+"未核实实际烧录版本。"
  const response=presentAnswer(body,"采样周期是多少")
  expect(response.answer).toContain("未核实实际烧录版本")
  expect(response.answer.length).toBeLessThan(60)
  expect(response.detail).toContain("初始化参数")
  expect(presentAnswer(body,"详细解释初始化过程")).toEqual({answer:body})
  expect(presentAnswer(body.replace("\n\n",""),"采样周期是多少").answer).toContain("未核实实际烧录版本")
})

it("结论和依据的同类数值冲突时不强报结果，保留两边原文供核对",()=>{
  const conflict=presentAnswer("采样周期 500 ms。\n【核对依据】\n配置值为 250 毫秒。","周期是多少")
  expect(conflict.answer).toContain("暂时无法确认")
  expect(conflict.detail).toContain("500 ms")
  expect(conflict.detail).toContain("250 毫秒")
  expect(presentAnswer("主口 9600 bit/s。\n【核对依据】\n主口 38400 bps。","默认值").answer).toContain("暂时无法确认")
  expect(presentAnswer("主口 38400 bps。\n【核对依据】\n485.c:18，初值 9600 bps，随后改为 38400 baud。","默认值").answer).toBe("主口 38400 bps。")
})

it("接单、执行共用核对要求，后台保有完整结果",async()=>{
  const raw="待分析。\n\n"+"实际条件。".repeat(55)
  const {input,calls}=fixture("后台分析串口异常",JSON.stringify({title:"核对串口",acceptance:"我来检查。",checks:[]}),raw)
  input.onAssignment=()=>{}
  expect(await runRoles(input)).toEqual({answer:raw})
  expect(calls).toHaveLength(2)
  for(const call of calls)expect(JSON.parse(call.prompt.split("\n").at(-1)!)).toMatchObject({
    request:input.draft.text,brief:{check:expect.stringContaining("触发条件")}
  })
  expect(calls[0].prompt).not.toContain(input.context)
})
