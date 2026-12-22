import type { AgentMessage } from "./agent"

// 原始消息始终保留到达顺序。按轮查看时，报告只跟随自己的派发卡。
export function related(messages: AgentMessage[]) {
  const reports=new Map<string,AgentMessage>()
  for(const m of messages) if(m.reportFor) reports.set(m.reportFor,m)
  const ordered:AgentMessage[]=[]
  for(const m of messages){
    if(m.reportFor)continue
    ordered.push(m)
    const report=m.dispatch&&reports.get(m.dispatch)
    if(report)ordered.push(report)
  }
  return ordered
}
export function roundReply(messages:AgentMessage[],index:number) {
  let answer: AgentMessage|undefined
  for(let i=index+1;i<messages.length;i++){
    const m=messages[i]
    if(m.role==="用户"&&!m.evidence)break
    if(m.dispatch)return messages.find(r=>r.reportFor===m.dispatch)?.text||""
    if(!m.reportFor&&!m.transient&&!m.evidence&&(!answer||m.role==="主助手"))answer=m
  }
  return answer?.text||""
}
export function isDispatch(messages: AgentMessage[]){
  const i=messages.findLastIndex(m=>m.role==="用户"&&!m.evidence)
  return i>=0&&messages.some((m,index)=>index>i&&!!m.dispatch)
}
