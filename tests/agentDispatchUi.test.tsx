import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { defaultOptions, type AgentMessage, type AgentTask, type TaskSummary } from "../src/shared/agent"
import { change, closePanel, connect, current, previewTask, recheckCache, send, update } from "../src/ui/agent/session"
import { Conversation } from "../src/ui/agent/Conversation"

vi.mock("../src/ui/agent/Studio",()=>({ReadingTools:()=>null}))
vi.mock("../src/ui/agent/Planning",()=>({}))
vi.mock("../src/ui/agent/JobPlan",()=>({}))
vi.mock("../src/ui/agent/session",async importOriginal=>{
  const session=await importOriginal<typeof import("../src/ui/agent/session")>()
  // 服务端渲染也读取本轮快照，避免 Zustand 默认取初始化状态。
  return {...session,useAgent:(select:(s:ReturnType<typeof current>)=>unknown)=>select(session.current())}
})
vi.mock("../src/ui/agent/personal",()=>({
  personal:()=>({model:"",effort:"",plan:false,favorites:[]}),natural:()=>false,personality:()=>undefined,
  usePersonal:(select:(s:{value:{usage:boolean}})=>unknown)=>select({value:{usage}})
}))
vi.mock("../src/ui/store",()=>({
  get:()=>({p:project}),set:()=>{},events:()=>()=>{},
  invoke:async (op:string,request:unknown,token?:string)=>{
    if(op==="agentSend")sent(request,token)
    if(op==="agentTask"||op==="agentSend")return source
    if(op==="agentIndex")return {tasks:[source,...tasks],projects:[]}
    if(op==="handoff")return undefined
    return {}
  }
}))

const initial=current()
const sent=vi.fn()
const scope={uid:"a",entry:"App",root:"4660",active:"APP",token:"a"}
const question:AgentMessage={role:"用户",text:"分析通信",time:"2026-12-19T00:00:00Z",
  receipts:[{time:"",model:"接待模型",source:"个人",input:15,output:7}]}
const evidence:AgentMessage={role:"主助手",text:"已收到回复",evidence:true,time:question.time,
  thinking:{phase:"finished",summary:"已分析需求",ended:"2026-12-19T00:00:01Z",reasoningTokens:5}}
const card:AgentMessage={role:"主助手",text:"正在分析通信",time:question.time,dispatch:"child"}
const child:TaskSummary={...scope,id:"child",dispatchedBy:"home",title:"通信检查",target:"APP",
  status:"running",updated:"1",queued:0,usage:{input:30,output:10,calls:1,missing:0}}
let source:AgentTask, tasks:TaskSummary[], project:typeof scope|undefined, usage:boolean
let notify:(event:{type:"agent"})=>void, disconnect:()=>void
const settle=()=>new Promise<void>(resolve=>setImmediate(resolve))
async function refresh(){
  notify({type:"agent"})
  await settle()
  expect(current().error).toBe("")
}
function html(){
  return renderToStaticMarkup(<Conversation task={current().task!} act={()=>{}} open={()=>{}} reveal={()=>{}}/>)
}
beforeEach(async()=>{
  project=scope
  usage=true
  tasks=[]
  source={...scope,id:"home",target:"APP",title:"项目对话",status:"running",updated:"1",queued:0,
    messages:[question],changes:[],queue:[],options:defaultOptions}
  vi.stubGlobal("localStorage",{getItem:()=>null,setItem:()=>{},removeItem:()=>{}})
  vi.stubGlobal("window",{ambai:{subscribe:(listener:typeof notify)=>{notify=listener;return ()=>{}}}})
  update({...initial,task:undefined,assistant:true,deskHidden:false})
  disconnect=connect()
  await settle()
  change({text:question.text})
  send(false)
  await settle()
  expect(current().task?.id).toBe("home")
  expect(current().deskTabs).toEqual([])
  sent.mockClear()
})
afterEach(()=>{disconnect();vi.unstubAllGlobals()})

it.each(["answer","fact"] as const)("标明缓存来源 %s，重查只带原问题，草稿、引用和目标不丢失",async cacheHit=>{
  const asked={...question,topicId:"port",text:"那 COM2 呢？",receipts:undefined}
  const result:AgentMessage={role:"主助手",time:question.time,text:"9600 bps",detail:"port.c:10",topicId:"port",cacheHit}
  source={...source,status:"done",messages:[asked,result]}
  await refresh()
  const body=html()
  expect(body).toContain("来自项目缓存 · 已核对源码")
  expect(body).toContain("查看源码依据")
  expect(body).toContain('data-agent-action="cache-recheck"')
  expect(body).not.toMatch(/推理|用量未知|接待模型/)
  change({text:"还在编辑的草稿",refs:["App/other.c"],goal:{title:"新目标",checks:[],state:"active"}})
  const draft=current().draft
  recheckCache(result)
  recheckCache(result)
  await settle()
  expect(sent).toHaveBeenCalledTimes(1)
  expect(sent).toHaveBeenCalledWith(expect.objectContaining({
    companion:true,recheck:true,id:"home",text:asked.text,correct:false,refs:[],selections:[],attachments:[]
  }),scope.token)
  expect(sent.mock.calls[0][0]).not.toHaveProperty("goal")
  expect(current().draft).toEqual(draft)
})
it("旧追问、计划模式和已切换的工程不可触发缓存重查",async()=>{
  const result:AgentMessage={role:"主助手",time:"",text:"历史回答",cacheHit:"answer"}
  source={...source,status:"done",messages:[question,result,question]}
  await refresh()
  expect(html()).not.toContain("cache-recheck")
  recheckCache(result)
  source={...source,messages:[question,result]}
  await refresh()
  change({options:{...defaultOptions,review:true}})
  expect(html()).not.toContain("cache-recheck")
  recheckCache(result)
  change({options:defaultOptions})
  project={...scope,active:"IAP"}
  recheckCache(result)
  await settle()
  expect(sent).not.toHaveBeenCalled()
})

it("先显示接待进度，卡片后还有回传，索引晚到时只预览一次",async()=>{
  source={...source,messages:[question,evidence]}
  await refresh()
  expect(html()).toContain("推理 5 Token")
  expect(html()).not.toContain("data-dispatch")
  source={...source,status:"done",messages:[question,evidence,card,{role:"主助手",time:"",reportFor:"child",text:"完成"}]}
  await refresh()
  expect(current().deskTabs).toEqual([])
  tasks=[child]
  await refresh()
  expect(current()).toMatchObject({panel:"desk",deskTabs:["child"],deskActive:"child",task:{id:"home"}})
  expect(html()).toContain('data-dispatch="child"')
  expect(html()).toContain("输入 15 · 输出 7 tokens")
  expect(html()).toContain("消耗 40 tokens")
  usage=false
  expect(html()).not.toMatch(/推理 5 Token|输入 15|40 tokens/)
  previewTask()
  await refresh()
  expect(current().deskActive).toBe("")
  update({deskTabs:[]})
  await refresh()
  expect(current().deskTabs).toEqual([])
})
it("收起工作台后不抢焦点，派发卡仍在原对话",async()=>{
  previewTask()
  closePanel()
  tasks=[child]
  source={...source,messages:[question,evidence,card]}
  await refresh()
  expect(current()).toMatchObject({panel:"",deskActive:"",deskHidden:true})
  expect(html()).toContain('data-dispatch="child"')
})
it("旧任务回传不打断当前接待的进度显示",async()=>{
  source={...source,messages:[question,{...evidence,thinking:{phase:"thinking",summary:"核对要求"}},
    {role:"主助手",time:"",reportFor:"previous",text:"上一项已完成"}]}
  await refresh()
  const view=html()
  expect(view).toContain("核对要求")
  expect(view).toContain("上一项已完成")
  expect(view).not.toContain("ac-status")
})
it("切换到 4545 后忽略正在读取的 4660 会话",async()=>{
  tasks=[child]
  source={...source,messages:[question,evidence,card]}
  notify({type:"agent"})
  project={...scope,uid:"b",token:"b",root:"4545"}
  update({task:{...source,...project,id:"other",messages:[]},key:"other"})
  await settle()
  expect(current()).toMatchObject({deskTabs:[],task:{id:"other",messages:[]}})
})
it.each([{root:"4545"},{target:"IAP"},{dispatchedBy:"other"}])("不显示其他工程、目标或会话的任务 %o",async mismatch=>{
  tasks=[{...child,...mismatch}]
  source={...source,messages:[question,evidence,card]}
  await refresh()
  expect(current().deskTabs).toEqual([])
  expect(html()).not.toContain("data-dispatch")
})
it("全局 A宝 的直接回复不打开预览，新的派发可以打开",async()=>{
  project=undefined
  const global={uid:undefined,root:undefined,entry:"",target:""}
  source={...source,...global,messages:[question,evidence,{role:"主助手",time:"",text:"直接答复"}]}
  await refresh()
  expect(html()).toContain("直接答复")
  expect(current().deskTabs).toEqual([])
  tasks=[{...child,...global}]
  source={...source,messages:[...source.messages,question,evidence,card]}
  await refresh()
  expect(current().deskActive).toBe("child")
})
