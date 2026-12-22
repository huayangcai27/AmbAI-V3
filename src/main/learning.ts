import { randomUUID } from "node:crypto"
import { z } from "zod"
import type { Store } from "./store"
import { inWindow, type LearningView, type LearningBatch } from "../shared/learning"
import { sha } from "./files"
import type { ModelUsage } from "../shared/agent"

const time=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const request=z.discriminatedUnion("action",[
  z.strictObject({action:z.literal("review"),id:z.string().max(100),dismiss:z.boolean()}),
  z.strictObject({action:z.literal("save"),plan:z.strictObject({
    reportId:z.string().trim().min(1).max(200).optional(),
    enabled:z.boolean(),start:time,end:time,model:z.string().trim().max(200),
    dailyCents:z.int().min(1),monthlyCents:z.int().min(1),estimateCents:z.int().min(0),
    daily:z.int().min(1).max(1000),monthly:z.int().min(1).max(31000),material:z.string().trim().max(12000)
  })}),
  ...(["read","clear","run"] as const).map(action=>z.strictObject({action:z.literal(action)}))
])
const key="personal/dream/v1"
type State=LearningView & {digest?:string;provider?:string}
// 旧版最后一批仍可审阅。只有明确采纳的记忆持有反向关联，避免两次写入间中断。
export function batches(s:State):LearningBatch[] {
  if(s.batches)return s.batches
  if(!s.completed||!s.result)return []
  return [{id:"legacy-"+sha(s.completed),completed:s.completed,material:s.material||"",model:s.model,result:s.result,digest:s.digest}]
}
export function reviewedBatches(s:State,store:Store) {
  const byBatch=new Map(store.get<{id:string;batch?:string}[]>("agent/assistant-memories/v1",[]).map(m=>[m.batch,m.id]))
  return batches(s).map(b=>({...b,adopted:byBatch.get(b.id)}))
}
type Provider={external?:boolean;baseUrl?:string;models:string[]}
function date(d:Date){return [d.getFullYear(),d.getMonth()+1,d.getDate()].map(n=>String(n).padStart(2,"0")).join("-")}
const initial:State={enabled:false,dailyCents:200,monthlyCents:3000,estimateCents:0,reserved:{},daily:1,monthly:30,start:"00:30",end:"06:00",model:"",material:"",attempts:[],status:"未启用"}

// 仅处理用户交给学习区的材料，绝不从当前对话或另一个项目自动拼接上下文。
export class Learning {
  private timer?:ReturnType<typeof setInterval>
  private abort?:AbortController
  private pending?:Promise<void>
  constructor(private store:Store,private provider:()=>Provider|undefined,
    private ask:(model:string,material:string,signal:AbortSignal,usage:(value?:ModelUsage)=>void)=>Promise<string>,
    private busy:()=>boolean) {}
  start(){
    this.timer=setInterval(()=>{void this.tick().catch(()=>{})},60000)
    this.timer.unref()
    const s=this.read()
    if(s.status==="整理中")this.save({...s,enabled:false,status:"上次整理中断，确认后可重新启用"})
  }
  private read(){return {...initial,...this.store.get<State>(key,initial)}}
  private save(s:State){this.store.set(key,s)}
  async stop(){clearInterval(this.timer);this.abort?.abort();await this.pending}
  get enabled(){return this.read().enabled}
  async pause(){
    this.abort?.abort()
    await this.pending
    this.save({...this.read(),enabled:false,status:"已暂停"})
  }
  async command(input:unknown):Promise<LearningView>{
    const op=request.parse(input)
    if(op.action==="review"){
      if(this.pending)throw Error("学习正在整理，请稍后再审阅。")
      const s=this.read(),history=batches(s)
      if(!history.some(b=>b.id===op.id))throw Error("该批次已清除，请刷新。")
      this.save({...s,batches:history.map(b=>b.id===op.id?{...b,dismissed:op.dismiss}:b)})
    }
    if(op.action==="clear"||op.action==="save"){
      this.abort?.abort()
      await this.pending
      const old=this.read()
      if(op.action==="clear") this.save({...initial,attempts:old.attempts,reserved:old.reserved,usage:old.usage})
      else if("plan" in op){
        const plan=op.plan
        const account=this.provider()
        if(plan.enabled && (!plan.material || !plan.model || !account?.external ||
            !account.baseUrl || !account.models.includes(plan.model))) throw Error("请使用个人 API，选择模型并填写材料。")
        if(plan.enabled && !plan.estimateCents)throw Error("请先填写单次预计费用。")
        if(plan.start===plan.end)throw Error("请指定不同的开始和结束时间。")
        const provider=account?.external?account.baseUrl:old.provider
        const same=old.material===plan.material&&old.model===plan.model&&provider===old.provider&&old.reportId===plan.reportId
        this.save({...plan,provider,batches:batches(old),attempts:old.attempts,reserved:old.reserved,usage:old.usage,
          ...(same?{digest:old.digest,result:old.result,completed:old.completed}:{}),
          status:plan.enabled?"等待学习时段":"已暂停"})
      }
    }
    if(op.action==="run")await this.tick()
    const s=this.read()
    return {...s,batches:reviewedBatches(s,this.store)}
  }
  async tick(now=new Date()){
    const s=this.read()
    if(!s.enabled || this.pending || !inWindow(now,s.start,s.end) || this.busy())return
    const account=this.provider()
    const pause=(status:string)=>{if(status!==s.status)this.save({...s,status})}
    if(!account?.external || !account.baseUrl || account.baseUrl!==s.provider || !account.models.includes(s.model))
      return pause("等待原个人 API 和模型，未调用公司模型")
    const digest=sha(JSON.stringify([s.provider,s.model,s.material]))
    const history=batches(s)
    if(s.digest===digest||history.some(b=>b.digest===digest||s.reportId&&b.reportId===s.reportId))
      return pause("该材料或验证批次已整理，请查看历史批次")
    const today=date(now)
    const attempts=s.attempts.filter(x=>x.startsWith(today.slice(0,7)))
    if(attempts.length>=s.monthly || attempts.filter(x=>x===today).length>=s.daily)
      return pause("已达调用次数上限")
    // 按调用当时的预估价占用预算，调整价格、清空材料和失败重试均不能重置历史。
    const month=today.slice(0,7)
    const reserved=Object.fromEntries(Object.entries(s.reserved).filter(([day])=>day.startsWith(month)))
    const used=reserved[today]||0
    if(!s.estimateCents || attempts.some(day=>!reserved[day]))return pause("本月费用估算不全，学习已暂停")
    if(used+s.estimateCents>s.dailyCents || Object.values(reserved).reduce((a,b)=>a+b,0)+s.estimateCents>s.monthlyCents)
      return pause("已达预计费用上限")
    reserved[today]=used+s.estimateCents
    const controller=this.abort=new AbortController()
    // 只有收到模型回执才累计用量。中断、无回执和旧记录均保留为未知。
    const usage=s.usage?.month===month ? {...s.usage} : {month,reported:0,input:0,output:0,cached:0}
    const active={...s,reserved,usage,attempts:[...attempts,today],status:"整理中"}
    this.save(active)
    this.pending=(async()=>{
      try{
        const text=await this.ask(s.model,s.material,controller.signal,value=>{
          if(!value)return
          usage.reported++
          usage.input+=value.input
          usage.output+=value.output
          usage.cached=value.cached==null||usage.cached==null?undefined:usage.cached+value.cached
        })
        controller.signal.throwIfAborted()
        if(!text.trim())throw Error()
        const completed=new Date().toISOString()
        const batch={id:randomUUID(),completed,material:s.material,model:s.model,reportId:s.reportId,digest,result:text}
        this.save({...active,digest,result:text,completed,batches:[batch,...history],status:"已整理，请查看批次"})
      }catch{
        this.save({...active,enabled:false,status:"已停止，请检查个人 API 后重新启用"})
      }
    })()
    try{await this.pending}finally{this.pending=undefined;this.abort=undefined}
  }
}
