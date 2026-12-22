import { build, buildKey, trustKey, validateTarget, validateBuild, type Job } from "./build"
import { firmwareRole, productOrder } from "../shared/keil"
import type { Build, BuildAction } from "../shared/types"
import type { Store } from "./store"

// 两段共享一次授权和占用期，仍为各自的目标保存独立日志及产物证据。
export async function buildProduct(job: Job, store: Store, action: BuildAction, file?: string) {
  const { p, worker, signal } = job
  const order = productOrder(p).filter(t => action !== "translate" || t.id === p.active)
  const mode = order.length === 2 && action === "build" ? "rebuild" : action
  for (const t of order) validateTarget(p, t, mode)
  if (!job.trustedKey || await buildKey(worker, p, signal) !== job.trustedKey)
    throw Error("构建授权已变化，请重新确认")
  const plan = order.map(t => {
    const q = { ...p, active: t.id }
    return { q, t, trustedKey: trustKey(q) }
  })
  const records: Build[] = []
  // 两段共享源文件指纹。只有两份产物均与当前输入一致才能一并复用，任一变化则联合重编。
  if(action==="build" && plan.length===2){
    const previous=plan.map(({q})=>store.lastBuild(q))
    const fresh=async()=>{
      for(const [i,{q}] of plan.entries()){
        const b=previous[i]
        if(!b || !b.passed || !["build","rebuild"].includes(b.action) || b.source!==previous[0]?.source)return false
        signal.throwIfAborted()
        try{await validateBuild(worker,q,b)}catch{return false}
      }
      return true
    }
    if(await fresh()){
      signal.throwIfAborted()
      if(await buildKey(worker,p,signal)!==job.trustedKey)throw Error("构建输入已改变，请重新确认")
      job.emit("IAP + APP · 两段产物均与当前源码及配置一致，沿用上次构建。")
      const prior=previous as Build[]
      return {...prior.find(b=>b.target===p.active)!,issues:prior.flatMap(b=>b.issues),
        warnings:prior.reduce((n,b)=>n+b.warnings,0),duration:0}
    }
  }
  for (const { q, t, trustedKey } of plan) {
    signal.throwIfAborted()
    job.emit((firmwareRole(p,t) || t.name).toUpperCase() + " · " + t.project)
    const result = await build({ ...job, p: q, trustedKey, previous: store.lastBuild(q) }, mode, file)
    store.record(q, "build", result)
    records.push(result)
    if (!result.passed) return result
  }
  if (order.length === 2 && mode === "rebuild") {
    for (const [i, { q }] of plan.entries()) await validateBuild(worker, q, records[i])
  }
  const focus = records.find(r => r.target === p.active)!
  return { ...focus, issues: records.flatMap(r => r.issues),
    warnings: records.reduce((n,r) => n + r.warnings, 0), duration: records.reduce((n,r) => n + r.duration, 0) }
}
