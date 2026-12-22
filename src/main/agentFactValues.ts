import type { ProjectFacts } from "./agentFacts"
import { baudLookup } from "./agentComparison"

export type FactValue = {
  key:string
  answer:string
  detail:string
  value:number
  // 双向默认值按上行、下行固定顺序保存。
  otherValue?:number
  unit:string
}

// 仅识别可无歧义复用的静态查值。整句无法匹配时交还模型，不能用局部命中推断意图。
export function factIntent(text:string,priorKey?:string):string|undefined {
  if(text.length>96||/[\r\n]/.test(text))return
  const q=text.toLowerCase().replace(/[ \t　]/g,"")
    .replace(/^(?:请问|请|麻烦)?(?:帮我|给我)?(?:查一下|查下|查询|告诉我|看一下|看下)?[，,]?/,"")
    .replace(/^(?:这个|该|本|当前)(?:项目|工程)的?/,"")
    .replace(/[?？。！!]+$/,"").replace(/(?:是多少|为多少|多少|是几|为几|几|是什么|是啥|呢)[呀啊吗]?$/,"")
  const follow=priorKey?.startsWith("baud:")
  const short=/^(?:那|那么)?(上行|下行|com[12])$/.exec(q)
  const port=(name:string)=>name==="上行"?"up":name==="下行"?"down":name
  if(short&&follow)return "baud:"+port(short[1])
  const marker=/(?:出厂默认|出厂|默认|缺省)(?:的)?/
  const hasDefault=marker.test(q)
  const plain=q.replace(marker,"")
  if(hasDefault&&/^(?:modbus)?(?:站号|从站地址|从机地址|设备地址|通[信讯]地址|从站站号|从机站号)$/.test(plain))
    return "address:default"
  const rate=/^(?:那|那么)?(?:(上行|下行|com[12])的?)?(?:(?:串口|通[信讯])?(?:波特率|baudrate)|(?:串口|通[信讯])速率)$/.exec(plain)
  if(!rate||(!hasDefault&&!(rate[1]&&follow)))return
  return "baud:"+(rate[1]?port(rate[1]):"default")
}

type Line={file:string;n:number;code:string}
function source(...lines:Line[]){
  return [...new Set(lines.map(l=>l.file+":"+l.n+" "+l.code))].join("\n")
}
function unique<T>(rows:T[]){
  return rows.length===1?rows[0]:undefined
}
function numberLiteral(s:string){
  if(!/^(?:0|[1-9]\d{0,7})[uU]?$/.test(s))return
  return parseInt(s,10)
}
function defaultAssignments(rows:Line[]){
  const result:Line[]=[]
  for(const f of rows){
    if(!/^(?:static\s+)?void\s+\w*(?:load|set)_?defaults?\s*\([^)]*\)\s*\{?$/i.test(f.code))continue
    let opened=f.code.endsWith("{")
    for(const r of rows){
      if(r.file!==f.file||r.n<=f.n||r.n>f.n+20)continue
      if(!opened&&r.code==="{"){opened=true;continue}
      if(!opened||/[{}]|\b(?:if|for|while|switch|return|goto)\b/.test(r.code))break
      result.push(r)
    }
  }
  return result
}

// 仅能核对明确启用的接口开关。复杂宏、重定义、未展开分支交给模型完整查证。
function activeRows(rows:Line[]){
  const selected:Line[]=[]
  let disabled=false
  const branches:boolean[]=[]
  for(const r of rows){
    if(/^#\s*(?:el(?:if|se)|ifdef|ifndef)\b/.test(r.code))return []
    if(/^#\s*if\b/.test(r.code)){
      const name=r.code.match(/^#\s*if\s+(UART\d+_FIFO_EN)\s*==\s*1$/)?.[1]
      if(!name)return []
      const declaration=unique(rows.filter(line=>line.code.match(/^#\s*define\s+(\w+)\b/)?.[1]===name))
      const enabled=declaration?.code.match(/^#\s*define\s+\w+\s+([01])[Uu]?$/)?.[1]
      if(!enabled)return []
      branches.push(disabled)
      disabled=disabled||enabled==="0"
    }else if(/^#\s*endif\b/.test(r.code)){
      if(!branches.length)return []
      disabled=branches.pop()!
    }else if(!disabled)selected.push(r)
  }
  return branches.length?[]:selected
}

// 接口设置、参数赋值和 switch 必须同时存在。头文件的启动速率不等于编码映射后的出厂值。
function serialDefaults(rows:Line[],defaults:Line[]):FactValue[] {
  const assignment=unique(defaults.filter(r=>/^\w+\.(?:md_)?baud\s*=/i.test(r.code)))
  const init=assignment?.code.match(/^(\w+\.(?:md_)?baud)\s*=\s*(\d+[uU]?)\s*;$/i)
  if(!assignment||!init)return []
  const index=numberLiteral(init[2])
  const sets=rows.filter(r=>/^\w*set_baud_code\s*\(\s*COM1\s*,/i.test(r.code))
  if(index===undefined||!sets.length||sets.some(r=>r.code.split(",")[1]?.replace(/\s*\)\s*;$/,"").trim()!==init[1]))return []
  const table=unique(rows.filter(r=>/^switch\s*\(\w*baud\w*(?:code|idx|index)\w*\)/i.test(r.code)))
  if(!table)return []
  const cases=rows.filter(r=>r.file===table.file&&r.n>table.n&&r.n-table.n<=40&&
    numberLiteral(r.code.match(/^case\s+(\d+[uU]?)\s*:/)?.[1]||"")===index)
  const branch=unique(cases)
  if(!branch)return []
  const suffix=branch.code.split(":")[1].trim()
  const line=suffix?branch:rows.find(r=>r.file===branch.file&&r.n===branch.n+1)
  const value=numberLiteral((suffix||line?.code||"").match(/^return\s+(\d+[uU]?)\s*;$/)?.[1]||"")
  if(!line||!value)return []
  const main={value,unit:"bps",answer:"主通讯口 COM1 出厂默认 "+value+" bps。",detail:source(assignment,branch,line,sets[0])}
  const result:FactValue[]=[{...main,key:"baud:default"},{...main,key:"baud:com1"}]
  const second=unique(rows.filter(r=>/^\w*set_baud\s*\(\s*COM2\s*,/i.test(r.code)))
  const macro=second?.code.match(/\(\s*COM2\s*,\s*(\w+)\s*\)\s*;$/)?.[1]
  const def=macro&&unique(rows.filter(r=>r.code.match(/^#\s*define\s+(\w+)\b/)?.[1]===macro))
  const fixed=def&&numberLiteral(def.code.split(/\s+/).at(-1)!)
  if(second&&def&&fixed&&/^#\s*define\s+\w+\s+\d+[uU]?$/.test(def.code))
    result.push({key:"baud:com2",value:fixed,unit:"bps",answer:"COM2 默认 "+fixed+" bps。",detail:source(def,second)})
  return result
}

function directionalDefaults(facts:ProjectFacts,rows:Line[],defaults:Line[]):FactValue[] {
  const table=baudLookup("默认通讯波特率",facts.citedLines)
  const result:FactValue[]=[]
  for(const entry of table){
    const up=/upstream/i.test(entry.key)
    const array=entry.lookup.split("[")[0]
    const def=unique(rows.filter(r=>r.code.match(/^#\s*define\s+(\w+)\b/)?.[1]===entry.key))
    const lookup=unique(rows.filter(r=>r.code.match(/(?:^|\s)(\w+)\s*\[\s*\d*\s*\]\s*=\s*\{/)?.[1]===array))
    if(!def||!lookup)return []
    const assignment=defaults.find(r=>r.code.match(/=\s*(\w+)\s*;$/)?.[1]===entry.key)
    if(!assignment)return []
    const field=assignment.code.split("=")[0].trim()
    const init=rows.find(r=>/\b\w*us?art\w*init\w*\s*\(/i.test(r.code)&&
      r.code.replace(/\s/g,"").includes(array+"["+field+"]"))
    if(!init)return []
    result.push({key:up?"baud:up":"baud:down",value:Number(entry.value),unit:"bps",
      answer:(up?"上行":"下行")+"出厂默认 "+entry.value+" bps。",detail:source(def,assignment,lookup,init)})
  }
  const up=result.find(v=>v.key==="baud:up"),down=result.find(v=>v.key==="baud:down")
  if(!up||!down)return []
  return [{key:"baud:default",value:up.value,otherValue:down.value,unit:"bps",
    answer:"出厂默认上行 "+up.value+" bps，下行 "+down.value+" bps。",
    detail:[...new Set((up.detail+"\n"+down.detail).split("\n"))].join("\n")},up,down]
}

export function extractValues(facts:ProjectFacts):FactValue[] {
  const rows=activeRows([...facts.citedLines].flatMap(([file,lines])=>[...lines].map(([n,text])=>({
    file,n,code:text.replace(/\/\*.*?\*\/|\/\/.*$/g,"").trim()
  }))))
  const defaults=defaultAssignments(rows)
  const serial=serialDefaults(rows,defaults)
  const directional=directionalDefaults(facts,rows,defaults)
  const result=serial.length&&directional.length?[]:[...serial,...directional]
  const addr=unique(defaults.filter(r=>/^\w+\.(?:md_)?addr\s*=/i.test(r.code)))
  const value=addr&&numberLiteral(addr.code.match(/=\s*(\d+[uU]?)\s*;$/)?.[1]||"")
  if(addr&&value&&value<=247)result.push({key:"address:default",value,unit:"",answer:"出厂默认站号为 "+value+"。",detail:source(addr)})
  return result
}

// 首次模型答案只能佐证已提取的值，不能为源码添加新事实。
export function supportsAnswer(fact:FactValue,answer:string){
  if(!answer||/可能|疑似|不确定|不清楚|无法|未能|未确认|不一致|冲突|不能|不是|不为|并非|尚未|待核|应该|大概|推测|不足|未知|或者|也许|猜测|[?？]|\d+\.\d+/.test(answer))return false
  if(fact.key==="address:default"){
    const nums=answer.match(/\d+/g)
    return /站号|地址/.test(answer)&&nums?.length===1&&Number(nums[0])===fact.value
  }
  const only=(s:string,value:number)=>{
    const rates=s.replace(/\brs-?485\b/gi,"").match(/\d{3,}/g)
    return !!rates&&rates.every(n=>Number(n)===value)
  }
  if(fact.otherValue!==undefined){
    const m=answer.split(/(上行|下行)/)
    if(m.length!==5||m[1]===m[3]||/\d{3}/.test(m[0]))return false
    return only(m[2],m[1]==="上行"?fact.value:fact.otherValue)&&only(m[4],m[3]==="上行"?fact.value:fact.otherValue)
  }
  if(fact.key==="baud:up"&&/下行/.test(answer)||fact.key==="baud:down"&&/上行/.test(answer))return false
  const port=fact.key==="baud:com2"?"com2":"com1"
  if(answer.match(/\bcom\s*\d+/gi)?.some(p=>p.toLowerCase().replace(/\s/g,"")!==port))return false
  return only(answer,fact.value)
}
