import path from "node:path"
import fs from "node:fs"
import { randomBytes, randomUUID, createHash } from "node:crypto"
import { z } from "zod"
import { categories, kinds, type Feedback, type SupportView, type Channel } from "../shared/support"
import type { Store } from "./store"
import { ensure } from "./files"

const field=(n:number)=>z.string().trim().min(1).max(n)
const channel=z.enum(["stable","beta"])
const digest=z.string().regex(/^[0-9a-f]{64}$/)
const command=z.discriminatedUnion("action",[
  z.strictObject({action:z.literal("list")}),
  z.strictObject({action:z.literal("diagnostics")}),
  z.strictObject({action:z.literal("submit"),ticket:z.strictObject({
    kind:z.enum(kinds),module:field(50),title:field(100),body:field(4000),version:z.string().max(100),
    submission:z.strictObject({category:z.enum(categories),author:field(60),scope:field(200),verification:field(300)}).optional(),
    diagnostics:field(16000).optional(),
    screenshot:z.string().max(2800000).regex(/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/).optional()
  }).refine(t=>t.kind==="公共资源审核"?!!t.submission&&!t.diagnostics&&!t.screenshot:!t.submission)}),
  z.strictObject({action:z.literal("refresh"),id:z.uuid()}),
  z.strictObject({action:z.literal("remove"),id:z.uuid()}),
  z.strictObject({action:z.literal("check"),channel}),
  z.strictObject({action:z.literal("download"),channel,seq:z.int(),digest})
])
const response=z.object({status:field(30),reply:z.string().max(1000)})
const metadata=z.object({seq:z.int().positive(),channel,version:field(64),notes:field(3000),
  file:z.string().max(120).regex(/^[A-Za-z0-9_-][A-Za-z0-9_.-]*\.exe$/),digest})
type Row={id:string;secret:string;ticket:Feedback;pending:boolean;status:string;reply:string;server:string}
type Vault=Pick<typeof import("electron").safeStorage,"encryptString"|"decryptString"|"isEncryptionAvailable">
const key="maintenance/tickets"

const eventKey="maintenance/events"
const eventLine=/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z (Agent|IDE|应用) (启动|窗口异常退出|窗口内存不足|窗口无响应|构建|调试|下载|工程|反馈|软件回放|会话|版本管理) (正常|未完成|异常)$/
function events(store:Store){
  const rows=store.get<unknown>(eventKey,[])
  return Array.isArray(rows)?rows.filter(x=>typeof x==="string"&&eventLine.test(x)).slice(-50):[]
}
// 只记录固定分类，不拼接异常原文、命令参数、项目路径或用户输入。
export function recordEvent(store:Store,area:"Agent"|"IDE"|"应用",action:string,result:"正常"|"未完成"|"异常"){
  const line=new Date().toISOString()+" "+area+" "+action+" "+result
  if(!eventLine.test(line))return
  try{store.set(eventKey,[...events(store).slice(-49),line])}
  catch{console.warn("本机诊断记录不可用")}
}
export class Support {
  private busy=false
  private origin=""
  constructor(private store:Store,private vault:Vault,service:string){
    if(service){
      try{
        const u=new URL(service)
        if(u.protocol==="https:" && u.href===u.origin+"/")this.origin=u.origin
      }catch{ /* 无效地址不影响本地工程 */ }
    }
  }
  private list(){return this.store.get<Row[]>(key,[])}
  private view():SupportView{
    return {origin:this.origin,tickets:this.list().map(({id,ticket,pending,status,reply})=>({id,...ticket,pending,status,reply}))}
  }
  private async latest(ch:Channel){
    const r=await fetch(this.origin+"/updates/"+ch,{redirect:"error",signal:AbortSignal.timeout(10000)})
    if(!r.ok)throw Error("无法获取版本信息")
    const info=metadata.nullable().parse(await r.json())
    if(info && info.channel!==ch)throw Error("渠道与请求不符")
    return info
  }
  async run(input:unknown):Promise<SupportView>{
    const op=command.parse(input)
    if(op.action==="list")return this.view()
    if(op.action==="diagnostics")return {...this.view(),diagnostics:[
      "系统 "+process.platform+" "+process.arch,"Electron "+(process.versions.electron||"未加载")+" · Node "+process.versions.node,
      ...events(this.store)
    ].join("\n")}
    if(this.busy)throw Error("上一次维护操作仍在进行。")
    this.busy=true
    try{
      const rows=this.list()
      if(op.action==="remove"){
        this.store.set(key,rows.filter(x=>x.id!==op.id))
        return this.view()
      }
      if(!this.origin)throw Error("尚未配置公司管理服务，请保留草稿。")
      if(op.action==="check"||op.action==="download"){
        const update=await this.latest(op.channel)
        if(op.action==="check")return {...this.view(),update}
        if(!update||update.seq!==op.seq||update.digest!==op.digest)throw Error("推送已暂停或版本已变，请重新检查。")
        const folder=await this.download(update)
        return {...this.view(),folder,update}
      }
      if(!this.vault.isEncryptionAvailable())throw Error("无法保护反馈凭据，已停止。")
      if(op.action==="submit"){
        rows.unshift({id:randomUUID(),secret:this.vault.encryptString(randomBytes(32).toString("hex")).toString("base64"),
          server:this.origin,ticket:op.ticket,status:"待提交",reply:"",pending:true})
        this.store.set(key,rows)
      }
      const row=op.action==="submit"?rows[0]:rows.find(x=>x.id===op.id)
      if(!row||row.server!==this.origin)throw Error("请使用原反馈服务查询此记录。")
      const receipt=this.vault.decryptString(Buffer.from(row.secret,"base64"))
      try{
        const res=await fetch(this.origin+"/tickets/"+row.id,{
          headers:{"X-Receipt":receipt,"Content-Type":"application/json"},redirect:"error",signal:AbortSignal.timeout(10000),
          method:row.pending?"PUT":"GET",body:row.pending?JSON.stringify(row.ticket):undefined
        })
        if(res.status===422&&row.pending){
          row.status="内容未通过检查，请修改后重新提交"
          this.store.set(key,rows)
          return this.view()
        }
        if(!res.ok)throw Error()
        Object.assign(row,response.parse(await res.json()),{pending:false})
      }catch{
        if(!row.pending)throw Error("查询失败，已保留上次结果。")
        row.status="未确认送达，请重试"
      }
      this.store.set(key,rows)
      return this.view()
    }finally{this.busy=false}
  }

  // 仅下载已确认的渠道包，核验后交给用户。切换版本由现有安装器在程序退出后负责。
  private async download(update:z.infer<typeof metadata>){
    const folder=ensure(path.join(this.store.data,"updates",randomUUID()))
    const temp=path.join(folder,"download.part")
    try{
      const res=await fetch(this.origin+"/packages/"+update.file,{redirect:"error",signal:AbortSignal.timeout(900000)})
      if(!res.ok||!res.body)throw Error()
      const hash=createHash("sha256")
      const handle=await fs.promises.open(temp,"wx")
      try{
        const reader=res.body.getReader()
        while(true){
          const {value,done}=await reader.read()
          if(done)break
          hash.update(value)
          await handle.writeFile(value)
        }
      }finally{await handle.close()}
      if(hash.digest("hex")!==update.digest)throw Error()
      const latest=await this.latest(update.channel)
      if(latest?.seq!==update.seq||latest.digest!==update.digest)throw Error()
      await fs.promises.rename(temp,path.join(folder,update.file))
      return folder
    }catch{
      await fs.promises.rm(temp,{force:true})
      throw Error("下载、完整性核验或渠道复核失败。当前安装保持不变。")
    }
  }
}
