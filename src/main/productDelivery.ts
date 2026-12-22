import fs from "node:fs"
import path from "node:path"
import { randomUUID } from "node:crypto"
import type { Build, Project, Report } from "../shared/types"
import { requireCurrentReplay } from "./reports"
import type { StandardReport } from "../shared/product"
import type { LocalInfo } from "../shared/svn"
import { hexImage, type Segment } from "./firmware"
import { safe, sha } from "./files"
import { validateBuild } from "./build"
import type { Worker } from "./tools"

function line(type:number, offset:number, data:Buffer) {
  const b=Buffer.from([data.length,offset>>>8,offset&255,type,...data,0])
  b[b.length-1]=-b.reduce((a,x)=>a+x,0)
  return ":"+b.toString("hex").toUpperCase()
}

// 保留稀疏区，不给预留页补零。高地址切换前必须截断记录。
export function combine(parts:Segment[]) {
  let bank=-1
  const lines:string[]=[]
  for(const {address,data} of parts){
    for(let i=0;i<data.length;){
      const at=address+i, low=at&65535
      if((at>>>16)!==bank) {
        bank=at>>>16
        lines.push(line(4,0,Buffer.from([bank>>>8,bank&255])))
      }
      const bytes=data.subarray(i,i+Math.min(16,65536-low))
      lines.push(line(0,low,bytes))
      i+=bytes.length
    }
  }
  lines.push(":00000001FF")
  const hex=lines.join("\r\n")+"\r\n"
  const test=hexImage(hex,0x08000000,0x40000)
  let index=0, used=0
  for(const part of test.regions)for(const [i,byte] of part.data.entries()){
    const ref=parts[index]
    if(!ref || ref.address+used!==part.address+i || ref.data[used]!==byte)throw Error("合并后地址或数据不一致")
    if(++used===ref.data.length){used=0;index++}
  }
  if(index!==parts.length)throw Error("合并数据不完整")
  return Buffer.from(hex)
}

export async function prepareDelivery(worker:Worker,p:Project,latest:(scope:Project)=>Build|undefined,
  test:(scope:Project)=>Report|undefined) {
  const fresh=await worker.run<Project>("inspect",{entry:p.entry})
  const meta=p.product
  if(!meta || meta.schema!==2 || meta.identityBlocked || meta.selectionBlocked || fresh.uid!==p.uid ||
     JSON.stringify(fresh.product)!==JSON.stringify(meta) || JSON.stringify(fresh.targets)!==JSON.stringify(p.targets))
    throw Error("产品身份或目标发生变化，请重新打开工程。")
  if(!/^AT32F423[RC]CT7$/.test(meta.chip))throw Error("平台尚未核实 Flash 与 RAM 范围。")
  if(fs.existsSync(safe(p.root,"Docs/IapReference.json")))throw Error("该工程含原产品 IAP，须先完成编号、协议、分区、跳转和升级验证。")
  const report=await worker.run<StandardReport>("standard",{entry:p.entry,uid:p.uid,root:p.root})
  const blocks=report.findings.filter(x=>x.level==="error"||x.category==="entry"&&x.level==="warning").map(x=>x.message)
  const parts:Segment[]=[], inputs=[] as {role:string;id:string;tool:string;bytes:number;start:number;version?:number;hash:string;replay?:string}[]
  let bin:Buffer|undefined, end=0, source="", compiler=""
  const roles=[...new Set(meta.bindings.map(b=>b.role))].sort().reverse()
  if(!roles.includes("app"))throw Error("产品交付必须包含 APP。")
  for(const role of roles){
    const choices=meta.bindings.filter(b=>b.role===role && p.targets.some(t=>t.id===b.targetId && t.backend==="AC5"))
    const bindings=meta.bindings.some(b=>b.role===role && b.release) ? choices.filter(b=>b.release) : choices
    const t=p.targets.find(t=>t.id===bindings[0]?.targetId)
    if(bindings.length!==1||!t||t.device!==meta.chip||!t.flashOrigin||!t.flashLength)
      throw Error(role+" 缺少唯一的正式目标或分区。")
    if(t.flashOrigin<0x08000000 || t.flashOrigin<end || t.flashOrigin+t.flashLength>0x08040000)
      throw Error("分区重叠或超出芯片容量")
    end=t.flashOrigin+t.flashLength
    const scope={...p,active:t.id}
    const build=latest(scope)
    if(!build || build.action==="translate")throw Error("请先在 IDE 中构建 "+role.toUpperCase()+" · "+t.backend)
    const executable=await validateBuild(worker,scope,build)
    if(source && source!==build.source)throw Error("配套固件来自不同源码快照")
    source=build.source
    if(compiler&&compiler!==t.backend)throw Error("两份固件的正式工具链不一致。")
    compiler=t.backend
    if(compiler==="AC5"){
      if(!t.toolVersion?.startsWith("5060960::V5.06 update 7 (build 960)::") ||
         !build.log.includes("Using Compiler 'V5.06 update 7 (build 960)'"))throw Error("未核实 AC5 build 960")
    }else throw Error("仅支持 Keil AC5")
    function artifact(ext:string){
      const matches=build!.outputs.filter(x=>x.file.toLowerCase().endsWith(ext))
      if(matches.length!==1)throw Error("构建记录缺少唯一的 "+ext)
      const data=fs.readFileSync(safe(p.root,matches[0].file))
      if(sha(data)!==matches[0].hash)throw Error("产物已改变")
      return data
    }
    const elf=fs.readFileSync(executable)
    if(sha(elf)!==build.outputs[0].hash)throw Error("主产物已改变")
    const image=hexImage(artifact(".hex").toString("utf8"),t.flashOrigin,t.flashLength,elf)
    if(image.start!==t.flashOrigin||image.end-image.start<7)throw Error("无效的向量表起址")
    const bytes=Buffer.alloc(image.end-image.start+1)
    for(const seg of image.regions)seg.data.copy(bytes,seg.address-image.start)
    const sp=bytes.readUInt32LE(), reset=bytes.readUInt32LE(4)
    if(sp<=0x20000000||sp>0x2000c000||sp%8||!(reset&1)||!image.regions.some(s=>reset-1>=s.address&&reset-1<s.address+s.data.length))
      throw Error("入口或初始栈越界")
    if(build.outputs.some(o=>/\.bin$/i.test(o.file))&&!bytes.equals(artifact(".bin")))throw Error("BIN 与 HEX 内容不一致")
    const info=report.firmware.find(f=>f.role===role)
    if(role==="app" && (!info?.code || info.legacy || info.development!=null || info.version==null))
      blocks.push("APP 尚未确认标准版本或兼容性")
    if(build.warnings)blocks.push(role+" 构建含警告")
    let replay:string|undefined
    try{replay=await requireCurrentReplay(worker,scope,source,test(scope),build,latest)}
    catch(e){
      const reason=e instanceof Error?e.message:"软件回归未通过"
      const line=reason.startsWith("软件回归未通过 · ")?reason:role.toUpperCase()+" · "+reason
      if(!blocks.includes(line))blocks.push(line)
    }
    inputs.push({role,id:build.id,tool:compiler,bytes:bytes.length,start:image.start,version:role==="app"?info?.version:undefined,hash:sha(bytes),replay})
    parts.push(...image.regions)
    bin=bytes
  }
  const owner=report.firmware.find(f=>f.role===roles.at(-1))
  if(!owner || !bin)throw Error("无法确认交付固件")
  const code=owner.buildCode??owner.code
  if(!code)throw Error("缺少软件编号")
  if(report.firmware.some(f=>f.code!=null && f.code!==code))blocks.push("固件编号未统一")
  const name=[String(code),meta.model,meta.chip,meta.description]
  if(owner.role==="app"){
    if(owner.version==null)throw Error("无法确认 APP 版本")
    name.push((owner.version&32768?"T":"V")+(owner.version&32767))
  }
  const stem=[...name,owner.role.toUpperCase()].join("_")
  if(!/^[\w\u4e00-\u9fff-]+$/u.test(stem))throw Error("交付名称不规范")
  const hex=combine(parts)
  const preview={stem,source,inputs,hardware:meta.hardwareVersion,blocks:[...new Set(blocks)],
    outputs:[{file:stem+".hex",bytes:hex.length,hash:sha(hex)},{file:stem+".bin",bytes:bin.length,hash:sha(bin)}]}
  return {preview,hex,bin}
}

type Pair=Awaited<ReturnType<typeof prepareDelivery>>
export function review(pair:Pair,svn:LocalInfo) {
  const blocked=[...pair.preview.blocks]
  if(!pair.preview.hardware)blocked.push("未登记硬件版本")
  if(!svn.head||svn.changes.length)blocked.push("请先保存本地 SVN 版本，核对全部修改")
  const data={...pair.preview,blocks:blocked,revision:svn.head,history:svn.history.slice(0,8),snapshot:svn.digest}
  return {...data,ticket:sha(JSON.stringify(data))}
}

// 在相同卷准备新集合。已有正式集合要与本地修订逐项相同，未知文件绝不替换。
export async function installPair(root:string,pair:Pair,svn:LocalInfo,save:(files:typeof pair.preview.outputs)=>Promise<void>) {
  if(review(pair,svn).blocks.length)throw Error("发布前置条件未满足")
  const dir=path.join(root,"Release")
  const prev=svn.snapshot?.files.filter(f=>/^release\//i.test(f.path))||[]
  const existing=fs.lstatSync(dir,{throwIfNoEntry:false})
  const old=existing ? fs.readdirSync(dir) : []
  if(existing?.isSymbolicLink() || old.length!==prev.length || (old.length && (old.length!==2 ||
    new Set(old.map(n=>n.slice(0,-4))).size!==1 ||
    !old.every(n=>/\.(hex|bin)$/i.test(n)&&fs.lstatSync(path.join(dir,n)).isFile()&&
      prev.some(f=>f.path==="Release/"+n&&f.hash===sha(fs.readFileSync(path.join(dir,n))))))))
    throw Error("原 Release 未完整纳入本地 SVN，保留原目录。")
  const temp=path.join(root,".ambai","build","delivery-"+randomUUID())
  if(safe(root,path.relative(root,temp))!==temp)throw Error("交付暂存目录无效")
  const stage=path.join(temp,"new"), backup=path.join(temp,"previous")
  fs.mkdirSync(stage,{recursive:true})
  const verify=(folder:string)=>pair.preview.outputs.forEach(o=>{
    if(sha(fs.readFileSync(path.join(folder,o.file)))!==o.hash)throw Error("交付集合复核失败")
  })
  pair.preview.outputs.forEach((item,i)=>fs.writeFileSync(path.join(stage,item.file),i?pair.bin:pair.hex,{flag:"wx"}))
  verify(stage)
  if(existing)fs.renameSync(dir,backup)
  let swapped=false
  try{
    fs.renameSync(stage,dir)
    swapped=true
    verify(dir)
    await save(pair.preview.outputs)
  }catch(error){
    if(swapped)fs.renameSync(dir,stage)
    if(existing)fs.renameSync(backup,dir)
    throw error
  }
}
