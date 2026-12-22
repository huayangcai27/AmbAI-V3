import type {AgentProject, TaskSummary} from "./agent"

export const kinds=["产品需求","问题反馈","工程风险","研发任务","测试验证","AI 建议","知识学习","资源与系统"] as const
export const priorities=["紧急","重要","普通","通知"] as const
export const triggers=["打开项目","编译","连接设备","正式归档"] as const
export type Trigger=typeof triggers[number]
export type Phase="待处理"|"稍后处理"|"已接受"|"处理中"|"待验证"|"已完成"|"已忽略"|"已归档"|"通知"
export type Topic={
  kind:typeof kinds[number]; priority:0|1|2|3; title:string; source:string; detail:string; advice:string
  project?:AgentProject; target?:string; sourceId?:string; deadline?:string
}
export type Letter=Topic & {
  id:string; group:string; evidence:string; stamp:string; first:string; last:string; count:number
  phase:Phase; read?:boolean; pin?:boolean; recurrence?:boolean; task?:string; note?:string
  alarm?:number|Trigger; resume?:Phase; resolved?:boolean
}
export type MailView={rows:Letter[]; quiet:boolean; hidden?:string; busy:boolean; created?:TaskSummary; issue?:string}
export type MailRequest={action:"list"|"quiet"} | {action:"brief";date?:string} |
 {id:string;evidence:string;action:"read"|"unread"|"pin"|"done"|"ignore"|"archive"|"reopen"|"accept"|"create"|"snooze"|"note"|"link";alarm?:number|Trigger;note?:string}
export function pending(x:Letter){
  return ["待处理","已接受","待验证"].includes(x.phase)
}
export function day(d=new Date()){
  return [d.getFullYear(),d.getMonth()+1,d.getDate()].map(n=>String(n).padStart(2,"0")).join("-")
}
export function naturalQuery(query:string,now=new Date()){
  const start=new Date(now);start.setHours(0,0,0,0)
  const since=(n:number)=>new Date(start.getFullYear(),start.getMonth(),start.getDate()-n).getTime()
  if(/超期|逾期|超过预计/.test(query))return (x:Letter)=>!!x.deadline&&x.deadline<day(now)&&!closed(x)
  if(/实物|上板/.test(query))return (x:Letter)=>!closed(x)&&/实物|上板/.test(x.title+x.detail+x.note)
  if(/反馈/.test(query))return (x:Letter)=>x.kind==="问题反馈"
  if(/昨天|昨日/.test(query))return (x:Letter)=>!closed(x)&&new Date(x.first).getTime()<since(0)
  if(/本周|这周/.test(query))return (x:Letter)=>new Date(x.last).getTime()>=since((now.getDay()+6)%7)
  if(/今天|今日|待办|需要处理/.test(query))return pending
}
export function closed(x:Letter){return ["已完成","已忽略","已归档"].includes(x.phase)}
