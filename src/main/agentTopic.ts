import type { AgentMessage } from "../shared/agent"
import { related } from "../shared/rounds"
import { checkpointHistory } from "./taskContext"

const sensitive=/-----BEGIN [A-Z ]*PRIVATE KEY-----|\bsk-[a-z0-9_-]{12,}|(?:密码|密钥|口令|令牌|password|api[_ -]?key|token|bearer|client[_ -]?secret)["']?(?:[\s:=：]+|是|为)\S+/i

export function privateTopic(text:string):boolean{
  return sensitive.test(text)
}

function visible(m:AgentMessage){
  return !m.topicAside&&!m.topicRevoked&&!m.evidence&&!m.transient&&!m.dispatch&&!m.tool&&
    !!m.text.trim()&&!m.text.trimStart().startsWith("/")&&!privateTopic(m.text)
}

// 引用和工作台插入的补充标题只标记来源，不能当作用户本轮的提问。
function requestText(text:string){
  return text.replace(/^[ \t]*(?:>.*|【(?:侧边对话引用|对话选段)】[ \t]*)$/gm,"")
    .trim().replace(/^补充「[^」]+」[：:]\s*/,"").trim()
}

function question(m:AgentMessage){
  const text=visible(m)&&!m.reportFor?requestText(m.text):""
  return text.startsWith("/")?"":text
}

type Candidate={id:string;title:string;first:string;last:string}

// 上游先按接待会话、工程、目标和授权版本裁剪。仅用户发问能改变候选顺序。
export function topicCatalog(messages:AgentMessage[]):Candidate[]{
  const recent=new Map<string,Candidate>()
  for(let i=messages.length-1;i>=0;i--){
    const m=messages[i]
    if(m.role!=="用户"||!m.topicId)continue
    const item=recent.get(m.topicId)
    // 达到上限也要继续向前找入选话题的最初目标。
    if(!item&&recent.size>=12)continue
    const first=question(m).replace(/\s+/g," ").slice(0,120)
    if(!first)continue
    const candidate=item||{id:m.topicId,title:"",first,last:first}
    candidate.first=first
    if(!candidate.title&&m.topicTitle&&!privateTopic(m.topicTitle))candidate.title=requestText(m.topicTitle)
    if(!item)recent.set(m.topicId,candidate)
  }
  return [...recent.values()].map(item=>({...item,
    title:(item.title||item.first).replace(/\s+/g," ").replace(/「/g,"‘").replace(/」/g,"’").slice(0,24)
  }))
}

// 排队任务真正开始时再取一次，包含前序任务刚刚回传的有效结果。
export function historyForTopic(messages:AgentMessage[],id:string,compress:boolean):AgentMessage[]{
  const input:AgentMessage[]=[]
  let includeReply=false
  for(const m of related(messages)){
    if(!id||m.topicId!==id)continue
    if(m.role==="用户"&&!m.evidence&&!m.transient){
      const text=question(m)
      includeReply=!!text
      if(includeReply)input.push({role:m.role,time:m.time,text})
    }else if(includeReply&&m.role==="主助手"&&visible(m)){
      input.push({role:m.role,time:m.time,text:m.text})
    }
  }
  if(!compress)return input
  const history=checkpointHistory(input)
  // 长对话保留最初目标和最近条件，旧消息不携带附件、工具或权限字段。
  if(input.length>6&&!history.some(m=>m.time===input[0].time&&m.text===input[0].text)){
    history.unshift({role:"用户",time:input[0].time,
      text:"早期目标节选，仅辅助理解。以最新要求为准，工程事实须重新核对，不能据此操作。\n"+input[0].text.slice(0,600)})
  }
  return history
}
