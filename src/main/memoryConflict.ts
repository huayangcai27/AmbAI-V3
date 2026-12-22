import type {MemoryItem} from "../shared/agent"

const normalize=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/[\s。；，、：:.,;·]+/gu,"")
// 只对能确定对象的内容提醒人工比较，不自动裁决，也不按记忆使用频率改变效力。
function topic(item:MemoryItem&{text:string}){
  if(item.subject?.trim())return normalize(item.subject)
  const wording=normalize(item.title+" "+item.text)
  if(/run灯|运行指示灯|运行灯/.test(wording)&&/毫秒|ms|翻转|周期|闪烁/.test(wording))return "运行灯周期"
  if(/com灯|通信指示灯|通信灯/.test(wording)&&/闪烁|亮灭|常亮/.test(wording))return "通信灯闪烁"
  return normalize(item.title)
}

export function conflictGroups<T extends MemoryItem&{text:string}>(rows:T[]){
  const groups=new Map<string,T[]>()
  for(const item of rows){
    const level=item.range||(item.origin?"项目":"全局")
    const scope=level==="任务"?item.task:level==="系列"?normalize(item.series||""):
      level==="项目"&&item.origin?[item.origin.uid,item.origin.root,item.origin.entry,item.origin.active]:null
    const id=JSON.stringify([level,scope,item.kind|| (item.origin?"方法":"偏好"),topic(item)])
    const list=groups.get(id)||[]
    if(!list.some(m=>m.text.trim()===item.text.trim()))list.push(item)
    groups.set(id,list)
  }
  return groups
}
