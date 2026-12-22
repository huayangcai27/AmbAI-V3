import type { AgentProject } from "../shared/agent"

// 单侧取证时把源码中的数组下标展开，减少将第 n 项误作下标 n 的情况。
// 只接受本次实际提供的、定义唯一且可直接求值的字面量。不能从注释或旧答案推断。
export function baudLookup(question:string,files?:Map<string,Map<number,string>>){
  if(!files||!/波特|baud/i.test(question)||!/默认|出厂|缺省|default/i.test(question)||
    /上行|下行|仅|只看|主机|从机|单个|接口\s*\d|(?:com|uart|rs485)\s*\d|upstream|downstream/i.test(question))return []
  const rows=[...files.values()].flatMap(lines=>[...lines.values()])
  const arrays=rows.map(row=>row.match(/^\s*(?:\w+\s+)+(\w*baud\w*)\s*\[\s*\d*\s*\]\s*=\s*\{\s*([0-9uU,\s]+)\s*\}\s*;/i)).filter(m=>!!m)
  if(arrays.length!==1)return []
  const [,name,body]=arrays[0]
  const values=body.trim().replace(/,$/,"").split(",").map(n=>n.trim().replace(/u$/i,""))
  if(values.some(v=>!/^[1-9]\d{1,7}$/.test(v)))return []
  const entries=[]
  for(const row of rows){
    const macro=row.match(/^\s*#\s*define\s+(\w+)\s+(\d+)[uU]?\s*(?:\/\/.*|\/\*.*\*\/\s*)?$/)
    if(!macro||!/baud/i.test(macro[1])||!/default/i.test(macro[1]))continue
    const [,key,index]=macro
    if(!values[Number(index)]||rows.filter(s=>s.match(/^\s*#\s*define\s+(\w+)/)?.[1]===key).length!==1)continue
    const assignment=rows.find(s=>s.match(/^\s*[\w.>\-]+\s*=\s*(\w+)\s*;/)?.[1]===key)
    if(assignment)entries.push({key,lookup:name+"["+index+"]",value:values[Number(index)]})
  }
  return entries.length===2&&entries.some(row=>/upstream/i.test(row.key))&&entries.some(row=>/downstream/i.test(row.key))?entries:[]
}

export function checkComparisonValues(text:string,lookup:ReturnType<typeof baudLookup>,project?:string){
  if(!lookup.length)return true
  const rows=project?text.split("\n").filter(line=>line.includes(project)).map(line=>line.replace(project,"")):[text]
  return rows.some(row=>lookup.every(item=>row.match(/\d+/g)?.includes(item.value)))
}

// 子请求只做单侧取证。保留指标、限定条件和接口名，原始对比要求仅用于最后汇总。
export function singleProjectQuestion(text:string,names:string[]){
  const labels=names.map(n=>n.replace(/[.*+?^{}$()|[\]\\]/g,"\\$&")).sort((a,b)=>b.length-a.length)
  const question=text.replace(new RegExp(labels.join("|"),"gi"),"本项目")
    .replace(/^.*?(?:对比|比较|比一比)\s*/,"")
    .replace(/本项目\s*(?:和|与|及|跟|、|,|，|vs\.?)\s*本项目(?:这两[个份]?(?:项目|工程))?/gi,"本项目")
    .replace(/(?:列出|说明|指出)?(?:各自的?)?(?:差异|区别|不同点)/g,"列出实际情况")
  return "独立查明当前单个工程的情况，仅回答本工程。核对内容为 "+question
}

// 只有用户直接点名的一对项目可以比较。不从引用、旧会话、磁盘路径或相似型号猜测。
export function comparisonPair(text:string,projects:AgentProject[]){
  const question=text.trim()
  if(!/^(?:(?:请|帮我|给我|麻烦|你|只读|后台|先|一下|[ ，,])*)(?:能否|可以|能不能)?(?:分别核对并|核对并)?(?:对比|比较|比一比)/.test(question) ||
    /[\r\n]|不要|禁止|不用|无需|先讨论|举例|假设|提示词|[>]/.test(question))return
  const available=projects.filter(p=>!p.archived&&p.active&&p.uid)
  const labels=available.flatMap(p=>[p.alias,p.title].filter((s):s is string=>!!s&&s.length>=2))
  const matches=[...new Set(labels)].sort((a,b)=>b.length-a.length).filter(name=>{
    const key=name.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")
    return new RegExp("(?<![a-z0-9_-])"+key+"(?![a-z0-9_-])","i").test(question)
  })
  if(matches.length<2)return
  const names=matches.filter(n=>!matches.some(other=>other!==n&&other.includes(n)))
  if(names.length!==2)throw Error("请用两个项目各自的完整名称或唯一别名进行比较。")
  const pair=names.map(name=>{
    const candidates=available.filter(p=>[p.alias,p.title].some(s=>s?.toLowerCase()===name.toLowerCase()))
    if(candidates.length!==1)throw Error("项目名称重复，请给副本设置唯一别名后再比较。")
    const {uid,entry,root,active}=candidates[0]
    return {name,uid,entry,root,active}
  })
  if(pair[0].entry===pair[1].entry)throw Error("请指定两个不同的项目。")
  return pair.sort((a,b)=>question.toLowerCase().indexOf(a.name.toLowerCase())-question.toLowerCase().indexOf(b.name.toLowerCase()))
}
