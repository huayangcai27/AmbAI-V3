export interface LearningPlan {
  enabled:boolean
  start:string
  end:string
  model:string
  daily:number
  monthly:number
  dailyCents:number
  monthlyCents:number
  estimateCents:number
  material:string
  reportId?:string
}
export type LearningRequest = {action:"read"|"clear"|"run"} | {action:"save";plan:LearningPlan} |
  {action:"review";id:string;dismiss:boolean}
export type LearningBatch = {
  id:string; completed:string; model:string; result:string; material:string
  reportId?:string; digest?:string; dismissed?:boolean; adopted?:string
}
export interface LearningView extends LearningPlan {
  status:string
  attempts:string[]
  reserved:Record<string,number>
  usage?:{month:string;reported:number;input:number;output:number;cached?:number}
  result?:string
  completed?:string
  batches?:LearningBatch[]
}
export function inWindow(now:Date, start:string, end:string) {
  const t=String(now.getHours()).padStart(2,"0")+":"+String(now.getMinutes()).padStart(2,"0")
  return start<end ? t>=start && t<end : t>=start || t<end
}
