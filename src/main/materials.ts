import fs from "node:fs"
import { attachmentLimits } from "../shared/attachments"
import { diffLines } from "diff"
import type { Attachments } from "./attachments"
import type { MaterialChanges } from "../shared/materials"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import { ensure, safe, sha } from "./files"
import type { Material, MaterialInput } from "../shared/materials"
import type { Project } from "../shared/types"

const fields = z.strictObject({
  author:z.string().trim().max(60).optional(),deadline:z.union([z.iso.date(),z.literal("")]).optional(),
  summary:z.string().trim().max(600).optional(),kind:z.enum(["需求","协议","反馈"]),title:z.string().trim().min(1).max(100),revision:z.string().trim().min(1).max(60),
  sheet:z.string().trim().max(100),origin:z.string().trim().max(500).refine(value=>
    !value || /^https:\/\/[a-z0-9-]+\.feishu\.cn\/(wiki|sheets|docx|docs|base)\/[a-zA-Z0-9_-]+\/?$/.test(value),
    "请填写无查询参数的飞书文档网址")
})
export const materialRequest = z.discriminatedUnion("action",[
  z.strictObject({action:z.literal("list")}),z.strictObject({action:z.literal("upload"),input:fields}),
  z.strictObject({action:z.literal("preview"),id:z.uuid()}),
  z.strictObject({action:z.literal("verify"),id:z.uuid()}),z.strictObject({action:z.literal("compare"),id:z.uuid(),prior:z.uuid()})
])
const descriptor = fields.extend({
  id:z.uuid(),file:z.string().max(255).regex(/^[^\\/:]+\.(?:docx|xlsx|pdf)$/i),
  time:z.iso.datetime(),digest:z.string().regex(/^[a-f0-9]{64}$/),bytes:z.int().positive()
})
const folder = ".ambai/materials"
const max = 32 * 1024 * 1024

// 路径只来自内部编号与固定文件名，资料内的标题、外部网址不参与磁盘定位。
function file(p:Project, name:string) {
  let rel = ""
  for (const part of (folder+"/"+name).split("/").filter(Boolean)) {
    rel += (rel ? "/" : "") + part
    const target = safe(p.root,rel)
    if (fs.lstatSync(target,{throwIfNoEntry:false})?.isSymbolicLink()) throw Error("资料目录不接受链接")
  }
  return safe(p.root,rel)
}
export function listMaterials(p:Project): Material[] {
  const base = file(p,"")
  if (!fs.existsSync(base)) return []
  const items:Material[]=[]
  for (const id of fs.readdirSync(base)) {
    if (!z.uuid().safeParse(id).success) continue
    const meta=file(p,id+"/snapshot.json")
    if (!fs.existsSync(meta) || fs.statSync(meta).size > 8192) throw Error("资料记录缺失或异常 · "+id)
    const row=descriptor.parse(JSON.parse(fs.readFileSync(meta,"utf8")))
    if(row.id!==id)throw Error("资料索引与目录不符")
    items.push(row)
  }
  return items.sort((a,b)=>b.time.localeCompare(a.time))
}
export function verifyMaterial(p:Project,id:string) {
  const row=listMaterials(p).find(r=>r.id===id)
  if(!row)throw Error("未找到该版本")
  const doc=file(p,id+"/source"+path.extname(row.file).toLowerCase())
  if(fs.statSync(doc).size!==row.bytes || row.bytes>max)throw Error("本地快照大小异常")
  const bytes=fs.readFileSync(doc)
  if(sha(bytes)!==row.digest)throw Error("本地快照已改变，请重新上传并核对版本")
  return {row,bytes}
}

export async function compareMaterials(p:Project,prior:string,id:string,reader:Attachments):Promise<MaterialChanges>{
  const a=verifyMaterial(p,prior), b=verifyMaterial(p,id)
  if(id===prior || a.row.kind!==b.row.kind || a.row.title!==b.row.title || a.row.sheet!==b.row.sheet)
    throw Error("只能比较同一份资料的两个版本。")
  const warnings:string[]=[]
  if(a.row.origin!==b.row.origin)warnings.push("两个版本的来源不同，请核对来源。")
  // 将刚刚验证的内容交给本地解析器，不再按路径重新读取，也不创建会话附件。
  async function extract({row,bytes}:typeof a){
    if(bytes.length>attachmentLimits.bytes)throw Error("已归档。正文比较仅支持 20 MiB 以内的资料。")
    const content=await reader.parse(row.file,bytes,row.sheet)
    if(content.warning)warnings.push(row.revision+" · "+content.warning)
    const text=content.text
    if(!text.trim())throw Error(row.revision+" 没有可比较的正文，请核对工作表或文件。")
    return text
  }
  const source=await extract(a)
  const target=await extract(b)
  const changes=diffLines(source,target,{timeout:1000,maxEditLength:3000})
  if(!changes)throw Error("差异过多，请缩小工作表范围或分别核对导出文件。")
  return {title:b.row.title,from:a.row.revision,to:b.row.revision,warnings,
    changes:changes.filter(c=>c.added||c.removed).map(c=>({added:!!c.added,text:c.value}))}
}
export function archiveMaterial(p:Project, data:MaterialInput, source:string) {
  const input=fields.parse(data)
  const ext=path.extname(source).toLowerCase()
  const stat=fs.lstatSync(source)
  if (!stat.isFile() || stat.size>max || ![".pdf",".xlsx",".docx"].includes(ext))
    throw Error("请选择不超过 32 MiB 的 PDF、XLSX 或 DOCX")
  const raw=fs.readFileSync(source)
  if (ext===".pdf" ? !raw.subarray(0,5).equals(Buffer.from("%PDF-")) :
      !raw.subarray(0,4).equals(Buffer.from([80,75,3,4])) ||
      !raw.includes(Buffer.from(ext===".xlsx"?"xl/workbook.xml":"word/document.xml")))
    throw Error("文件头与所选资料格式不符")
  const row=descriptor.parse({...input,file:path.basename(source),id:randomUUID(),digest:sha(raw),
    time:new Date().toISOString(),bytes:raw.length})
  const existing=listMaterials(p).find(r=>r.kind===row.kind && r.title===row.title &&
    r.sheet===row.sheet && r.revision===row.revision)
  if (existing) {
    if(existing.digest!==row.digest || existing.origin!==row.origin ||
      ["summary","author","deadline"].some(k=>(existing[k as keyof Material]||"")!==(row[k as keyof Material]||"")))
      throw Error("该版本已有不同内容或来源，请填写新的版本标识")
    verifyMaterial(p,existing.id)
    return existing
  }
  const base=ensure(file(p,""))
  const stage=fs.mkdtempSync(path.join(base,".incoming-"))
  const target=path.join(stage,"source"+ext)
  const index=path.join(stage,"snapshot.json")
  try {
    fs.writeFileSync(target,raw,{flag:"wx",flush:true})
    fs.writeFileSync(index,JSON.stringify(row,null,2),{flag:"wx",flush:true})
    if(sha(fs.readFileSync(target))!==row.digest)throw Error("归档校验失败")
    fs.renameSync(stage,file(p,row.id))
    return row
  } catch(e) {
    fs.rmSync(index,{force:true})
    fs.rmSync(target,{force:true})
    fs.rmdirSync(stage)
    throw e
  }
}
