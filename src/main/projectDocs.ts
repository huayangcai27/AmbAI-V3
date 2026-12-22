import {shell} from "electron"
import fs from "node:fs"
import path from "node:path"
import { z } from "zod"
import type { Project } from "../shared/types"
import type { DocKind, DocResult, ProjectDoc } from "../shared/projectDocs"
import { atomic, decodeBytes, sha } from "./files"
import { restrictedFile, versionPath } from "./handoff"
import { listMaterials } from "./materials"
import type { Attachments } from "./attachments"

const types={readme:["md","txt"],table:["xlsx"],drawing:["pdf"],manual:["pdf","docx"]}
const kind=z.enum(["readme","table","drawing","manual"])
const file=z.string().min(1).max(2048)
const choice=z.object({file,digest:z.string().regex(/^[0-9a-f]{64}$/),revision:z.string().trim().min(1).max(100)})
const command=z.discriminatedUnion("action",[
  z.strictObject({action:z.literal("list")}),
  z.strictObject({action:z.literal("pdf"),file}),
  z.strictObject({action:z.literal("preview"),file,sheet:z.string().max(255).optional()}),
  choice.extend({action:z.literal("select")}).strict(),
  z.strictObject({action:z.literal("upload"),kind}),
  z.strictObject({action:z.literal("create"),body:z.string().trim().min(1).max(120000)})
])
const folder=".ambai/materials/common"
function bytes(source:string){
  const stat=fs.lstatSync(source)
  if(!stat.isFile()||stat.nlink!==1||!stat.size||stat.size>20*1024*1024)throw Error("请选择非空、无链接且不超过 20 MiB 的文件")
  return fs.readFileSync(source)
}
function classify(rel:string):DocKind|undefined{
  const name=path.posix.basename(rel)
  if(/(?:^|\/)(?:vendor|lib|libs|third.party|libraries|cmsis|drivers?|sdk|芯片手册|器件手册|数据手册|datasheets?|node_modules)(?:\/|$)/i.test(rel))return
  if(/^(?:readme|工程总览|项目说明|工程说明)(?:[._ -].*)?\.(md|txt)$/i.test(name)&&
    (!rel.includes("/")||/^(?:docs|doc文档|\.ambai\/knowledge)(?:\/工程说明\/(?:app|iap))?\/[^/]+$/i.test(rel)))return "readme"
  if(/\.xlsx$/i.test(name)&&/地址|点表|协议|寄存器|modbus|register/i.test(rel))return "table"
  if(/\.pdf$/i.test(name)&&/原理图|schematic/i.test(rel))return "drawing"
  if(/\.(pdf|docx)$/i.test(name)&&/说明书|产品手册|用户手册|user.manual/i.test(rel))return "manual"
}
function archive(p:Project,k:DocKind,name:string,b:Buffer){
  const ext=path.extname(name).slice(1).toLowerCase()
  if(!types[k].includes(ext)||/[\\/:*?"<>|]|^\.|^~\$/.test(name))throw Error("文件名或格式不符合所选资料类型")
  if(k==="readme")decodeBytes(b)
  else if(ext==="pdf"?!b.subarray(0,5).equals(Buffer.from("%PDF-")):
    !b.subarray(0,4).equals(Buffer.from([80,75,3,4]))||!b.includes(Buffer.from(ext==="xlsx"?"xl/workbook.xml":"word/document.xml")))
    throw Error("文件格式与扩展名不符")
  const rel=folder+"/"+k+"/"+sha(b)+"/"+name
  const target=versionPath(p.root,rel)
  if(!fs.existsSync(target))atomic(target,b)
  if(sha(bytes(target))!==sha(b))throw Error("归档内容已变化，请核对")
  return rel
}

// 只接受本次在当前工程重新枚举到的文件，禁止按渲染层给出的任意路径读取。
async function inventory(p:Project):Promise<DocResult>{
  const items:ProjectDoc[]=[]
  const add=(rel:string,name:string,k?:DocKind,revision?:string)=>{
    if(!k)return
    const number=name.match(/^(\d{4,6})[_ -]/)?.[1]
    const note=/\/(history|历史版本|历史)\//i.test(rel)?"历史版 · 待确认":
      number?"编号 "+number+" · 待确认":rel.startsWith(folder+"/")?"已归档 · 待确认":"候选 · 待确认"
    items.push({file:rel,name,kind:k,current:false,note,revision})
  }
  let notice="",count=0
  const dirs=[".",".ambai/knowledge",folder]
  for(const dir of dirs){
    const abs=versionPath(p.root,dir)
    if(!fs.existsSync(abs))continue
    for(const e of await fs.promises.readdir(abs,{withFileTypes:true})){
      if(++count>20000)break
      if(e.isSymbolicLink()||/^\.|^~\$|[\\:]/.test(e.name))continue
      const rel=path.posix.join(dir,e.name)
      if(e.isDirectory()){
        if((dir!=="."||/^(docs?|doc文档|文档|原理图|说明书|协议点表|地址表)$/i.test(e.name))&&
          !/^(vendor|libraries|芯片手册|器件手册|cmsis|node_modules|build|scripts|logs|backup)$/i.test(e.name))dirs.push(rel)
      }else if(e.isFile()){
        if(rel.startsWith(folder+"/")){
          const [,k,digest,name]=rel.slice(folder.length).split("/")
          if(name===e.name&&kind.safeParse(k).success&&/^[a-f0-9]{64}$/.test(digest))add(rel,name,k as DocKind)
        }else if(rel.startsWith(".ambai/knowledge/")||!restrictedFile(rel))add(rel,e.name,classify(rel))
      }
    }
    if(count>20000){notice="目录较大，仅检查前 20000 项。";break}
  }
  for(const m of listMaterials(p)){
    const rel=".ambai/materials/"+m.id+"/source"+path.extname(m.file).toLowerCase()
    add(rel,m.file,m.kind==="协议"&&/\.xlsx$/i.test(m.file)?"table":classify(m.title+"/"+m.file),m.revision)
  }
  for(const k of kind.options){
    const pointer=versionPath(p.root,folder+"/"+k+".json")
    if(!fs.existsSync(pointer))continue
    const selected=choice.parse(JSON.parse(bytes(pointer).toString("utf8")))
    const row=items.find(i=>i.kind===k&&i.file===selected.file)
    if(row&&sha(bytes(versionPath(p.root,row.file)))===selected.digest){
      row.current=true;row.note="当前版";row.revision=selected.revision
    }else notice+=" 当前资料已移动或变更，请重新确认。"
  }
  return {items:items.sort((a,b)=>Number(b.current)-Number(a.current)||a.file.length-b.file.length),notice}
}
export async function projectDocs(p:Project,raw:unknown,reader:Attachments,pick:(extensions:string[])=>Promise<string|undefined>):Promise<DocResult>{
  const op=command.parse(raw)
  if(op.action==="list")return inventory(p)
  if(op.action==="create"||op.action==="upload"){
    const source=op.action==="upload"?await pick(types[op.kind]):undefined
    if(op.action==="upload"&&!source)return inventory(p)
    const selected=op.action==="create"?archive(p,"readme","README.md",Buffer.from(op.body)):
      archive(p,op.kind,path.basename(source!),bytes(source!))
    return {...await inventory(p),selected}
  }
  const data=await inventory(p)
  const row=data.items.find(i=>i.file===op.file)
  if(!row)throw Error("请刷新后重新选择工程资料")
  const b=bytes(versionPath(p.root,row.file)),digest=sha(b)
  if(row.file.startsWith(folder+"/")&&row.file.split("/").at(-2)!==digest)throw Error("归档已变更，请重新上传")
  if(op.action==="pdf"){
    if(!/\.pdf$/i.test(row.file)||b.subarray(0,5).toString()!=="%PDF-")throw Error("仅可打开已核对格式的 PDF")
    const error=await shell.openPath(versionPath(p.root,row.file))
    if(error)throw Error(error)
    return data
  }
  if(op.action==="preview"){
    const view=row.kind==="readme"?{text:decodeBytes(b).text.slice(0,120000),warning:b.length>120000?"仅预览前 12 万字符":undefined}:await reader.parse(row.name,b,op.sheet)
    return {...data,preview:{...view,digest}}
  }
  if(digest!==op.digest)throw Error("资料在预览后发生变化，请重新预览")
  const selected=row.file.startsWith(".ambai/")?row.file:archive(p,row.kind,row.name,b)
  atomic(versionPath(p.root,folder+"/"+row.kind+".json"),JSON.stringify({file:selected,digest,revision:op.revision}))
  return {...await inventory(p),selected}
}
