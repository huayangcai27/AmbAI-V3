// 任务要求独立于原话，只补充核对方法。不得据此决定可写文件、工具或审批状态。
export function assistantBrief(request: string, editable: boolean) {
  const check = /出厂|默认|缺省|default/i.test(request)
    ? "按所问对象追踪赋值、映射和最终生效点。分清出厂值、初始化临时值和设备保存值。"
    : /对比|比较|区别|差别|差异|compare/i.test(request)
      ? "使用相同口径逐项对照各对象。缺少一方证据就指出，不能用另一方代替。"
      : /为什么|原因|异常|故障|排查|失败|报错/.test(request)
        ? "定位触发条件和实际影响，区分已证实的原因与推测，给出最直接的核实办法。"
        : "只解决当前问题。若有指代，结合本话题最近的用户更正补足对象，不推断新增需求。"
  return {
    scope: editable ? "仅可按原话和 files 提出候选，保留全部限制。" : "只读，讨论与可行性咨询不能转为实施。",
    check,
    acceptance: "检查关键数值、单位、适用对象和例外。工程事实以当前材料为准，旧回答不能当作新证据。"
  }
}

// 使用分段文本，让不支持响应结构的渠道也能一次返回结论与可选证据。
export const answerInstruction = [
  "只说材料能证明的内容。追问指定接口时直接沿用用户的接口名，不自行添加主从、上下行等头衔。不要根据变量名猜业务方向，共享参数也不代表方向相同。仅询问默认值时，不推测联动关系或设备现值。",
  "你负责审核并提炼最终答复。先用一两句日常用语回答实际问题，通常不超过 100 字。重要的例外、风险或证据不足必须在这里说明。",
  "查数值时正文限两句、尽量 60 字内。第一句只给业务接口名、数值和单位。第二句只留可能改变使用结果的条件。未指定接口就答主通讯口，有独立上下行时分别给值。未问的辅助口、代码标识符、赋值和映射全部放到依据。不要把配置字段数当作物理端口数，未问数量就不报数量。",
  "有依据时另起一行写【核对依据】，再列决定结论的具体证据，包含对应数值和来源。文件名、行号必须来自本轮材料。不要重复总结。",
  "无依据、闲聊或只要求答案时省略该段。用户要求详细说明、完整成果、原样输出或指定格式时直接按要求交付全文，不拆段。"
].join("\n")

// 当工程明确给出双向默认配置时，泛问应覆盖两个方向，不能只汇报主口。
export function checkBothDirections(request:string,material:string){
  if(customFormat(request)||!/波特|baud/i.test(request)||!/默认|出厂|缺省|default/i.test(request)||
    /上行|下行|主口|主[机站]|主通[信讯]|从[机站]|单个|只|仅|串口\s*\d|(?:com|uart|rs485)\s*\d|upstream|downstream/i.test(request))return false
  const defines=material.match(/#\s*define\s+\w+/gi)?.filter(m=>/baud/i.test(m)&&/default/i.test(m))||[]
  return defines.some(m=>/upstream/i.test(m))&&defines.some(m=>/downstream/i.test(m))
}

function customFormat(request: string) {
  return /详细|展开|完整|全文|逐[行条项]|原样|严格|指定格式|翻译|生成|报告|清单|表格|代码示例|\b(?:json|csv|yaml|xml|markdown)\b/i.test(request)
}

// 只有结论和证据都写出同类量时才比较。不能从行号、接口编号或十六进制片段推断参数。
function quantities(text: string) {
  const result = new Map<string,Set<number>>()
  for (const hit of text.matchAll(/(?:^|[^a-z0-9_.])(\d+(?:\.\d+)?)[* \t]*(bps|bit\/s|baud|波特|ms|毫秒|Hz|KiB|MiB)(?![a-z])/gi)) {
    const unit = hit[2].toLowerCase().replace(/^(baud|bit\/s|波特)$/,"bps").replace("毫秒","ms")
    const group = result.get(unit) || new Set<number>()
    group.add(Number(hit[1]))
    result.set(unit, group)
  }
  return result
}

// 只保留能在相应源码行找到数值或标识符的定位。无法核对时保留文件名，不猜替代行号。
export function checkedCitations(detail:string,files?:Map<string,Map<number,string>>){
  if(!files?.size||detail.includes("```"))return detail
  const loc=/[\w.\-/\\\u3400-\u9fff]{1,300}\.(?:cpp|hpp|cc|asm|c|h|s)(?:`?\s*第\s*\d+(?:\s*[-~–至]\s*\d+)?\s*行|:\d+(?:[-~–至]\d+)?(?=`|[，,、：:。]|\s|$)(?!\s*(?:bps|baud|bit\/s|ms|Hz|KiB|MiB)))/gi
  return detail.split("\n").map(line=>line.replace(loc,(hit:string,offset:number)=>{
    const [,file,tick,from,to]=/^(.+?)(`?)(?:\s*第\s*|[:：]\s*)(\d+)(?:\s*[-~–至]\s*(\d+))?/.exec(hit)!
    const name=file.replaceAll("\\","/").toLowerCase()
    const matches=[...files].filter(([f])=>f.toLowerCase()===name||f.toLowerCase().endsWith("/"+name))
    const last=Number(to||from)
    if(matches.length!==1||last<Number(from)||last-Number(from)>40||!Number.isSafeInteger(last))return file+tick
    let source=""
    for(let n=Number(from);n<=last;n++){
      const row=matches[0][1].get(n)
      if(row==null)return file+tick
      source+=" "+row
    }
    const claim=line.slice(offset+hit.length).split(/[；;。]/)[0]
    const tokens=claim.match(/\b(?:0x[\da-f]+|\d{3,}(?=U?\b|bps)|[a-z_]\w{3,}\b)/gi)||[]
    const values=tokens.filter(s=>/^\d/.test(s))
    const found=new Set(source.toLowerCase().match(/[a-z_]\w*|0x[\da-f]+|\d+/g))
    const supported=values.length?values.every(s=>found.has(s.toLowerCase())):tokens.some(s=>found.has(s.toLowerCase()))
    return supported?hit:file+tick
  })).join("\n")
}

/** 只处理已经通过只读解析的正文。简答无需额外请求，兼容旧模型的整段输出。 */
export function presentAnswer(body: string, request: string) {
  const marker = /^[ \t]*(?:#{1,6} +)?(?:\*\*)?【核对依据】(?:\*\*)?[ \t]*[：:]?[ \t]*/m.exec(body)
  if (customFormat(request) || body.startsWith("```")) return { answer: body }
  let answer = body, detail = ""
  if (marker) {
    answer = body.slice(0, marker.index).trim()
    detail = body.slice(marker.index + marker[0].length).trim()
  } else if (body.length > 180 && !body.includes("```")) {
    const split = body.search(/\r?\n\s*\r?\n|(?<=。)\s*(?=(?:[-*] |依据|来源|原因|具体|例如|[1一][.、]))/)
    const end = split > 0 && split <= 180 ? split : body.search(/(?<=[。！？])(?=\S)/)
    if (end > 0 && end <= 180) {
      answer = body.slice(0, end).trim()
      detail = body.slice(end).trim()
    }
  }
  if (!answer) return { answer: detail || body }
  if (!detail || detail === answer) return { answer }
  const evidence = quantities(detail)
  // 依据里可能只在第一个参数后标注单位，源码字面量也可能带 U 后缀。
  const literals = new Set(Array.from(detail.matchAll(/(?:^|[^a-z0-9_.])(\d+(?:\.\d+)?)(?:ul?|l)?(?![a-z0-9_.])/gi),m=>Number(m[1])))
  for (const [unit,values] of quantities(answer)) {
    const cited = evidence.get(unit)
    if (cited && [...values].some(value=>!cited.has(value) && !literals.has(value))) {
      return { answer: "结论中的数值与列出的依据未能对应，暂时无法确认。", detail: answer + "\n\n" + detail }
    }
  }
  const caution = /未(?:能|经|验证|确认|核实)|无法确认|不能确定|证据不足|可能导致|存在(?:冲突|风险)|有风险|不一致/
  if (caution.test(detail) && !caution.test(answer)) {
    const note = detail.split(/[。\n！？]/).find(line=>caution.test(line))?.trim()
    answer += "\n\n" + (note && note.length <= 90 ? note + "。" : "还有风险或未核实的条件，请展开查看依据。")
  }
  return { answer, detail }
}
