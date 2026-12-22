import fs from "node:fs"
import path from "node:path"
import { randomBytes,createCipheriv,createDecipheriv } from "node:crypto"
import type { Project } from "../shared/types"
import type { CoreTask, EvidencePage, Snapshot } from "../shared/core"
import type { Store } from "./store"
import { atomic,ensure,sha,safe } from "./files"
import { pathKey } from "./workspaceLocks"

// 原始进程清单、命令行、工程根目录与隐藏字段只在本机可见。先筛选及脱敏，再分页。
export function modelEvidence(tool:string,result:any,root?:string){
  const data=result?.data??{}
  const safe:Record<string,unknown>={}
  if(["keil_build","keil_read_build_log","keil_flash"].includes(tool)){
    safe.log=data.log??data.logTail??data.text
    const rows=data.issues??data.diagnostics
    if(Array.isArray(rows))safe.issues=rows.map(({file,line,message,text,severity,code})=>({file,line,message:message??text,severity,code}))
    safe.passed=data.passed
  }else if(tool==="keil_status"){
    safe.state=data.keil?.state
    safe.substate=data.keil?.substate
  }else{
    for(const k of ["pc","address","length","bytes","registers","breakpoints","breakpoint","value","expression","type"])
      if(Object.hasOwn(data,k))safe[k]=data[k]
  }
  return JSON.stringify(safe,(key,v)=>{
    if(/^(instances|command|commandLine|root|uid|source|config|path|logFile|outputs|token|password|authorization)$/i.test(key))return undefined
    if(typeof v!=="string")return v
    const local=root?v.replaceAll(root+"\\","").replaceAll(root.replaceAll("\\","/")+"/",""):v
    return local.replace(/(?:[A-Za-z]:[\\/]|\\\\)[^\r\n"<>|]*[\\/]/g,"[目录]/")
      .replace(/(Bearer\s+|(?:api[_-]?key|token|password)\s*[:=]\s*)[^\s,;]+/ig,"$1[隐藏]")
  })
}
export type Protector={isEncryptionAvailable():boolean;encryptString(value:string):Buffer;decryptString(value:Buffer):string}
export function projectId(p?:Project){return p?sha(JSON.stringify([pathKey(p.root),p.uid,pathKey(p.entry)])):"personal"}
export function sourcePaths(p:Project){
  return [...new Set([...p.files,...p.buildInputs??[],...p.targets.map(t=>t.project),p.entry].filter(Boolean).map(f=>path.resolve(p.root,f)))]
}
function hashFile(file:string){
  try{return sha(fs.readFileSync(file))}catch(e){return (e as NodeJS.ErrnoException).code==="ENOENT"?"缺失":"无法核实"}
}
export const rollbackKey=(p:Project)=>"qa49/rollback/"+projectId(p)
export function snapshot(store:Store,p?:Project):Snapshot{
  const files:Record<string,string>={}
  const build=p?.active?store.lastBuild(p):undefined
  if(p){
    for(const file of sourcePaths(p))files[path.relative(p.root,file)]=hashFile(file)
    for(const out of build?.outputs??[])files[out.file]=hashFile(safe(p.root,out.file))
  }
  const state={files,build:build?.id??"",target:p?.active||"none",product:sha(JSON.stringify([p?.product,p?.targets])),
    epoch:p?store.get<{epoch:number}>(rollbackKey(p),{epoch:0}).epoch:0}
  return {...state,stamp:sha(JSON.stringify({...state,files:Object.entries(files).sort()}))}
}
export function difference(old:Snapshot|undefined,now:Snapshot){
  if(!old)return ["未保存旧现场，不能确认原步骤是否生效"]
  const changed=Object.keys({...old.files,...now.files}).filter(k=>old.files[k]!==now.files[k]||now.files[k]==="无法核实")
  if(old.product!==now.product||old.target!==now.target)changed.push("工程配置或目标")
  if(old.build!==now.build)changed.push("最近构建")
  if(old.epoch!==now.epoch)changed.push("发生过回滚")
  return changed
}

// 证据用独立随机密钥密封。系统账户保护密钥，证据 ID 只在所属任务内解析。
export class EvidenceVault{
  constructor(private folder:string,private protector:Protector){}
  private key(){
    if(!this.protector.isEncryptionAvailable())throw Error("系统账户保护不可用，未保存明文证据")
    const file=path.join(ensure(this.folder),"account.key")
    if(!fs.existsSync(file))fs.writeFileSync(file,this.protector.encryptString(randomBytes(32).toString("hex")),{flag:"wx"})
    return Buffer.from(this.protector.decryptString(fs.readFileSync(file)),"hex")
  }
  private address(task:Pick<CoreTask,"project"|"taskId"|"target">,id:string){
    const identity=JSON.stringify([task.project,task.taskId,task.target,id])
    return {file:path.join(this.folder,sha(identity)+".bin"),identity:Buffer.from(identity)}
  }
  write(task:Pick<CoreTask,"project"|"taskId"|"target">,id:string,value:unknown){
    const {file,identity}=this.address(task,id)
    const iv=randomBytes(12),cipher=createCipheriv("aes-256-gcm",this.key(),iv)
    cipher.setAAD(identity)
    const body=Buffer.concat([cipher.update(JSON.stringify(value),"utf8"),cipher.final()])
    atomic(file,Buffer.concat([iv,cipher.getAuthTag(),body]))
  }
  read(task:Pick<CoreTask,"project"|"taskId"|"target">,id:string){
    const {file,identity}=this.address(task,id)
    const raw=fs.readFileSync(file)
    const cipher=createDecipheriv("aes-256-gcm",this.key(),raw.subarray(0,12))
    cipher.setAAD(identity);cipher.setAuthTag(raw.subarray(12,28))
    return JSON.parse(Buffer.concat([cipher.update(raw.subarray(28)),cipher.final()]).toString("utf8"))
  }
  page(task:CoreTask,id:string,offset=0,model=false,root?:string):EvidencePage{
    const op=task.operations.find(op=>op.operationId===id&&op.result?.evidence===id)
    if(!op)throw Error("未找到当前任务的证据")
    const {image,...record}=this.read(task,id)
    if(model&&((!op.tool.startsWith("keil_")&&op.tool!=="agent.verify")||op.runId!==task.runId))throw Error("仅允许回读本轮已授权工具结果")
    const allowed=op.tool==="agent.verify"?modelEvidence("keil_build",{data:{
      issues:record.result?.diagnostics,log:(record.extra?.builds??[]).map((b:{log:string})=>b.log).join("\n")
    }},root):modelEvidence(op.tool,record.result,root)
    const text=model?allowed:JSON.stringify(record,null,2)
    const length=model?4000:64000
    if(!Number.isSafeInteger(offset)||offset<0||offset>text.length)throw Error("证据偏移无效")
    return {text:text.slice(offset,offset+length),offset,total:text.length,image:model?undefined:image}
  }
}

