import { z } from "zod"
import { readFile, sha } from "./files"
import type { Project } from "../shared/types"
import type { StandardReport } from "../shared/product"
import type { Worker } from "./tools"

export const changeInput=z.strictObject({
  where:z.string().max(640),name:z.string().regex(/^[A-Za-z_]\w*$/),value:z.string().max(16),
  min:z.number().int().nonnegative().max(0xffffffff), max:z.number().int().nonnegative().max(0xffffffff),
  unit:z.string().trim().min(1).max(32),ticket:z.string().optional()
})

export async function previewField(w:Worker,p:Project,a:z.infer<typeof changeInput>){
  const version=a.name==="SOFTWARE_VERSION"
  let file:string, index:number, next:string, prior=""
  if(version){
    if(a.where!=="app")throw Error("仅 APP 支持软件升版。")
    const r=await w.run<StandardReport>("standard",{entry:p.entry,root:p.root,uid:p.uid})
    const row=r.firmware.find(x=>x.role===a.where)
    if(!row?.source||row.legacy||row.version==null||row.development!=null||
       !/^App\/user\/Version\.h$/i.test(row.source))throw Error("仅适用于标准 Version.h。旧协议须另行迁移。")
    const type=row.version&32768?"T":"V"
    prior=type+(row.version&32767)
    if(!/^[VT](0|[1-9]\d{0,4})$/.test(a.value)||a.value[0]!==type||
       +a.value.slice(1)>32767||+a.value.slice(1)<=(row.version&32767))
      throw Error("同一产品须保持 V/T 类型并递增版本，最大 32767。")
    next="0x"+((row.version&32768)+Number(a.value.slice(1))).toString(16).toUpperCase().padStart(4,"0")
    file=row.source
    index=-1
  }else{
    const m=/^((App|Iap)\/(user|app|bsp|drv|task|common|protocol)\/[^:]+\.h):([1-9]\d*)$/i.exec(a.where)
    if(!m || /version\.h$/i.test(m[1]) || /VERSION|SOFTWARE_CODE|FIRMWARE_/i.test(a.name))throw Error("该字段不支持参数编辑")
    file=m[1]
    index=Number(m[4])-1
    if(!/^(?:0|[1-9][0-9]*|0x[0-9a-fA-F]+)$/.test(a.value)||Number(a.value)<a.min||Number(a.value)>a.max)
      throw Error("请输入核实范围内的十进制或十六进制整数。")
    next=a.value
  }
  const src=readFile(p,file)
  if(src.eol==="Mixed"||src.readOnly)throw Error("请在编辑器中核对只读属性或混合换行。")
  const lines=src.text.split(/\r?\n/)
  const candidates=lines.map((s,i)=>({i,m:/^([ \t]*#[ \t]*define[ \t]+(\w+)[ \t]+)(0x[\da-fA-F]+|0|[1-9]\d*)((?:[uUlL]*)(?:[ \t]*(?:\/\/.*|\/\*.*\*\/)?)?)$/.exec(s)}))
    .filter(x=>x.m?.[2]===a.name)
  if(candidates.length!==1||(index>=0&&index!==candidates[0].i))throw Error("字段已移动或存在多处定义，请重新检查。")
  const {i,m}=candidates[0]
  if(!m||Number(m[3])===Number(next))throw Error("字段没有变化。")
  if(!version&&(Number(m[3])<a.min||Number(m[3])>a.max))throw Error("原值不在核实范围内。")
  if(version&&Number(m[3])!==((prior[0]==="T"?32768:0)+Number(prior.slice(1))))throw Error("版本文件已变化，请重新打开。")
  const before=lines[i],after=m[1]+next+m[4]
  const hits=await w.run<{file:string;line:number;text:string}[]>("find",{root:p.root,term:a.name})
  const uses=hits.filter(x=>x.file.split("/")[0]===file.split("/")[0]&&!(x.file===file&&x.line===i+1))
  if(uses.some(x=>new RegExp("^\\s*#\\s*(define|undef)\\s+"+a.name+"\\b").test(x.text)))
    throw Error("同一固件还有其他定义，须在 IDE 核对。")
  const info={file,line:i+1,before,after,prior,modules:[...new Set(uses.map(x=>x.file))].slice(0,20),
    limit:hits.length===500,unit:a.unit,min:a.min,max:a.max}
  const ticket=sha(JSON.stringify([p.uid,p.active,src.digest,info]))
  lines[i]=after
  return {result:{...info,ticket},draft:lines.join(src.eol==="CRLF"?"\r\n":"\n"),digest:src.digest}
}
