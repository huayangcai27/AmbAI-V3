import { describe,expect,it } from "vitest"
import { observeProgress, splitFocus } from "../src/main/modelProgress"
import type { ModelProgress } from "../src/shared/agent"

function stream(){
  const seen:ModelProgress[]=[]
  const push=observeProgress(state=>seen.push(state))
  const frame=(data:object)=>Buffer.from("event: response\r\ndata: "+JSON.stringify(data)+"\r\n\r\n")
  return {seen,push,frame}
}

describe("按模型区分 Responses 原生思考与公开摘要",()=>{
  it("DeepSeek 中文分片实时增长，完整帧不重复，保留超过摘要上限的内容和真实用量",()=>{
    const {frame}=stream()
    const seen:ModelProgress[]=[]
    const push=observeProgress(s=>seen.push(s),true,true)
    const text="分区"+"测试".repeat(3800)
    const item={type:"reasoning",encrypted_content:"隐藏密文",content:[{type:"reasoning_text",text}]}
    const chunk=frame({type:"response.reasoning_text.delta",delta:"分区"})
    for (const byte of chunk) push(Buffer.from([byte]))
    expect(seen.at(-1)).toEqual({phase:"thinking",summary:"",reasoning:"分区"})
    push(frame({type:"response.reasoning_text.delta",delta:text.slice(2)}))
    expect(seen.at(-1)?.reasoning).toBe(text)
    push(frame({type:"response.reasoning_text.done",text}))
    push(frame({type:"response.output_item.done",item}))
    push(frame({type:"response.output_text.delta",delta:"【分析要点】隐藏要点\n隐藏正文"}))
    push(frame({type:"response.completed",response:{output:[item],usage:{output_tokens_details:{reasoning_tokens:241}}}}))
    expect(seen.at(-1)).toEqual({phase:"checking",summary:"",reasoning:text,reasoningTokens:241})
    expect(JSON.stringify(seen)).not.toContain("隐藏")
  })
  it("DeepSeek 只有完成帧时按内容块取文本，忽略其他类型和密文",()=>{
    const {frame}=stream()
    const states:ModelProgress[]=[]
    const push=observeProgress(s=>states.push(s),false,true)
    push(frame({type:"response.completed",response:{output:[
      {type:"reasoning",content:[{type:"reasoning_text",text:"甲"},{type:"reasoning_text",text:"乙"}]},
      {type:"message",content:[{type:"reasoning_text",text:"误标"}]},
      {type:"reasoning",encrypted_content:"密文",content:[{type:"tool",text:"工具"}]}
    ]}}))
    expect(states).toEqual([{phase:"checking",summary:"",reasoning:"甲\n\n乙"}])
  })
  it("跨中文分片、完整帧和最终帧不重复，不透出原始推理和正文",()=>{
    const {seen,push,frame}=stream()
    const first={type:"reasoning",summary:[{type:"summary_text",text:"检查分区"}],encrypted_content:"隐藏密文",
      content:[{type:"reasoning_text",text:"隐藏推理"}]}
    const data=Buffer.concat([
      frame({type:"response.created"}),
      frame({type:"response.reasoning_text.delta",delta:"隐藏片段"}),
      frame({type:"response.reasoning_summary_text.delta",delta:"检查"}),
      frame({type:"response.reasoning_summary_text.delta",delta:"分区"}),
      frame({type:"response.reasoning_summary_text.done",text:"检查分区"}),
      frame({type:"response.output_item.done",item:first}),
      frame({type:"response.output_text.delta",delta:"隐藏正文"}),
      frame({type:"response.completed",response:{output:[first]}})
    ])
    for(let i=0;i<data.length;i+=3)push(data.subarray(i,i+3))
    expect(seen.map(x=>x.phase)).toEqual(["processing","thinking","thinking","writing","checking"])
    expect(seen.at(-1)?.summary).toBe("检查分区")
    expect(JSON.stringify(seen)).not.toContain("隐藏")
  })
  it("仅按本轮约定提取独立的分析要点，不会吞掉普通正文",()=>{
    const {push,seen,frame}=stream()
    const states:ModelProgress[]=[]
    const show=observeProgress(state=>states.push(state),true)
    for (const delta of ["【分析","要点】检查实测范围。","\n先别","修改。"]) {
      const data=frame({type:"response.output_text.delta",delta})
      push(data)
      show(data)
    }
    expect(seen.at(-1)?.focus).toBeUndefined()
    expect(states.at(-1)?.focus).toBe("检查实测范围。")
    expect(splitFocus("【分析要点】检查实测范围。\r\n先别修改。")).toEqual({focus:"检查实测范围。",answer:"先别修改。"})
    for(const raw of ["没有标记","【分析要点】只有一行","答复\n【分析要点】引用\n其余内容"])
      expect(splitFocus(raw)).toEqual({focus:"",answer:raw})
    show(frame({type:"response.completed",response:{output:[{type:"reasoning",summary:[{type:"summary_text",text:"公开摘要"}]}]}}))
    expect(states.at(-1)).toEqual({phase:"checking",summary:"公开摘要"})
  })
  it("没有公开摘要时只给进度，超长、无效帧不中断后续事件",()=>{
    const {push,seen,frame}=stream()
    push(Buffer.from("data: {bad}\n\ndata: "+"x".repeat(300000)))
    push(Buffer.from("\n\n"))
    push(frame({type:"response.output_item.added",item:{type:"reasoning",content:["x"]}}))
    expect(seen).toEqual([{phase:"thinking",summary:""}])
    push(frame({type:"response.completed",response:{output:[{type:"reasoning",summary:[{type:"summary_text",text:"好".repeat(5000)}]}]}}))
    expect(seen.at(-1)?.summary).toHaveLength(4096)
  })
})
