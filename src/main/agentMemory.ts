import { randomUUID } from "node:crypto"
import { z } from "zod"
import { sameProject, type AgentIndex, type MemoryItem, type MemoryView } from "../shared/agent"
import {batches} from "./learning"
import type {LearningView} from "../shared/learning"
import type { Project } from "../shared/types"
import { sha } from "./files"
import type { AgentKnowledge } from "./agentKnowledge"
import type { Store } from "./store"
import type { Worker } from "./tools"

const query = z.discriminatedUnion("action", [
  z.strictObject({ action:z.literal("list"), global:z.boolean() }),
  z.strictObject({ action:z.literal("preview"), id:z.uuid(), global:z.boolean(),task:z.uuid().optional() }),
  z.strictObject({ action:z.literal("forget"), id:z.uuid(),revision:z.int().positive().optional() }),
  z.strictObject({ action:z.literal("restore"), id:z.uuid(),revision:z.int().positive(),from:z.int().positive() }),
  z.strictObject({ action:z.literal("pin"), id:z.uuid(),revision:z.int().positive() }),
  z.strictObject({ action:z.literal("save"), id:z.uuid().optional(), title:z.string().trim().min(1).max(60),
    batch:z.string().max(100).optional(),revision:z.int().positive().optional(),
    range:z.enum(["任务","项目","系列","全局"]).optional(),series:z.string().trim().max(60).optional(),task:z.uuid().optional(),
    pinned:z.boolean().optional(),subject:z.string().trim().max(80).optional(),kind:z.enum(["方法","决定","偏好","经验"]).optional(),
    text:z.string().trim().min(1).max(1200), fact:z.union([z.uuid(),z.string().regex(/^[a-f0-9]{64}$/)]).optional() })
])
type Revision=MemoryItem & { text:string; version?:number; fingerprint?:string }
type Saved = Revision & { history?:Revision[] }
function current({history,...value}:Saved):Revision{return {...value,revision:value.revision||1}}
function info({text,version,fingerprint,...rest}:Revision){return rest}
const key = "agent/assistant-memories/v1"
const stale = "记忆来源、内容或资料授权已变化，请回到来源项目重新确认。"

export class AgentMemory {
  constructor(private store:Store, private worker:Worker, private knowledge:AgentKnowledge) {}
  private items() { return this.store.get<Saved[]>(key, []) }
  fromProject(id:string,p:Project) {
    const origin=this.items().find(m=>m.id===id)?.origin
    return !!origin && sameProject(origin,p)
  }
  private version(p:Project) { return this.store.get("agent/permissions/"+this.store.key(p),0) }
  private taskInScope(item:MemoryItem){
    const t=this.store.get<AgentIndex>("agent/index",{tasks:[],projects:[]}).tasks.find(t=>t.id===item.task)
    if(!t||t.archived||!item.origin||!sameProject(t,item.origin)||t.target!==item.origin.active)throw Error("原任务不可用，请重新核对适用范围。")
  }
  private async check(item:Saved) {
    if(item.range==="任务")this.taskInScope(item)
    if (!item.origin) return
    const origin = item.origin
    const p = await this.worker.run<Project>("inspect", {entry:origin.entry})
    if (!sameProject(origin,p) || !p.targets.some(t=>t.id===origin.active)) throw Error(stale)
    const sources = await this.knowledge.memorySources({...p,active:origin.active})
    const source = sources.find(f=>f.id===item.fact)
    if (!source || source.issue || item.version!==this.version(p) ||
      item.fingerprint && item.fingerprint!==source.fingerprint) throw Error(stale)
  }
  // 每次只验证所选来源。指纹同时绑定目的工程，排队后不能换目标或静默替换正文。
  async searchable(p:Project){
    const version=this.version(p)
    const items=this.items().filter(m=>m.range!=="任务"&&m.origin&&sameProject(m.origin,p)&&m.origin.active===p.active&&m.version===version)
    if(!items.length)return []
    const sources=await this.knowledge.memorySources(p)
    if(version!==this.version(p))return []
    const saved=new Set(this.items().map(m=>JSON.stringify(m)))
    return items.filter(m=>saved.has(JSON.stringify(m))&&sources.some(s=>s.id===m.fact&&!s.issue&&(!m.fingerprint||m.fingerprint===s.fingerprint)))
      .map(m=>({name:"项目记忆 · "+m.title,text:[m.title,m.text,m.location].join("\n")}))
  }
  private validity(item:Saved,p:Project|undefined,facts:Awaited<ReturnType<AgentKnowledge["memorySources"]>>){
    if(!item.origin)return
    if(item.range==="任务")try{this.taskInScope(item)}catch{return "任务失效"}
    if(!p||!sameProject(item.origin,p)||p.active!==item.origin.active)return "需核对来源"
    if(item.version!==this.version(p))return "授权已变化"
    const fact=facts.find(f=>f.id===item.fact)
    if(!fact||fact.issue||item.fingerprint&&item.fingerprint!==fact.fingerprint)return "来源失效"
  }
  async preview(id:string, destination?:Project, task?:string) {
    const item = this.items().find(m=>m.id===id)
    if (!item) throw Error(stale)
    if(item.range==="任务"&&(task!==item.task||!item.origin||!sameProject(item.origin,destination)||item.origin.active!==destination?.active))
      throw Error("该记忆只适用于原任务。")
    await this.check(item)
    if (JSON.stringify(item)!==JSON.stringify(this.items().find(m=>m.id===id))) throw Error(stale)
    const scope = destination && [destination.uid,destination.root,destination.entry,destination.active]
    return { id, digest:sha(JSON.stringify([item,scope])), title:item.title, text:item.text }
  }
  async command(p:Project|undefined, raw:unknown):Promise<MemoryView> {
    const parsed=query.safeParse(raw)
    if (!parsed.success) throw Error("请核对记忆名称和正文，名称最多 60 字，正文最多 1200 字。")
    const op=parsed.data
    if (op.action==="list") {
      const facts=p && !op.global && p.active ? await this.knowledge.memorySources(p) : []
      const layers=["任务","项目","系列","全局"]
      return { facts, items:this.items().map(m=>({...info(current(m)),invalid:this.validity(m,op.global?undefined:p,facts)}))
        .sort((a,b)=>layers.indexOf(a.range||"全局")-layers.indexOf(b.range||"全局")||Number(!!b.pinned)-Number(!!a.pinned)) }
    }
    if (op.action==="preview") {
      const preview=await this.preview(op.id,op.global?undefined:p,op.task)
      const item=this.items().find(m=>m.id===op.id)
      if(!item)throw Error(stale)
      // 仅回看同一已核验来源的旧版本，不能以历史记录绕开已失效的来源。
      const history=item.history?.filter(r=>r.version===item.version&&r.fact===item.fact&&r.fingerprint===item.fingerprint&&
        (r.range!=="任务"||r.task===op.task)).map(r=>({...info(r),text:r.text}))
      return {preview,history}
    }
    const items=this.items()
    const old=items.find(m=>m.id===op.id)
    if (op.id && !old) throw Error(stale)
    if(old&&op.revision!==undefined&&op.revision!==(old.revision||1))throw Error("该记忆已修改，请刷新后再操作。")
    if (op.action==="forget") {
      if(old?.pinned)throw Error("请先取消固定再忘记。")
      this.store.set(key,items.filter(m=>m.id!==op.id))
      return {}
    }
    if(op.action==="pin"){
      if(!old||old.origin&&(!sameProject(old.origin,p)||old.origin.active!==p?.active))throw Error(stale)
      if(!old.pinned)await this.check(old)
      if(JSON.stringify(items)!==JSON.stringify(this.items()))throw Error(stale)
      this.store.set(key,items.map(m=>m.id===op.id?{...m,pinned:!m.pinned}:m))
      return {}
    }
    if(op.action==="restore"){
      const previous=old?.history?.find(r=>r.revision===op.from)
      if(!old||!previous||old.fact!==previous.fact||old.fingerprint!==previous.fingerprint||
         old.origin&&(!sameProject(old.origin,p)||old.origin.active!==p?.active))throw Error(stale)
      await this.check(previous)
      if(JSON.stringify(items)!==JSON.stringify(this.items()))throw Error(stale)
      const restored:Saved={...previous,pinned:old.pinned,revision:op.revision+1,time:new Date().toISOString(),history:[current(old),...old.history||[]]}
      this.store.set(key,[restored,...items.filter(m=>m.id!==old.id)])
      return {}
    }
    if (old && (!!old.origin!==!!op.fact || (old.origin &&
      (!sameProject(old.origin,p) || old.origin.active!==p?.active)))) throw Error("请在来源工程的原目标修正方法。")
    const range=op.range??old?.range??(op.fact?"项目":"全局")
    if(range!=="全局"&&!op.fact)throw Error("请在来源工程中确认知识后保存。")
    const item:Saved={id:op.id || randomUUID(),time:new Date().toISOString(),title:op.title,text:op.text,
      revision:old?(old.revision||1)+1:1,history:old?[current(old),...old.history||[]]:[],
      range,kind:op.kind??old?.kind??(op.fact?"方法":op.batch?"经验":"偏好"),
      pinned:op.pinned??old?.pinned,subject:op.subject??old?.subject,batch:old?.batch,reportId:old?.reportId}
    if(range==="系列"){
      item.series=op.series??old?.series
      if(!item.series)throw Error("请填写适用的产品系列。")
    }
    if(op.batch!==undefined){
      const state=this.store.get<LearningView|undefined>("personal/dream/v1",undefined)
      const b=state&&batches(state).find(b=>b.id===op.batch)
      if(old||op.fact||!b||b.dismissed||items.some(m=>m.batch===b.id))throw Error("原学习批次已处理或清除，请刷新。")
      item.batch=b.id
      item.reportId=b.reportId
      item.location="个人学习 · "+new Date(b.completed).toLocaleString()+" · "+b.model
    }else if(!op.fact)item.location=old?.location
    if (op.fact) {
      if (!p?.active) throw Error("请选择来源工程和目标。")
      const {uid,root,entry,title,active}=p
      item.origin={uid,root,entry,title,active}
      item.version=this.version(p)
      item.fact=op.fact
      const source=(await this.knowledge.memorySources(p)).find(f=>f.id===op.fact)
      if (!source || source.issue || item.version!==this.version(p)) throw Error(stale)
      item.location=source.label
      item.fingerprint=source.fingerprint
      if(range==="任务"){
        item.task=op.task??old?.task
        this.taskInScope(item)
      }
    }
    if (JSON.stringify(items)!==JSON.stringify(this.items())) throw Error("记忆列表已变化，请重新打开。")
    this.store.set(key,[item,...items.filter(m=>m.id!==item.id)])
    return {}
  }
}
