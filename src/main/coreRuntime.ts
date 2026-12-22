import { AsyncLocalStorage } from "node:async_hooks"
import { randomUUID } from "node:crypto"
import path from "node:path"
import fs from "node:fs"
import type { CoreTask, Resource, Snapshot } from "../shared/core"
import type { Project } from "../shared/types"
import type { Store } from "./store"
import { CoreClient } from "./coreClient"
import { difference, EvidenceVault, projectId, rollbackKey, snapshot, sourcePaths, type Protector } from "./coreEvidence"
import { sha } from "./files"
import { pathKey } from "./workspaceLocks"

export class RecoveryRequired extends Error{}
type Action="stop"|"pause"|"takeover"|"interrupt"|"complete"|"fail"|"correct"
type Run={hold?:boolean;taskId:string;runId:string;target:string;project:string;epoch:number;controller:AbortController;p?:Project
  previous?:unknown;lastEvidence?:string;exit?:Action;state?:unknown;goal:string;scopeGeneration:number;checked:Snapshot}
type Op={binding?:object;uncertain?:boolean;run:Run;operationId:string;hardware:boolean;scope?:string;sent?:boolean;approval?:{confirmed:boolean;reusable:boolean;generation:number}}
type Args={copy?:Project;serial?:string;args?:unknown;files?:string[];write?:boolean;hardware?:boolean;debug?:boolean;build?:boolean;defer?:boolean;local?:boolean;image?:string;extra?:unknown}
const execution=new AsyncLocalStorage<Run>()
const operation=new AsyncLocalStorage<Op>()
const ids=(run:Run)=>({taskId:run.taskId,runId:run.runId})
const opIds=(op:Op)=>({...ids(op.run),operationId:op.operationId})
const msg=(e:unknown)=>e instanceof Error?e.message:String(e)
export function resourcesFor(p:Project|undefined,a:Args){
  const keys=new Map<string,Resource["mode"]>()
  const put=(key:string,mode:Resource["mode"])=>{if(keys.get(key)!=="write")keys.set(key,mode)}
  if(p&&!a.local){
    const mode=a.write?"write":"read"
    put(pathKey(p.root),mode)
    for(const file of sourcePaths(p))put(pathKey(file),mode)
    for(const file of a.files??[])put(pathKey(path.resolve(p.root,file)),mode)
    if(a.build||a.write||a.debug||a.hardware){
      for(const t of p.targets)for(const dir of [t.binaryDir,t.listingDir])if(dir)put(pathKey(path.resolve(p.root,dir)),"write")
      put("build:"+projectId(p),"write")
    }
  }
  // 驱动没有可选探针路由。无法在锁前证明设备独立时，串行化同一主机的调试、下载。
  if(a.serial){const r=serialResource(a.serial);put(r.key,r.mode)}
  else if(a.hardware||a.debug){put("debug:keil","write");put("probe:keil","write")}
  return [...keys].map(([key,mode])=>({key,mode}))
}
export function serialResource(port:string):Resource{
  if(!/^COM[1-9]\d*$/i.test(port))throw Error("串口标识无效")
  return {key:"com:"+port.toUpperCase(),mode:"write"}
}

export class TaskRuntime{
  client:CoreClient
  vault:EvidenceVault
  readonly active=new Map<string,Run>()
  private checked=new Map<string,string>()
  constructor(public store:Store,exe:string,protector:Protector,locks?:string){
    this.vault=new EvidenceVault(path.join(store.data,"evidence-v1"),protector)
    this.client=new CoreClient(exe,path.join(store.data,"core-v1"),reason=>{
      for(const run of this.active.values()){
        run.exit="interrupt"
        run.controller.abort(Error(reason))
      }
    },locks)
  }
  async inspect(taskId:string,p?:Project){
    const t=await this.client.call<CoreTask>("detail",{taskId})
    if(t.project!==projectId(p))throw Error("该任务属于其他工程")
    return t
  }
  async check(taskId:string,p?:Project,acknowledge=true){
    const task=await this.inspect(taskId,p)
    const now=snapshot(this.store,p)
    const changed=difference(task.snapshot,now)
    if(task.target!==now.target)changed.push("目标已切换，需切回原目标")
    if(acknowledge&&task.target===now.target)this.checked.set(taskId,now.stamp)
    return {task,changed,stamp:now.stamp,stale:task.operations.filter(op=>op.result?.stamp!==now.stamp).map(op=>op.operationId)}
  }
  async reconcile(taskId:string,id:string,reason:string,p?:Project){
    const task=await this.inspect(taskId,p)
    if(!reason.trim()||!task.operations.some(o=>o.operationId===id&&o.phase==="unknown")||
        task.target!==(p?.active||"none")||this.checked.get(taskId)!==snapshot(this.store,p).stamp)
      throw Error("请先核对当前工程、产物和命令状态，并填写实际核实结果")
    const previous=task.operations.find(o=>o.operationId===id)!
    if(p&&/(build|verify|rollback|apply)/i.test(previous.tool))invalidateBuild(p,this.store)
    this.checked.delete(taskId)
    return this.client.call("control",{taskId,action:"reconcile",operationId:id,reason,checked:true})
  }
  async control(taskId:string,action:Action|"revoke",reason:string){
    const run=this.active.get(taskId)
    if(run){
      run.scopeGeneration++
      if(action!=="revoke")run.exit=action
    }
    const pending=this.client.call("control",{taskId,action,reason,runId:run?.runId},run?.epoch)
    // 暂停时允许已发出的外部命令回报，但要中断纯模型流程，避免接待后又发起下一次请求。
    if(run&&action!=="revoke"&&(action!=="pause"||!run.hold))run.controller.abort()
    return pending
  }
  async begin<T>(taskId:string,p:Project|undefined,goal:string,controller:AbortController,restore:boolean,
      fn:()=>Promise<T>,end:()=>{action:Action;reason?:string}){
    const {signal}=controller
    signal.throwIfAborted()
    await this.client.connect()
    const epoch=this.client.epoch
    const project=projectId(p),target=p?.active||"none"
    if(this.active.has(taskId))throw Error("任务仍在执行")
    const previous=(await this.client.call<CoreTask[]>("list",{project},epoch)).find(t=>t.taskId===taskId)
    const old=previous?await this.inspect(taskId,p):undefined
    const now=snapshot(this.store,p)
    const changed=old?difference(old.snapshot,now):[]
    if(old&&old.target!==target)throw Error("原任务目标不一致，请切回原目标或新建任务")
    if(old?.operations.some(o=>o.phase==="unknown"))throw new RecoveryRequired("上次命令结果未知，请先在任务中心核对，禁止自动重放")
    if(restore&&old&&changed.length&&this.checked.get(taskId)!==now.stamp)throw new RecoveryRequired("现场已变化，请先在任务中心核对："+changed.slice(0,5).join("、"))
    this.checked.delete(taskId)
    const ref=(old?.state as {ref?:string})?.ref
    const resumed=old&&restore&&ref&&!changed.length?this.vault.read(old,ref):undefined
    const run:Run={taskId,runId:randomUUID(),project,target,goal:goal.slice(0,500),controller,epoch,p,scopeGeneration:0,checked:now,previous:resumed}
    signal.throwIfAborted()
    await this.client.call("start",{...ids(run),project,target,goal:run.goal||"图片任务",snapshot:now,checked:true},epoch)
    this.active.set(taskId,run)
    let error=""
    try{
      signal.throwIfAborted()
      return await execution.run(run,fn)
    }catch(e){error=msg(e);throw e}
    finally{
      const closing=end()
      const action=run.exit??(error&&closing.action==="complete"?"fail":closing.action)
      try{
        if(run.epoch===this.client.epoch){
          if(!run.exit)await this.client.call("control",{...ids(run),action,reason:closing.reason||error.slice(0,500)||(action==="complete"?"":action)},epoch)
          if(run.exit&&run.exit!=="interrupt")throw Error("已停止后续步骤，操作记录保存在任务中心")
        }else throw Error("核心已重启，请核对本轮操作")
      }finally{this.active.delete(taskId)}
    }
  }
  async checkpoint(state:unknown){
    const run=execution.getStore()
    if(!run)return
    assertLive(run)
    const ref=randomUUID()
    this.vault.write(run,ref,state)
    run.state={ref}
    await this.client.call("checkpoint",{...ids(run),state:run.state,snapshot:run.checked},run.epoch)
  }
  async do<T>(tool:string,a:Args,fn:()=>Promise<T>):Promise<T>{
    const run=execution.getStore()
    if(!run)throw Error("缺少任务执行上下文，已阻止 "+tool)
    assertLive(run)
    const op:Op={run,operationId:randomUUID(),hardware:!!a.hardware}
    const {epoch,controller:{signal},p}=run
    const key=opIds(op)
    const resources=resourcesFor(p,a)
    if(a.copy)resources.push(...resourcesFor(a.copy,a))
    run.lastEvidence=undefined
    await this.client.call("prepare",{...key,tool,hardware:!!a.hardware,resources,meta:{files:a.files},timeoutMs:30000},epoch,signal)
    let returned=false,finished=false
    try{
      assertLive(run)
      const before=a.local?run.checked:snapshot(this.store,p)
      if(!a.local&&before.stamp!==run.checked.stamp)throw Error("等待期间源码、目标或固件发生变化，未派发。请核对现场")
      run.hold=!!(a.hardware||a.build||a.debug||a.write)
      const value=await operation.run(op,async()=>{
        if(!a.defer)await dispatchCore()
        return fn()
      })
      const result=value as any
      const failed=result?.ok===false||result?.passed===false
      const uncertain=op.sent&&(a.hardware||a.build||a.debug)&&
        (op.uncertain||signal.aborted||["CANCELLED","TIMEOUT","DRIVER_UNAVAILABLE","INTERNAL_ERROR","UV4_TIMEOUT","KEIL_LOST","UVSOCK_TIMEOUT","PARSE_FAILED"].includes(result?.error_code)||result?.cancelled||/超时|仍在运行|结果未知/.test(result?.message??""))
      const summary=String(result?.message||result?.summary||(failed?"未通过":"已完成")).slice(0,500)
      if(!op.sent&&!failed)throw Error("操作尚未通过核心派发门")
      if(op.sent&&!uncertain){
        await this.client.call("returned",{...key,result:{summary}},epoch)
        returned=true
      }
      const after=a.local?run.checked:snapshot(this.store,p)
      const board=result?.ok===true?(result?.data?.keil?.substate??result?.data?.substate??
        (result?.data?.status==="paused"||result?.data?.pc?"paused":undefined)):undefined
      const evidence=op.operationId
      const build=a.build&&p?.active?this.store.lastBuild(p):undefined
      let downloadLog:string|undefined
      if(p&&a.hardware&&typeof result?.data?.logPath==="string"){
        const file=result.data.logPath
        if(pathKey(path.dirname(file))===pathKey(path.join(this.store.folder(p),"logs"))&&/^[a-f0-9-]{36}\.uv4$/i.test(path.basename(file))&&fs.existsSync(file))
          downloadLog=fs.readFileSync(file).toString("base64")
      }
      this.vault.write(run,evidence,{...key,tool,project:run.project,target:run.target,at:Date.now(),args:a.args,
        before:before.stamp,after:after.stamp,result,build,downloadLog,extra:a.extra,binding:op.binding,
        copy:a.copy?{project:projectId(a.copy),target:a.copy.active,stamp:snapshot(this.store,a.copy).stamp}:undefined,
        image:a.image?"data:image/"+(path.extname(a.image).slice(1).replace("jpg","jpeg"))+";base64,"+fs.readFileSync(a.image).toString("base64"):undefined})
      const record={evidence,summary,stamp:after.stamp,board}
      await this.client.call("finish",{...key,status:uncertain?"unknown":!op.sent?"cancelled":failed?"failed":"completed",result:record,reason:uncertain?"驱动是否结束尚未核实":failed?summary:""},epoch)
      finished=true
      run.lastEvidence=evidence
      if(uncertain)throw new RecoveryRequired("命令结果未知，未继续派发。请在任务中心核实")
      if(!a.local){
        run.checked=after
        if(!run.exit)await this.client.call("checkpoint",{...ids(run),state:run.state??{},snapshot:after},epoch)
      }
      assertLive(run)
      return value
    }catch(e){
      if(!finished&&epoch===this.client.epoch)await this.client.call("finish",{...key,status:op.sent&&!returned?"unknown":op.sent?"failed":"cancelled",reason:msg(e).slice(0,500)},epoch).catch(()=>{})
      if(!finished&&op.sent&&!returned&&(a.hardware||a.write||a.build||a.debug))throw new RecoveryRequired("命令结果待核对。"+msg(e))
      throw e
    }finally{run.hold=false}
  }
}

let runtime:TaskRuntime|undefined
export function installRuntime(value:TaskRuntime){runtime=value}
export function currentRuntime(){
  if(!runtime)throw Error("任务核心未安装")
  return runtime
}
export function inExecution(){return execution.getStore()}
export function activeHardware(){return operation.getStore()?.hardware===true}
function assertLive(run:Run){
  run.controller.signal.throwIfAborted()
  if(run.exit||run.epoch!==currentRuntime().client.epoch)throw Error("任务暂停、中断或已交由人工处理")
}
export async function grantCheck(scope:string,erase=false,download=false,session="",binding?:object){
  const op=operation.getStore()
  if(!op?.hardware)throw Error("硬件授权缺少独立操作")
  assertLive(op.run)
  op.scope=scope
  op.binding=binding
  return currentRuntime().client.call<boolean>("grantCheck",{...opIds(op),scope,erase,download,session:session?sha(session):""},op.run.epoch)
}
export function coreApproval(confirmed:boolean,reusable:boolean,generation:number){
  const op=operation.getStore()
  if(!op?.hardware||!op.scope||generation!==op.run.scopeGeneration)throw Error("硬件授权已失效")
  op.approval={confirmed,reusable,generation}
}
export function revokeCore(){
  const run=inExecution()
  if(run)void currentRuntime().control(run.taskId,"revoke","连接、授权或操作状态变化").catch(()=>{})
}
export function checkDriverDispatch(method:string){
  if(!runtime||!["build","flash","enterDebug","exitDebug","run","pause","reset","step","setBreakpoint","clearBreakpoint"].includes(method))return
  const op=operation.getStore()
  if(!op?.sent||op.uncertain)throw Error("驱动未取得本次派发许可")
  assertLive(op.run)
  if(method!=="build"&&(!op.hardware||op.approval?.generation!==op.run.scopeGeneration))throw Error("硬件授权已撤销，停止后续命令")
}
export function markUncertain(){
  const op=operation.getStore()
  if(op?.sent)op.uncertain=true
}
export async function dispatchCore(){
  const op=operation.getStore()
  if(!op){if(runtime)throw Error("核心未准备操作");return}
  const {run,approval}=op
  assertLive(run)
  if(op.hardware&&(!approval||approval.generation!==run.scopeGeneration))throw Error("硬件操作未获独立授权")
  const key={...opIds(op),scope:op.scope}
  const core=currentRuntime().client
  await core.call("authorize",{...key,allowed:true,confirmed:approval?.confirmed,reusable:approval?.reusable},run.epoch)
  assertLive(run)
  if(op.hardware&&approval?.generation!==run.scopeGeneration)throw Error("硬件授权已撤销")
  await core.call("dispatch",key,run.epoch)
  op.sent=true
  assertLive(run)
  if(op.hardware&&approval?.generation!==run.scopeGeneration)throw Error("派发时已撤销授权，未调用驱动")
}
export async function guardedOperation<T>(tool:string,a:Args,fn:()=>Promise<T>){
  if(!runtime)return fn() // 单独运行领域模块的单元测试不创建 Electron 应用。
  return runtime.do(tool,a,fn)
}
export function saveCycle(state:unknown){return runtime?.checkpoint(state)}
export function runAgent<T>(taskId:string,p:Project|undefined,goal:string,controller:AbortController,restore:boolean,
  fn:()=>Promise<T>,end:()=>{action:Action;reason?:string}){
  return runtime?runtime.begin(taskId,p,goal,controller,restore,fn,end):fn()
}
export function manualTask<T>(p:Project,tool:string,controller:AbortController,args:Args,fn:()=>Promise<T>){
  let failed=false
  return runAgent(randomUUID(),p,"手动 · "+tool,controller,false,async()=>{
    const result=await guardedOperation(tool,args,fn)
    failed=(result as any)?.ok===false||(result as any)?.passed===false
    return result
  },()=>({action:controller.signal.aborted?"stop":failed?"fail":"complete"}))
}
export function invalidateBuild(p:Project,store:Store){
  const key=rollbackKey(p)
  const ids=[...new Set([p.active,...p.targets.map(t=>t.id)])].flatMap(active=>{
    const b=store.lastBuild({...p,active})
    return b?[b.id]:[]
  })
  const old=store.get<{epoch:number;blocked:string[]}>(key,{epoch:0,blocked:[]})
  store.set(key,{epoch:old.epoch+1,blocked:[...new Set([...old.blocked,...ids])]})
  if(runtime)for(const run of runtime.active.values())if(run.project===projectId(p))
    void runtime.control(run.taskId,"revoke","源码回滚，固件与授权需重新核验").catch(()=>{})
}
export function requireFreshBuild(p:Project,store:Store,id:string){
  if(store.get<{blocked:string[]}>(rollbackKey(p),{blocked:[]}).blocked.includes(id))throw Error("源码已回滚，请重新构建后再下载")
}
export async function readEvidence(id:unknown,offset:unknown){
  const run=inExecution()
  if(!run||typeof id!=="string"||typeof offset!=="number")throw Error("证据引用无效")
  const rt=currentRuntime(),task=await rt.inspect(run.taskId,run.p)
  assertLive(run)
  const op=task.operations.find(row=>row.operationId===id)
  if(op?.result?.stamp!==snapshot(rt.store,run.p).stamp)throw Error("现场已变化，不能复用旧证据")
  return rt.vault.page(task,id,offset,true,run.p?.root)
}
export function selectionChanged(p:Project){
  if(runtime)for(const run of runtime.active.values()){
    if(run.p?.token===p.token)void runtime.control(run.taskId,"revoke","工作台切换了工程或目标").catch(()=>{})
  }
}

