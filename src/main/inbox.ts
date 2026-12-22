import {z} from "zod"
import type {AgentIndex,AgentMessage,AgentProject,TaskSummary,MemoryItem} from "../shared/agent"
import {sameProject} from "../shared/agent"
import {day,triggers,closed,type Letter,type MailView,type Topic,type Trigger} from "../shared/inbox"
import type {Build,Project,Report} from "../shared/types"
import type {LearningView} from "../shared/learning"
import {reviewedBatches} from "./learning"
import {conflictGroups} from "./memoryConflict"
import type {Library} from "../shared/sharedResources"
import type {StandardReport} from "../shared/product"
import {listMaterials,verifyMaterial} from "./materials"
import {sha} from "./files"
import type {Store} from "./store"

const request=z.union([
  z.strictObject({action:z.enum(["list","quiet"])}),
  z.strictObject({action:z.literal("brief"),date:z.iso.date().optional()}),
  z.strictObject({action:z.enum(["read","unread","pin","done","ignore","archive","reopen","snooze","accept","create","note","link"]),
    id:z.string().length(64),evidence:z.string().length(64),alarm:z.union([z.enum(triggers),z.number().int().positive().max(8640000000000000)]).optional(),
    note:z.string().trim().max(2000).optional()})
])
const key="agent/inbox/v1"
const hash=(...args:unknown[])=>sha(JSON.stringify(args))
const scope=(p?:AgentProject)=>p?[p.uid,p.root,p.entry]:[]
const origin=({entry,uid,root,active,title}:AgentProject)=>({entry,uid,root,active,title})
type Data={rows:Record<string,Letter>;quiet:boolean;hidden?:string; library?:Record<string,number>;learning?:string}
const time=()=>new Date().toISOString()
function wake(row:Letter){
  row.phase=row.resume||"待处理";row.read=false;delete row.alarm;delete row.resume
}
function finish(row:Letter){
  if(!closed(row))row.phase="已完成"
  row.resolved=true;delete row.alarm;delete row.resume
}

// 仅保存处理状态和可回访的摘要，不复制对话、源文件、资料正文或模型密钥。
export class Inbox {
  private data:Data
  private before:string
  private issues=new Map<string,string>()
  constructor(private store:Store){
    this.data=store.get<Data>(key,{rows:{},quiet:false})
    this.before=JSON.stringify(this.data)
  }
  private get rows(){return Object.values(this.data.rows)}
  save(){
    const next=JSON.stringify(this.data)
    if(next===this.before)return
    this.store.set(key,this.data)
    this.before=next
  }
  private add(group:string,identity:unknown,proof:unknown,stamp:string,topic:Topic,at=time()){
    const id=hash(scope(topic.project),group,identity),evidence=hash(proof)
    const old=this.data.rows[id]
    if(old&&old.stamp===stamp&&old.evidence===evidence&&!old.resolved)return old
    const changed=old&&old.evidence!==evidence
    const reset=!old||changed||old.resolved
    const verified=group==="build"||group==="reports"
    const row:Letter={...old,...topic,id,evidence,group,stamp,first:old?.first||at,last:at,
      count:(old?.count||0)+1,phase:reset?topic.priority===3?"通知":"待处理":old.phase}
    if(reset){
      row.read=false;row.recurrence=!!old?.resolved||(verified&&old?.priority===3&&topic.priority!==3);row.resolved=false
      if(verified&&old&&topic.priority===3&&old.priority!==3)row.phase="已完成"
      delete row.alarm;delete row.resume
      if(old?.task)delete row.task
    }
    this.data.rows[id]=row
    return row
  }
  private reconcile(group:string,p:AgentProject|undefined,ids:Set<string>){
    for(const row of this.rows)if(row.group===group&&hash(scope(row.project))===hash(scope(p))&&!ids.has(row.id))finish(row)
  }
  scan(p:Project,r:StandardReport){
    const ids=new Set<string>()
    for(const f of r.findings){
      const flash=f.category==="partition"
      const effect=f.message.startsWith("源码编号")?"程序里的编号和文件名不一致，可能影响设备识别和升级。先核对历史版本，不能只按文件名改编号。":
        f.message.startsWith("旧研发版本")?"旧程序保留了研发版本字段。按新标准，如果有这个寄存器，应保留地址并固定返回 0。":
        f.category==="version"?"版本和编号决定设备如何识别程序。改之前请核对升级规则。":
        f.category==="entry"?"工程入口决定打开哪些文件以及编译哪个目标。":
        f.category==="structure"?"移动文件可能让编译器找不到依赖，先核实文件路径和引用。":
        "这是本机结构检查的结果，请核实依据后再改动工程。"
      const title=(f.role?f.role.toUpperCase()+" · ":"")+f.message
      const row=this.add("checks",[f.category,f.role,f.path,f.message],f,r.checkedAt,{
        kind:f.level==="info"?"AI 建议":"工程风险",priority:f.level==="error"?0:f.level==="info"?3:1,
        title,project:origin(p),source:"工程检查",sourceId:f.path,advice:f.action,
        detail:[flash?"请核对芯片容量与实际链接范围。仅凭配置不能判定固件越界。":
          f.missingInclude?"编译器在此路径找不到头文件，可能是旧配置，也可能缺少依赖。":
          f.unlisted?"这些文件没有直接参与当前编译，可能被其他文件引用。先确认用途，避免误删或重复编译。":
          effect,f.path,...(f.unlisted||[]).slice(0,30)].join("\n")
      },r.checkedAt)
      ids.add(row.id)
    }
    this.reconcile("checks",p,ids)
    this.materials(p)
  }
  materials(p:Project){
    const k=hash(scope(p),"materials")
    try{
      const latest=new Set<string>(),ids=new Set<string>()
      for(const m of listMaterials(p)){
        const id=hash(m.kind,m.title,m.sheet)
        if(latest.has(id))continue
        latest.add(id)
        const row=this.add("materials",id,[m.digest,m.id],m.id,{
          kind:m.kind==="需求"?"产品需求":m.kind==="反馈"?"问题反馈":"资源与系统",priority:1,
          project:origin(p),title:m.title,deadline:m.deadline,source:(m.origin?"飞书导入 · ":"本地导入 · ")+m.kind,sourceId:m.id,
          detail:[m.author&&"提出人　"+m.author,"版本　"+m.revision,m.summary,m.file,m.sheet,m.origin].filter(Boolean).join("\n"),
          advice:m.kind==="协议"?"核对版本差异和地址表，再决定是否修改协议。":"先确认现象、适用范围和验收条件。缺少信息时先整理补充问题。"
        },m.time)
        ids.add(row.id)
      }
      this.reconcile("materials",p,ids);this.issues.delete(k)
    }catch{this.issues.set(k,p.title+" 的资料索引读取失败，请在需求与协议中核对。")}
  }
  records(p:Project){
    for(const target of p.targets){
      const q={...p,active:target.id}
      const build=this.store.history<Build>(q,"build",30).find(b=>!b.cancelled&&["build","rebuild"].includes(b.action))
      if(build){
        const errors=build.issues.slice(0,6).map(d=>d.file+"("+d.line+") "+d.text).join("\n")
        const row=this.add("build",target.id,build.passed?"ok":errors||build.log.slice(-600),build.id,{
          project:origin(q),target:target.id,source:"构建记录",sourceId:build.id,kind:"研发任务",priority:build.passed?3:1,
          title:target.name+(build.passed?" · 构建通过":" · 构建失败"),
          detail:build.passed?"仅代表此批次编译结果，不代表实物通过。":errors||build.log.slice(-600),advice:"核对本批次构建日志与源文件。"
        },build.time)
        if(build.passed&&row.task)delete row.task
      }
      const seen=new Set<string>()
      for(const t of this.store.history<Report>(q,"test",60)){
        const name={replay:"软件回放",bench:"实物测试",simulation:"模拟测试"}[t.type]
        const identity=[t.target,t.type,t.plan,t.scope,t.planHash]
        const id=hash(identity)
        if(seen.has(id)||t.status==="cancelled")continue
        seen.add(id)
        const passed=t.passed&&(!t.status||t.status==="pass")&&!t.notRun
        const failures=t.cases.filter(c=>!c.ok).slice(0,8).map(c=>c.name+"　预期 "+c.expected+"，实际 "+c.actual)
        this.add("reports",identity,[passed,failures,t.status],t.id,{
          project:origin(q),target:target.id,source:name,sourceId:t.id,kind:"测试验证",priority:passed?3:1,
          title:target.name+" · "+name+(passed?"通过":"待核对"),
          detail:[t.plan,...failures,"批次 "+t.id].join("\n").slice(0,1800),
          advice:passed?"查看对应批次报告，注意核对当前工程是否已变化。":"请核对报告中的未执行项、测试条件和失败记录。"
        },t.time)
      }
    }
  }
  library(view:Library){
    const versions=this.data.library??={}
    for(const file of view.files){
      const old=versions[hash(file.name)]
      if(old!==undefined&&old<file.revision)this.add("library",file.name,file.revision,String(file.revision),{
        kind:"资源与系统",priority:3,source:"公共资源",title:file.name+" 已更新",sourceId:file.id,
        detail:"公共库 r"+old+" → r"+file.revision+" · "+file.bytes+" 字节",
        advice:"进入资源中心核对资料后手动下载。不会自动替换工程文件。"
      })
      versions[hash(file.name)]=file.revision
    }
  }
  signal(p:AgentProject,event:Trigger){
    let due=0
    for(const row of this.rows)if(row.alarm===event&&sameProject(p,row.project)){wake(row);due++}
    this.save()
    return due
  }
  success(p:Project|undefined,op:string){
    const row=this.data.rows[hash(scope(p),"system",op)]
    if(row)finish(row)
  }
  failure(p:Project|undefined,op:string){
    const name=op==="library"?"公共资源同步":op==="svnPublish"?"SVN 归档":"模型请求"
    this.add("system",op,op,time(),{project:p&&origin(p),source:name,kind:"资源与系统",priority:1,
      title:name+"未完成",detail:"请求未完成，请回到原页面核对原因。",advice:"先确认网络、权限及本地状态，再决定是否重试。"})
  }

  linkFinding(p:Project,path:string,title:string,id:string){
    const r=this.rows.find(x=>x.group==="checks"&&x.project&&sameProject(x.project,p)&&x.sourceId===path&&x.title===title&&!x.resolved)
    if(r){r.task=id;r.phase="处理中";delete r.alarm;delete r.resume;this.save()}
  }
  private personal(){
    const dream=this.store.get<LearningView|undefined>("personal/dream/v1",undefined)
    const history=dream?reviewedBatches(dream,this.store):[]
    const daily=new Map<string,number>(),retained=new Set<string>()
    for(const b of history) {
      const date=day(new Date(b.completed))
      daily.set(date,(daily.get(date)||0)+1)
      if(daily.get(date)===1){
        const summary=this.add("learning",date,date,b.id,{
          source:"个人 API 学习",kind:"知识学习",priority:3,title:date+" 学习简报",sourceId:b.id,
          detail:b.model+" · 实际费用以服务商账单为准。",advice:"打开学习记录查看该日的最新批次。"
        },b.completed)
        retained.add(summary.id)
      }
      if(b.id.startsWith("legacy-")&&!/冲突|需要确认|建议新增|建议更新|待确认|建议修改/.test(b.result))continue
      const id=hash([],"review",b.id)
      retained.add(id)
      if(b.dismissed||b.adopted){
        const row=this.data.rows[id]
        if(row)finish(row)
      }else this.add("review",b.id,b.id,b.completed,{
        source:"个人 API 学习",kind:"知识学习",priority:2,title:"请审阅学习建议",sourceId:b.id,
        detail:b.model+" · "+new Date(b.completed).toLocaleString()+" · "+b.id.slice(0,8),
        advice:"核实原文和来源后再采纳。未审核的建议不会写入记忆。"
      },b.completed)
    }
    for(const row of this.rows){
      if(!["review","learning"].includes(row.group))continue
      if(!retained.has(row.id)){delete this.data.rows[row.id];continue}
      if(row.group==="learning"){
        const date=day(new Date(row.last))
        if(dream?.batches)row.count=daily.get(date)||1
        row.title=date+" 学习简报 · "+row.count+" 批"
      }
    }
    const groups=conflictGroups(this.store.get<(MemoryItem&{text:string})[]>("agent/assistant-memories/v1",[]))
    const conflicts=new Set<string>()
    for(const [id,items] of groups)if(items.length>1){
      const {origin:project,title}=items[0]
      conflicts.add(this.add("memory",id,items.map(x=>x.time),items[0].time,{
        project,source:"助理记忆",kind:"知识学习",priority:2,title:"核对记忆 · "+title,
        detail:"同一范围内发现不同记录，需核对是否矛盾。\n"+items.map(x=>x.title).join("\n"),advice:"核对适用条件和来源，再决定保留或纠正。"
      }).id)
    }
    for(const row of this.rows)if(row.group==="memory"&&!conflicts.has(row.id))finish(row)
  }
  private sync(index:AgentIndex){
    const tasks=new Map(index.tasks.map(t=>[t.id,t]))
    // 旧索引没有派发标志，按已存在的父子关系识别；新索引以后续普通提问为准。
    const parents=new Set(index.tasks.map(t=>t.dispatchedBy).filter(Boolean))
    const delegated=new Map<string,TaskSummary|undefined>()
    const activeChild=(task:TaskSummary)=>{
      if(task.status!=="done"||!(task.dispatchOnly??parents.has(task.id)))return undefined
      if(delegated.has(task.id))return delegated.get(task.id)
      const messages=this.store.get<{messages:AgentMessage[]}>("agent/task/"+task.id,{messages:[]}).messages
      const index=messages.findLastIndex(m=>m.role==="用户")
      const id=index<0?undefined:messages.find((m,i)=>i>index&&m.dispatch)?.dispatch
      const child=id?tasks.get(id):undefined
      // 几个后台任务可能乱序结束。跟随最新提问的派发卡，不能用最后完成的任务推断。
      const linked=child?.dispatchedBy===task.id&&child.entry===task.entry&&child.target===task.target&&
        (!task.entry||sameProject(task,child))?child:undefined
      delegated.set(task.id,linked)
      return linked
    }
    const bound=new Set<string>()
    for(const row of this.rows){
      if(typeof row.alarm==="number"&&row.alarm<=Date.now())wake(row)
      if(row.group==="tasks"){
        const t=tasks.get(row.sourceId!)
        if(!t){delete this.data.rows[row.id];continue}
        if(t.archived||t.status==="idle")finish(row)
      }
      if(!row.task)continue
      const t=tasks.get(row.task)
      if(!t){delete row.task;if(!closed(row))wake(row);continue}
      bound.add(t.id)
      const child=activeChild(t)
      if(child)bound.add(child.id)
      if(closed(row)||row.alarm)continue
      const status=child?.status??(t.status==="done"&&t.dispatchOnly?"interrupted":t.status)
      const next=status==="done"?"待验证":status==="running"?"处理中":status==="idle"?"已接受":"待处理"
      if(row.phase!==next){row.phase=next;row.read=false}
    }
    for(const t of tasks.values()){
      if(bound.has(t.id)||t.status==="done"&&(t.dispatchOnly??parents.has(t.id))){
        const source=t.entry?index.projects.find(x=>sameProject(t,x)):undefined
        delete this.data.rows[hash(scope(source),"tasks",t.id)]
        continue
      }
      if(t.archived||t.status==="idle")continue
      const p=t.entry?index.projects.find(x=>sameProject(t,x)):undefined
      if(t.entry&&!p)continue
      const states={waiting:"等待审阅",failed:"执行失败",interrupted:"执行中断",stopped:"已停止",copy:"等待应用",running:"执行中",done:"已完成"}
      const status=states[t.status]
      const existing=this.data.rows[hash(scope(p),"tasks",t.id)]
      if(!existing&&t.status==="running")continue
      const row=this.add("tasks",t.id,t.status,t.status,{
        kind:t.status==="copy"?"AI 建议":"研发任务",priority:t.status==="done"||t.status==="running"?3:t.status==="stopped"?2:1,
        title:t.title,project:p&&origin(p),target:t.target,source:status,sourceId:t.id,
        detail:status+" · "+(t.target||"普通会话")+"\n"+(t.queued?"排队 "+t.queued+" 条。":"")+"可查看原会话、操作记录和代码变更。",
        advice:"先核对当前文件与任务进度。打开会话不会自动执行操作。"
      },t.updated)
      row.title=t.title
      if(t.status==="running"&&!closed(row)&&!row.alarm)row.phase="处理中"
    }
    this.personal()
  }
  command(raw:unknown,index:AgentIndex,p:Project|undefined,busy:boolean,create:(title:string,project?:Project)=>TaskSummary):MailView{
    const op=request.parse(raw)
    this.sync(index)
    const visible=(r:Letter)=>!r.project||index.projects.some(x=>sameProject(r.project!,x)&&!x.archived)
    let created:TaskSummary|undefined
    if(op.action==="quiet")this.data.quiet=!this.data.quiet
    if(op.action==="brief")this.data.hidden=op.date||day()
    if("id" in op){
      const r=this.data.rows[op.id]
      if(!r||!visible(r)||r.evidence!==op.evidence)throw Error("事项已变化，请刷新后再处理。")
      switch(op.action){
        case "link":{
          const t=index.tasks.find(t=>t.id===op.note)
          if(!p||!t||r.group!=="checks"||!sameProject(p,r.project)||!sameProject(t,p)||t.target!==p.active)throw Error("无法确认事项和任务的来源。")
          this.linkFinding(p,r.sourceId!,r.title,t.id)
          break
        }
        case "read":case "unread":r.read=op.action==="read";break
        case "pin":r.pin=!r.pin;break
        case "note":r.note=op.note;break
        case "done":case "ignore":case "archive":
          r.phase=op.action==="done"?"已完成":op.action==="ignore"?"已忽略":"已归档"
          delete r.alarm;delete r.resume;r.read=true;break
        case "snooze":
          if(!op.alarm||closed(r)||(typeof op.alarm==="number"?op.alarm<=Date.now():!r.project))throw Error("请选择将来时间或当前项目的事件。")
          r.resume??=r.phase==="通知"?"待处理":r.phase;r.alarm=op.alarm;r.phase="稍后处理";break
        case "reopen":wake(r);r.resolved=false;break
        case "create":case "accept":{
          if(closed(r)||r.task||r.group==="tasks")throw Error("请打开已有任务或重新打开事项。")
          if(r.project&&(!sameProject(r.project,p)||!p||r.target&&r.target!==p.active))throw Error("请重新核对来源项目与目标。")
          if(r.group==="materials"&&p)verifyMaterial(p,r.sourceId!)
          created=create(r.title,r.project?p:undefined)
          r.task=created.id;r.note=op.note;r.phase="已接受";delete r.alarm;delete r.resume;r.read=true
          break
        }
      }
    }
    this.save()
    return {rows:this.rows.filter(visible),created,quiet:this.data.quiet,hidden:this.data.hidden,busy,issue:[...this.issues.values()].join("　")}
  }
}
