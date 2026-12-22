import { expect, it, vi } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { defaultOptions, type AgentTask, type TaskSummary } from "../src/shared/agent"
import { cacheSummary, cacheText, supplementPrefix, topicPeers } from "../src/ui/agent/taskInsights"
import { AnswerDetail } from "../src/ui/agent/Conversation"

vi.mock("../src/ui/agent/session",()=>({}))
vi.mock("../src/ui/agent/Studio",()=>({}))
vi.mock("../src/ui/agent/Planning",()=>({}))
vi.mock("../src/ui/agent/personal",()=>({personal:()=>({plan:false,effort:"",model:""})}))
vi.mock("../src/ui/store",()=>({get:()=>({})}))
vi.mock("../src/ui/agent/JobPlan",()=>({}))

it("依据默认收起，保留代码和粗体，不执行外部标记",()=>{
  expect(renderToStaticMarkup(<AnswerDetail/>)).toBe("")
  const html=renderToStaticMarkup(<AnswerDetail detail={"**默认** main.c:4\n```c\n<script>\n```"}/>)
  expect(html).toContain("<details class=\"ac-detail\"><summary>查看源码依据</summary>")
  expect(html).toContain("<strong>默认</strong>")
  expect(html).toContain("&lt;script&gt;")
  expect(html).toContain("<pre")
})

const child:TaskSummary={
  id:"job1",title:"读取串口",entry:"App",uid:"a",root:"4660",target:"APP",status:"running",updated:"3",queued:0,
  topicId:"a",topicTitle:"通讯",dispatchedBy:"home"
}
const source:AgentTask={
  ...child,id:"home",dispatchedBy:undefined,options:defaultOptions,queue:[],changes:[],
  messages:[{role:"主助手",text:"读取串口",time:"1",dispatch:child.id}]
}
it("工作台只列同派发来源、话题和工程目标的其他任务，按更新时间排序",()=>{
  const last={...child,id:"job0",updated:"2"}
  const stale=[{root:"4545"},{target:"IAP"},{uid:"b"},{entry:""},{dispatchedBy:"other"},{topicId:"b"},{archived:true}]
  const peers=topicPeers(child,[child,last,...stale.map(x=>({...last,...x})),{...last,id:"new",updated:"4"}])
  expect(peers.map(t=>t.id)).toEqual(["new","job0"])
  expect(topicPeers({...child,topicId:undefined},[last])).toEqual([])
  const global={...child,entry:"",target:"",uid:undefined,root:undefined}
  expect(topicPeers(global,[last,{...global,id:"global2"}]).map(t=>t.id)).toEqual(["global2"])
})
it("补充入口只指向原接待对话仍在执行的派发任务",()=>{
  expect(supplementPrefix(child,source)).toBe("补充「通讯」：")
  expect(supplementPrefix({...child,status:"done"},source)).toBeUndefined()
  expect(supplementPrefix(child,{...source,id:"other"})).toBeUndefined()
  expect(supplementPrefix(child,{...source,root:"4545"})).toBeUndefined()
  expect(supplementPrefix(child,{...source,messages:[{...source.messages[0],topicRevoked:true}]})).toBeUndefined()
})
it("编辑补充要求时保留精确任务 ID，回到另一会话不允许误发，去掉前缀即解绑",async()=>{
  const {change,current,update,send}=await vi.importActual<typeof import("../src/ui/agent/session")>("../src/ui/agent/session")
  const saved=vi.fn()
  vi.stubGlobal("localStorage",{setItem:saved})
  try{
    update({assistant:true,task:source})
    change({text:"补充「通讯」：",supplementFor:child.id})
    change({text:"补充「通讯」：只分析上行"})
    expect(current().draft.supplementFor).toBe(child.id)
    expect(JSON.parse(saved.mock.calls.at(-1)![1]).supplementFor).toBe(child.id)
    update({task:{...source,id:"other",messages:[]}})
    send(false)
    expect(current().error).toContain("原派发任务已不可用")
    change({text:"新的问题"})
    expect(current().draft.supplementFor).toBeUndefined()
  }finally{vi.unstubAllGlobals()}
})
it("缓存只汇总成对的真实回执，零命中与缺失分开",()=>{
  const r={time:"",kind:"请求",title:"",project:"4660",calls:1}
  expect(cacheText(undefined,100)).toBe("未返回")
  expect(cacheText(0,100)).toBe("0（0%）")
  expect(cacheText(100)).toBe("100")
  expect(cacheSummary([{...r,input:100}])).toContain("未知")
  expect(cacheSummary([{...r,input:80,cached:10},{...r,input:20,cached:20},{...r,input:900},{...r,legacy:true}]))
    .toBe("缓存命中 30（30%），按 2 / 3 次有效回执计算")
})
