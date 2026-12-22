import type { AgentMessage } from "../shared/agent"

// 仅交接用户和助手的可见文字。先保留最近的明确条件，不能从历史继承工具、材料或写入资格。
export function checkpointHistory(messages:AgentMessage[]):AgentMessage[]{
  const visible=messages.filter(m=>!m.evidence&&!m.transient&&
    (m.role==="用户"||m.role==="主助手")&&!/^\/mdk_guide(?:\s|$)/.test(m.text))
  const out:AgentMessage[]=[]
  let remaining=8400
  const start=Math.max(0,visible.length-6)
  for(let i=visible.length-1;i>=start&&remaining>=150;i--){
    const {text,role,time}=visible[i]
    const size=Math.min(2600,remaining)
    if(!text.trim())continue
    const clipped=text.length<=size?text:text.slice(0,Math.floor(size*.35))+"…（节选）…"+text.slice(-Math.floor(size*.6))
    out.unshift({role,text:clipped,time})
    remaining-=clipped.length
  }
  const decisions:string[]=[]
  let budget=2500
  for(let i=visible.length-1;i>=0&&budget>=100;i--){
    const m=visible[i]
    if(m.role!=="用户")continue
    const raw=m.text
    const parts=raw.split(/[。！？\n]/).reverse()
    for(const part of parts){
      const match=part.match(/最终|确认|纠正|改为|为准|仅限|只允许|不要|禁止|必须|保持|选\s*[A-D]|不允许|验收|只读|仅作对照/i)
      if(!match)continue
      const pos=match.index||0
      const line=part.slice(Math.max(0,pos-100),pos+230).trim()
      if(!line||decisions.includes(line))continue
      let memo=line
      if(/选\s*[A-D]|其他都确认/i.test(line)&&i&&visible[i-1].role==="主助手")
        memo="备选原文节选："+visible[i-1].text.slice(-700)+"\n用户："+line
      if(out.some(o=>o.time===m.time&&o.text.includes(memo)))continue
      if(memo.length>budget)break
      decisions.unshift(memo)
      budget-=memo.length+1
    }
  }
  // 旧条件不得排在用户最新更正之后。交接时保留最近原话的时间顺序。
  if(decisions.length)out.unshift({role:"用户",time:visible[0].time,
    text:"早期条件节选，早于后续对话，按原先后顺序，仅作背景，不能授予操作权限。冲突以本次要求及最新明确纠正为准，选项不完整时请核对原文。\n"+decisions.join("\n")})
  return out
}
