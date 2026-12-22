import path from "node:path"
import fs from "node:fs/promises"
import {randomUUID} from "node:crypto"
import {z} from "zod"
import type {Store} from "./store"
import type {AgentIndex,AgentTask} from "../shared/agent"
import type {Activity,Space,SpaceRow} from "../shared/settings"

export function activity(store:Store,index:AgentIndex) {
  const rows=store.get<Activity[]>("styleTrials",[])
  const names=new Map(index.projects.map(p=>[store.key(p),p.title]))
  const asked=new Set<string>()
  for(const t of index.tasks){
    const task=store.get<AgentTask|undefined>("agent/task/"+t.id,undefined)
    if(!task)continue
    const project=index.projects.find(p=>p.uid===t.uid && p.root===t.root)?.title||t.root||"全局"
    const base={project,title:t.title,task:t.id}
    let calls=0,input=0,output=0,cached=0
    for(const m of task.messages) {
      // 会话分支保留原始问题和时间，不把复制出的历史轮次计作新活动。
      if(m.role==="用户"&&!m.evidence){
        const key=JSON.stringify([t.root,m.time,m.text])
        if(!asked.has(key))rows.push({...base,kind:"提问",time:m.time})
        asked.add(key)
      }
      for(const r of m.receipts||[]){
        rows.push({...base,kind:"请求",...r,calls:1})
        if(r.input!=null){calls++;input+=r.input;output+=r.output||0;cached+=r.cached||0}
      }
    }
    const u=t.usage
    if(u&&u.calls>calls)rows.push({...base,time:"",kind:"历史汇总",legacy:true,source:"未知",calls:u.calls-calls,
      input:u.input-input,output:u.output-output,cached:u.cached==null?undefined:u.cached-cached})
  }
  for(const r of store.activity()){
    rows.push({project:names.get(String(r.project))||"未登记项目",kind:r.kind==="build"?"编译":"实物测试",
      title:String(r.target),time:String(r.time)})
  }
  return rows.sort((a,b)=>b.time.localeCompare(a.time))
}

const command=z.discriminatedUnion("action",[
  z.strictObject({action:z.literal("preview"),days:z.int().min(0).max(3650),project:z.string().max(1024).optional()}),
  z.strictObject({action:z.literal("clear"),ticket:z.uuid()})
])
// 只清理由 AmbAI 在用户数据目录内生成的语言服务索引。预览不接受调用方指定路径。
export class DiskView {
  private last?:{view:Space;days:number;project?:string}
  constructor(private store:Store,private base:string){}
  async run(raw:unknown,index:AgentIndex,busy:()=>boolean){
    const op=command.parse(raw)
    if(op.action==="preview")return this.scan(index,op.days,op.project)
    const prev=this.last
    this.last=undefined
    if(!prev||prev.view.ticket!==op.ticket||busy())throw Error("预览已过期或工作台忙，请结束任务后重新预览。")
    const data=this.store.data
    const registered=new Set(index.projects.map(p=>this.store.key(p)))
    const physical=await fs.realpath(data)
    for(const f of prev.view.files){
      const relative=path.relative(data,f.path)
      if(!registered.has(relative.split(path.sep)[1]))
        throw Error("已停止清理，请重新核对缓存。")
      const stat=await fs.lstat(f.path)
      if(!stat.isFile()||stat.nlink!==1||stat.size!==f.size||stat.mtimeMs!==f.mtime||
          path.resolve(await fs.realpath(f.path)).toLowerCase()!==path.resolve(physical,relative).toLowerCase()||busy())
        throw Error("缓存已变化或正在使用，请重新预览。")
      await fs.unlink(f.path)
    }
    return this.scan(index,prev.days,prev.project)
  }
  private async scan(index:AgentIndex,days:number,project?:string){
    const view:Space={ticket:randomUUID(),rows:[],files:[],skipped:0}
    const cutoff=Date.now()-days*86400000
    const data=this.store.data
    void cutoff
    async function walk(file:string,row:SpaceRow){
      try{
        const s=await fs.lstat(file)
        if(s.isSymbolicLink()){view.skipped++;return}
        if(s.isDirectory()){
          for(const child of await fs.readdir(file))await walk(path.join(file,child),row)
        }else if(s.isFile()){
          row.size+=s.size
        }
      }catch{view.skipped++}
    }
    async function add(project:string,kind:string,file:string){
      const row={project,kind,path:file,size:0,eligible:0,count:0}
      view.rows.push(row);await walk(file,row)
    }
    const names=new Map(index.projects.map(p=>[this.store.key(p),p.title]))
    for(const entry of await fs.readdir(data,{withFileTypes:true})){
      const file=path.join(data,entry.name)
      if(entry.name==="projects"&&entry.isDirectory()&&!entry.isSymbolicLink()){
        for(const proj of await fs.readdir(file,{withFileTypes:true})){
          if(!proj.isDirectory()||proj.isSymbolicLink()){view.skipped++;continue}
          const root=path.join(file,proj.name),name=names.get(proj.name)||"其他项目 "+proj.name.slice(0,8)
          for(const part of await fs.readdir(root))await add(name,part,path.join(root,part))
        }
      }else await add("本机",entry.name.startsWith("next.sqlite")?"会话与记录":entry.name==="session"?"界面数据与登录":entry.name,file)
    }
    const seen=new Set<string>()
    for(const project of index.projects){
      if(seen.has(project.root.toLowerCase()))continue
      seen.add(project.root.toLowerCase())
      const root=path.join(project.root,".ambai")
      try{
        if((await fs.lstat(root)).isSymbolicLink()){view.skipped++;continue}
        for(const part of await fs.readdir(root))await add(project.title,part==="build"?"工程构建（保留）":"工程资料 · "+part,path.join(root,part))
      }catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")view.skipped++}
    }
    await add("本机","内置运行环境",path.join(this.base,"runtime"))
    if(project)view.files=view.files.filter(f=>view.rows.some(row=>row.project===project&&f.path.startsWith(row.path+path.sep)))
    this.last={view,days,project}
    return view
  }
}
