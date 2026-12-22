import type { ModelProgress } from "../shared/agent"

// 仅在主动请求了面向用户的分析要点时识别首行。没有标记时保留原答复。
export function splitFocus(raw: string) {
  const match = /^\s*【分析要点】[ \t]*([^\r\n]{1,160})\r?\n/.exec(raw)
  const focus = match?.[1].trim()
  const answer = match && raw.slice(match[0].length).trim()
  return focus && answer ? {focus,answer} : {focus:"",answer:raw}
}

// 按输出项和内容块合并，完成帧覆盖同一块的流式增量。
function textParts(limit: number) {
  const parts = new Map<string,string>()
  let size = 0
  return {
    put(key:string, text:unknown, delta=false) {
      if (typeof text !== "string" || !text || (!parts.has(key) && parts.size >= 32)) return
      const old = parts.get(key) || ""
      const available = limit - size + old.length
      if (available <= 0 || (delta && old.length >= available)) return
      const full = delta ? old + text : text
      const value = full.length > available ? full.slice(0,available-1)+"…" : full
      size += value.length - old.length
      parts.set(key,value)
    },
    read: () => [...parts.values()].join("\n\n").trim()
  }
}

// 仅已识别的 DeepSeek 路由接收其明文 reasoning_text，密文、工具参数和答复正文不作推理展示。
export function observeProgress(report: (state: ModelProgress) => void, wantsFocus = false, deepSeek = false) {
  const decoder = new TextDecoder()
  let buffer = "", skip = false
  const summaries = textParts(4096)
  const native = textParts(256*1024)
  let reasoningTokens: number | undefined
  let phase: ModelProgress["phase"] = "waiting"
  let previous = "", previousNative = "", prefix = "", focus = "", previousFocus = ""
  const update = (next: ModelProgress["phase"]) => {
    if (phase === "checking") return
    if (phase === "writing" && next !== "checking") next = "writing"
    const summary = summaries.read()
    const reasoning = native.read()
    if (phase === next && previous === summary && previousNative === reasoning && previousFocus === focus) return
    previousNative = reasoning
    previousFocus = focus
    previous = summary
    phase = next
    report({phase, summary,...(reasoning ? {reasoning} : {}),
      ...(reasoningTokens != null ? {reasoningTokens} : {}),
      ...(focus && !summary && !reasoning ? {focus} : {})})
  }
  function item(it:{type?:unknown;summary?:unknown;content?:unknown} | null,index:number) {
    if (it?.type !== "reasoning") return
    if (deepSeek && Array.isArray(it.content)) {
      it.content.slice(0,32).forEach((s:{type?:unknown;text?:unknown}|null,i:number)=>{
        if (s?.type === "reasoning_text") native.put(index+":"+i,s.text)
      })
    }
    if (!Array.isArray(it.summary)) return
    it.summary.slice(0,32).forEach((s:{type?:unknown;text?:unknown}|null,i:number)=>{
      if (s?.type === "summary_text") summaries.put(index+":"+i,s.text)
    })
  }
  function event(data:string) {
    let e
    try { e = JSON.parse(data) } catch { return }
    if (!e || typeof e.type!=="string") return
    const index=Number.isSafeInteger(e.output_index) ? e.output_index : 0
    const key=index+":"+(Number.isSafeInteger(e.summary_index)?e.summary_index:0)
    switch(e?.type) {
      case "response.created":
      case "response.in_progress":
        if (phase === "waiting") update("processing")
        break
      case "response.reasoning_text.delta":
      case "response.reasoning_text.done": {
        if (!deepSeek) break
        const delta = e.type.endsWith(".delta")
        const content = Number.isSafeInteger(e.content_index) ? e.content_index : 0
        native.put(index+":"+content,delta ? e.delta : e.text,delta)
        update("thinking")
        break
      }
      case "response.reasoning_summary_text.delta":
      case "response.reasoning_summary_text.done":
        summaries.put(key,e.type.endsWith(".delta") ? e.delta : e.text,e.type.endsWith(".delta"))
        update("thinking")
        break
      case "response.output_item.added":
      case "response.output_item.done":
        if (e.item?.type === "reasoning") {
          item(e.item,index)
          update("thinking")
        } else if (e.item?.type === "message") update("writing")
        break
      case "response.output_text.delta":
        if (wantsFocus && typeof e.delta === "string") {
          prefix += e.delta.slice(0,256-prefix.length)
          if (prefix.includes("\n") || prefix.length===256) {
            focus = splitFocus(prefix+"…").focus
            wantsFocus=false
            prefix=""
          }
        }
        update("writing")
        break
      case "response.completed": {
        const tokens=e.response?.usage?.output_tokens_details?.reasoning_tokens
        if (Number.isSafeInteger(tokens) && tokens>=0) reasoningTokens=tokens
        if (Array.isArray(e.response?.output)) e.response.output.forEach(item)
        update("checking")
      }
    }
  }
  return (chunk: Uint8Array) => {
    buffer += decoder.decode(chunk,{stream:true})
    // 超长单帧跳过到下个分隔符，不截断发往 CLI 的字节流。
    for (;;) {
      const split = /\r?\n\r?\n/.exec(buffer)
      if (!split) {
        if (buffer.length > 256*1024) { skip=true; buffer=buffer.slice(-3) }
        return
      }
      const frame=buffer.slice(0,split.index)
      buffer=buffer.slice(split.index+split[0].length)
      if (!skip && frame.length<=256*1024) {
        const data=frame.split(/\r?\n/).filter(s=>s.startsWith("data:")).map(s=>s.slice(5).trimStart()).join("\n")
        if (data.startsWith("{")) event(data)
      }
      skip=false
    }
  }
}
