import { taskInProject, type AgentTask, type TaskSummary } from "../../shared/agent"
import type { Activity } from "../../shared/settings"

// 只按派发关系和话题编号找历史。标题可能重名，预览另一个项目也不能混入这里。
function sameScope(a:TaskSummary,b:TaskSummary){
  return a.target===b.target && taskInProject(a,b.entry?b:undefined)
}
export function dispatchedFrom(task:TaskSummary,source?:TaskSummary){
  return !!source && task.dispatchedBy===source.id && sameScope(source,task)
}
export function topicPeers(task:TaskSummary,tasks:TaskSummary[]){
  if(!task.topicId||!task.dispatchedBy||task.archived)return []
  return tasks.filter(t=>t.id!==task.id&&!t.archived&&t.dispatchedBy===task.dispatchedBy&&
    t.topicId===task.topicId&&sameScope(t,task)).sort((a,b)=>b.updated.localeCompare(a.updated))
}

export function supplementPrefix(task:TaskSummary,source?:AgentTask){
  if(!source||source.archived||task.archived||task.status!=="running"||!dispatchedFrom(task,source)||
     !task.topicId||!task.topicTitle||/[「」\r\n]/.test(task.topicTitle)||
     !source.messages.some(m=>m.dispatch===task.id&&!m.topicRevoked))return
  return "补充「"+task.topicTitle+"」："
}

const count=(value:number)=>value.toLocaleString("zh-CN")
export function cacheText(cached?:number,input?:number){
  if(cached==null)return "未返回"
  if(cached<0||(input!=null&&cached>input))return "回执异常"
  if(!input)return count(cached)
  return count(cached)+"（"+(100*cached/input).toLocaleString("zh-CN",{maximumFractionDigits:1})+"%）"
}

// 只有同时返回输入和缓存量的请求才进入分子和分母，不能把无回执计为零命中。
export function cacheSummary(rows:Activity[]){
  const requests=rows.filter(r=>r.calls&&!r.legacy)
  if(!requests.length)return "暂无缓存回执"
  let cached=0,input=0,known=0
  for(const r of requests){
    if(r.cached==null||r.input==null||r.cached<0||r.cached>r.input)continue
    cached+=r.cached
    input+=r.input
    known++
  }
  if(!known)return "缓存命中未知（"+requests.length+" 次请求无有效回执）"
  return "缓存命中 "+cacheText(cached,input)+(known<requests.length?"，按 "+known+" / "+requests.length+" 次有效回执计算":"")
}
