import fs from "node:fs"
import path from "node:path"
import type { ArtifactEntry } from "../shared/agent"
import type { Artifact, Build, Project, Report } from "../shared/types"
import { roleLabel } from "../shared/product"
import { replayVerdict } from "../shared/productReplay"
import { binaryFiles, current, validateBuild } from "./build"
import { trialPath } from "./agentChanges"
import { safe, sha } from "./files"
import { prepareDelivery } from "./productDelivery"
import { requireCurrentReplay } from "./reports"
import type { Store } from "./store"
import type { Worker } from "./tools"

type Link={task:string; batch:string; uid:string; copyId?:string; time:string}
export const buildLinksKey=(store:Store,p:Project)=>"agent/artifacts/"+store.key(p)+"/"+sha(JSON.stringify([p.entry,p.active]))
// 仅关联验证器本次实际登记的批次。不能用时间或相同文件名猜测对话。
export function linkBuild(store:Store,origin:Project,q:Project,b:Build,task:string,copyId?:string) {
  const k=buildLinksKey(store,{...origin,active:q.active})
  const link={task,batch:b.id,uid:q.uid,time:b.time,copyId}
  store.set(k,[link,...store.get<Link[]>(k,[])].slice(0,100))
}
const output=/\.(hex|bin|map)$/i
function check(root:string,item:Artifact) {
  try {
    const file=safe(root,item.file)
    if (!fs.existsSync(file)) return "文件缺失"
    const stat=fs.statSync(file)
    if (!stat.isFile() || stat.size>64*1024*1024 || fs.realpathSync.native(file)!==file) return "不可核对"
    if (stat.size!==item.bytes || sha(fs.readFileSync(file))!==item.hash) return "内容已变化"
    return ""
  } catch { return "不可核对" }
}
function verifyReport(store:Store,p:Project,r:Report) {
  const root=path.join(store.data,"projects",store.key(p),"reports")
  const expected=path.join(root,("mode" in r?"debug-":"")+r.id+".json")
  if (r.file!==expected || path.dirname(expected)!==root) return "位置不符"
  const body=Buffer.from(JSON.stringify(r,null,2))
  return check(store.data,{file:path.relative(store.data,expected),hash:sha(body),bytes:body.length})
}

async function scope(worker:Worker,store:Store,p:Project,links:Link[],copy?:string) {
  const rows:ArtifactEntry[]=[]
  const t=current(p)
  const label=roleLabel(p.product,t)+" · "+t.backend
  const belongs=(r:Build|Report)=>r.uid===p.uid && r.root===p.root && r.target===p.active
  const history=store.history<Build>(p,"build",12).filter(b=>belongs(b)&&b.action!=="translate")
  const latest=store.lastBuild(p)
  let checked:Build|undefined
  if (latest && belongs(latest) && latest.passed && !latest.cancelled && latest.action!=="clean") {
    try {
      await validateBuild(worker,p,latest)
      if (store.lastBuild(p)?.id===latest.id) checked=latest
    } catch { /* 未通过现有构建复核，以下只展示历史结果 */ }
  }
  const context=(batch?:string)=>({batch,copy,task:batch?links.find(l=>l.batch===batch&&l.uid===p.uid)?.task:undefined})
  const listed=new Set<string>()
  for(const b of history) {
    const status=b.cancelled?"已取消":!b.passed?"构建失败":b.action==="clean"?"已清理":
      checked?.id===b.id?"当前构建通过":b.id===latest?.id?"已过期或无法复核":"历史构建"
    const base={...context(b.id),label,time:b.time,kind:"构建" as const,status}
    const files=b.outputs.filter(f=>output.test(f.file))
    if (!files.length) rows.push(base)
    for (const f of files) {
      const issue=check(p.root,f)
      if (!issue) listed.add(f.file.toLowerCase())
      rows.push({...base,file:f.file,bytes:f.bytes,status:issue || status,detail:issue?status:undefined})
    }
  }
  // 配置指向的文件可能来自 IDE 外部，不能为它补造成功记录。
  try {
    for (const absolute of binaryFiles(p,t).filter(f=>output.test(f))) {
      const file=path.relative(p.root,absolute).replaceAll("\\","/")
      if (listed.has(file.toLowerCase()) || !fs.existsSync(safe(p.root,file))) continue
      const stat=fs.statSync(absolute)
      if (stat.isFile()) rows.push({kind:"构建",label,file,copy,bytes:stat.size,status:"磁盘文件 · 未验证"})
    }
  } catch { rows.push({kind:"构建",label,copy,status:"输出位置不可核对"}) }

  const reports=store.history<Report>(p,"test",30).filter(belongs)
  const recent=store.lastReplay(p)
  for (const r of reports) {
    const kind=r.type==="replay"?"软件回放":r.type==="bench"?"实物测试":"仿真"
    const batch=r.buildId || (r.type==="simulation" && r.replayId ? reports.find(a=>a.type==="replay"&&a.id===r.replayId)?.buildId:undefined)
    const issue=verifyReport(store,p,r)
    const verdict=r.status==="cancelled"?"已取消":r.status==="blocked"?"未执行":replayVerdict(r)
    let status=issue || (verdict==="已通过"?"历史记录 · 待核对":verdict)
    if (!issue && verdict==="已通过" && r.type==="replay" && r.id===recent?.id && checked && batch===checked.id) {
      try {
        await requireCurrentReplay(worker,p,checked.source,r,checked,q=>store.lastBuild(q))
        status=r.productReplay?"当前产品回归通过":"当前通用回放通过"
      } catch {status="回放已过期"}
    }
    rows.push({...context(batch),kind,label,time:r.time,status,file:path.basename(r.file),
      detail:(r.type==="replay" ? (r.productReplay?"产品双固件回归":"通用模型回放，未验证产品固件")+" · "+r.plan+" · "
        : r.type==="bench"?"设备固件未核实 · ":"")+"当次"+verdict+" · "+r.cases.length+" 项"})
  }
  return rows
}

// 仅比对重新计算的交付字节。既不写 Release，也不把内容相同推断为已发布。
async function delivery(worker:Worker,store:Store,p:Project,links:Link[]) {
  const rows:ArtifactEntry[]=[]
  const label="Release · 产品级"
  try {
    const dir=safe(p.root,"Release")
    if (!fs.existsSync(dir)) return rows
    const names=fs.readdirSync(dir).filter(n=>/\.(hex|bin)$/i.test(n))
    if (!names.length) return rows
    const preview=await prepareDelivery(worker,p,q=>store.lastBuild(q),q=>store.lastReplay(q))
      .then(pair=>pair.preview).catch(()=>undefined)
    const own=store.lastBuild(p)?.id
    for (const name of new Set([...names,...(preview?.outputs.map(o=>o.file) || [])])) {
      const item=preview?.outputs.find(o=>o.file===name)
      const file="Release/"+name
      const issue=item?check(p.root,{...item,file}):"磁盘文件 · 未验证"
      const inputs=preview?.inputs || []
      const parts=name.endsWith(".bin")?inputs.slice(-1):inputs
      const batch=parts.find(i=>i.id===own)?.id
      rows.push({kind:"交付",label,file,status:issue || "与重算内容一致",bytes:item?.bytes,
        ...(!issue?{batch,task:links.find(l=>l.batch===batch)?.task,
          detail:parts.map(i=>i.role.toUpperCase()+" · "+i.tool+" · "+i.id.slice(0,8)).join(" + ")}:{})})
    }
  } catch { rows.push({kind:"交付",label,status:"目录不可核对"}) }
  return rows
}
export async function artifactIndex(worker:Worker,store:Store,p:Project,task?:string) {
  const links=store.get<Link[]>(buildLinksKey(store,p),[]).filter(l=>!task || l.task===task)
  const original=links.filter(l=>!l.copyId && l.uid===p.uid)
  const rows=await scope(worker,store,p,original)
  rows.push(...await delivery(worker,store,p,original))
  const ids=[...new Set(links.map(l=>l.copyId).filter((s):s is string=>!!s))].slice(0,4)
  for (const id of ids) {
    const group=links.filter(l=>l.copyId===id)
    const copy=id.replaceAll("-","").slice(0,12)
    try {
      const root=trialPath(store.data,id)
      if (fs.realpathSync.native(root)!==root) throw Error()
      const entry=safe(root,path.relative(p.root,p.entry))
      const q=await worker.run<Project>("inspect",{entry})
      if (q.root!==root || q.entry!==entry || q.uid!==group[0].uid || q.product?.identityBlocked) throw Error()
      rows.push(...await scope(worker,store,{...q,active:p.active},group,copy))
    } catch {
      for (const l of group) rows.push({kind:"构建",label:"隔离副本",copy,batch:l.batch,task:l.task,time:l.time,status:"副本缺失或无法复核"})
    }
  }
  return rows.filter(r=>!task || r.task===task).sort((a,b)=>(b.time || "").localeCompare(a.time || ""))
}
