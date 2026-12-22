import { baudLookup } from "./agentComparison"

export type ProjectFacts = {
  uncertain?:Set<string>
  text: string
  revisions: Record<string,string>
  citedLines: Map<string,Map<number,string>>
}

// 当前轮明确限制取证时，接待和后续完整检索都不能主动打开工程。
export function excludesProjectRead(text:string){
  return /(?:不要|不许|禁止|不准|别|无需|不用|不必|不)(?:再|去|自动|自行|主动|额外)?(?:读取?|查(?:看|阅|找)?|访问|检索|搜索|扫描|打开|参考|使用|结合|看|分析|基于)(?:任何|我的|本地|当前|这个|本)?(?:项目|工程|文件|资料|源码|源代码|代码|仓库)|(?:仅|只)(?:根据|依据|用)(?:常识|通用知识)|\b(?:don't|do not|never) (?:read|search|access|inspect) (?:the |this )?(?:project|files|repo|source)\b/i.test(text)
}

// 这里只扩展本地检索词。是否追问、归属哪个话题以及是否派发仍由本轮模型判断。
export function factQuery(query:string) {
  if (excludesProjectRead(query)||/什么是|是(?:什么|啥)(?:意思|原理|概念)?[？?。 ]*$|什么意思|怎么理解|科普|概念|有何区别|讲解一下/.test(query)&&
    !/项目|工程|配置|出厂|默认|缺省/.test(query))return
  if (query.length > 180 || /[\r\n]|手册|资料|文档|协议表|地址表|原理图|excel|pdf|\.xlsx/i.test(query)) return
  const identifier=query.match(/\b[A-Za-z]\w{1,40}_[A-Za-z0-9_]{2,48}\b/)?.[0]
  if(identifier)return identifier
  if (/站号|从站地址|从机地址|通讯地址|通信地址|设备地址|modbus\s*(?:地址|id)/i.test(query))
    return "默认从站地址"
  if (/波特|baud|串口速率|通[讯信]速率|\b(?:com|us?art|rs485)\s*\d+\b|上行|下行/i.test(query))
    return "默认通讯波特率"
  return undefined
}

// 通用事实只能由有效定义支撑，未计算的预处理条件、注释或重复声明须人工复核。
export function uncertainRows(body:string){
  const rows=body.replace(/\/\*[\s\S]*?\*\//g,m=>m.replace(/[^\r\n]/g," ")).split(/\r?\n/).map(l=>l.replace(/\/\/.*$/,"").trim())
  const first=rows.findIndex(Boolean)
  const guard=rows[first]?.match(/^#\s*ifndef\s+(\w+)$/)?.[1]
  const wrapper=guard&&rows.slice(first+1).find(Boolean)?.match(/^#\s*define\s+(\w+)$/)?.[1]===guard
  const result=new Set<number>(),defs=new Map<string,number>()
  let depth=0
  for(const [i,l] of rows.entries()){
    if(/^#\s*if(?:def|ndef)?\b/.test(l)&&!(wrapper&&i===first))depth++
    if(depth||!l||/^(?:\/|\*)/.test(l))result.add(i+1)
    if(/^#\s*endif\b/.test(l))depth=Math.max(0,depth-1)
    const name=l.match(/^#\s*(?:define|undef)\s+(\w+)/)?.[1]
    if(name){
      if(defs.has(name)){result.add(defs.get(name)!);result.add(i+1)}
      defs.set(name,i+1)
    }
  }
  return result
}

export function collectLines(query:string, body:string) {
  // 保留物理行号。块注释中的旧值和显式禁用的分支不能进入精简证据。
  const rows = body.replace(/\/\*[\s\S]*?\*\//g,comment=>comment.includes("\n")?comment.replace(/[^\r\n]/g," "):comment).split(/\r?\n/)
  // 条件编译信息也属于证据。只消去确定关闭的分支，保留其余条件供本地核对。
  const clean=rows.map(row=>row.replace(/\/\*.*?\*\/|\/\/.*$/g,"").trim())
  const first=clean.findIndex(Boolean)
  const guard=clean[first]?.match(/^#\s*ifndef\s+(\w+)$/)?.[1]
  const guarded=guard&&clean.slice(first+1).find(Boolean)?.match(/^#\s*define\s+(\w+)$/)?.[1]===guard
  const branches:{start:number;end:number;alternative?:number;disabled:boolean;literal:boolean}[]=[]
  const stack:typeof branches=[]
  for(let i=0;i<rows.length;i++){
    const code=clean[i]
    const parent=stack.at(-1)
    if(/^#\s*if(?:def|ndef)?\b/.test(code)){
      const literal=/^#\s*if\s+[01]$/.test(code)
      const branch={start:i,end:rows.length,literal,disabled:!!parent?.disabled||literal&&code.endsWith("0")}
      stack.push(branch)
      if(!(guarded&&i===first))branches.push(branch)
    }else if(parent&&/^#\s*(?:else|elif)\b/.test(code)){
      parent.alternative=i
      if(/^#\s*elif\b/.test(code))parent.literal=false
      parent.disabled=!!stack.at(-2)?.disabled||parent.literal&&!parent.disabled
    }else if(parent&&/^#\s*endif\b/.test(code)){
      parent.end=i
      stack.pop()
    }
    if(stack.at(-1)?.disabled)rows[i]=""
  }
  const result = new Map<number,string>()
  const serial = query === "默认通讯波特率"
  const address = query === "默认从站地址"
  const term = serial ? /baud|波特率/i : address ? /addr|slave_?id|站号|从站地址/i : new RegExp("\\b"+query+"\\b","i")
  const add = (i:number) => {
    const line = rows[i]?.trim()
    if (line && line.length <= 240) result.set(i+1,line)
  }
  for (let i = 0; i < rows.length; i++) {
    const line=rows[i]
    if (line.length > 450 || /^\s*(?:\/\/|\/\*)/.test(line)&& !/(?:COM\d.*(?:固定地址|bps|[0-9]N[12])|(?:FRAM|EEPROM).*(?:默认|出厂))/i.test(line)) continue
    if (serial && /^\s*switch\s*\([^)]*baud\w*(?:code|idx|index)/i.test(line)) {
      // 数值映射须连同 case 标签保留，避免把独立 return 当成默认参数。
      const end=rows.slice(i+1,i+41).findIndex(s=>/^\s*}/.test(s))
      if (end>=0) for (let j=i;j<=i+end+1;j++) add(j)
    } else if (serial && /^#\s*define\s+UART\d+_FIFO_EN\b/i.test(clean[i]))add(i)
    else if (term.test(line)) {
      if (/^\s*#\s*define\b|\]\s*=\s*\{/.test(line) ||
          /^\s*[\w.>\-]+\s*=(?!=)/.test(line) && (!serial || /baud/i.test(line.split("=")[0]) && !/pending|last_/i.test(line)) ||
          serial && /(?:us?art)\w*(?:set|init|baud)\w*\s*\(.*(?:\bCOM\d.*[._]baud|baud\w*\[|[._]baud\b|baud\w*from\w*\()/i.test(line) ||
          /(?:固定|可配置|\bbps\b|[0-9]N[12])/.test(line)) add(i)
    } else if (serial && /(?:COM\d.*(?:固定地址|bps|[0-9]N[12])|(?:FRAM|EEPROM).*(?:默认|出厂))/i.test(line) ||
      (serial || address) && /^\s*static void \w*(?:load|set)_?defaults?\s*\(/i.test(line)) {
      add(i)
    }
  }
  if (![...result.values()].some(line=>term.test(line))) return new Map<number,string>()
  if(!serial&&!address)return result
  for(const n of result.keys()){
    if(!/^static void \w*(?:load|set)_?defaults?\s*\(/i.test(clean[n-1]))continue
    // 遇到下一个代码块、控制语句或函数结束立即截断，不能凭相邻行号跨函数认领赋值。
    let opened=clean[n-1].endsWith("{")
    for(let j=n;j<Math.min(n+20,rows.length);j++){
      const code=clean[j]
      if(!code||!rows[j])continue
      if(!opened&&code==="{"){add(j);opened=true;continue}
      if(!opened||/[{}]|\b(?:if|for|while|switch|return|goto)\b/.test(code)){add(j);break}
    }
  }
  const selected=[...result.keys()]
  for(const b of branches){
    if(b.literal||!selected.some(n=>n>b.start+1&&n<=b.end))continue
    // #elif 令之前的 #if 0 也变为待核对，须保留原始条件。
    result.set(b.start+1,clean[b.start].slice(0,240))
    if(b.alternative!=null)add(b.alternative)
    add(b.end)
  }
  return new Map([...result].sort(([a],[b])=>a-b))
}

export function compactFacts(query:string,citedLines:ProjectFacts["citedLines"],revisions:ProjectFacts["revisions"]):ProjectFacts|undefined {
  if (!citedLines.size) return
  const files=[...citedLines].map(([file,lines])=>file+"\n"+[...lines].map(([n,s])=>n+" | "+s).join("\n"))
  const lookup=baudLookup(query,citedLines)
  if (lookup.length) files.push("零基查表 "+lookup.map(m=>m.key+" → "+m.lookup+" = "+m.value).join("，"))
  const text=files.join("\n")
  // 不截断映射关系或只取某一个接口。超过预算时交还完整检索流程。
  if (text.length<=4600) return {text,citedLines,revisions}
}

// 查表成功时，按方向核对各自的值。两个数字都出现仍可能把上下行写反。
export function matchesFacts(request:string,answer:string,facts:ProjectFacts){
  const rates=[...answer.matchAll(/(\d+)\s*(?:bps|bit\/s|baud)\b/gi)].map(m=>m[1])
  if(rates.length){
    const literals=new Set([...facts.citedLines.values()].flatMap(lines=>[...lines.values()].flatMap(line=>line.match(/\d+/g)||[])))
    if(rates.some(n=>!literals.has(n)))return false
  }
  const lookup=baudLookup("默认通讯波特率",facts.citedLines)
  if(!lookup.length)return true
  const up=/上行|upstream/i,down=/下行|downstream/i
  const askedUp=up.test(request),askedDown=down.test(request)
  const named=[...answer.matchAll(/上行|下行|upstream|downstream/gi)]
  return lookup.every(item=>{
    const upstream=/upstream/i.test(item.key)
    if(askedUp!==askedDown&&upstream!==askedUp)return true
    const pieces=named.filter(m=>up.test(m[0])===upstream).map(m=>answer.slice(m.index!+m[0].length).split(/上行|下行|upstream|downstream/i)[0])
    if(!named.length && askedUp!==askedDown)pieces.push(answer)
    if(!named.length && !askedUp && !askedDown)return true
    return pieces.some(s=>s.match(/\d{3,}/)?.[0]===item.value)
  })
}
