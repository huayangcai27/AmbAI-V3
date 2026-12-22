export type ModelWindow = { total: number; outputCap?: number }
export type UsageSections = { system:number; material:number; history:number; steps:number; request:number }
export type ContextUsage = {
  model:string
  sections:UsageSections
  images:number
  measured?:number
  cached?:number
  estimate:number
  total?:number
  outputReserve?:number
  safety?:number
  available?:number
}

const positive=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>0&&n<=100_000_000

// 仅提取服务明确声明的容量，不由别名推断实际模型。max_tokens 的含义随服务而异，不能当作总窗口。
export function readWindows(rows:unknown[],models:string[]){
  const pairs=new Map<string,ModelWindow>()
  for(const entry of rows){
    if(!entry||typeof entry!=="object")continue
    const w=entry as Record<string,unknown>
    const total=w.context_window??w.context_length??w.max_context_length
    if(typeof w.id!=="string"||!models.includes(w.id)||!positive(total)||total<256)continue
    const cap=w.max_output_tokens
    pairs.set(w.id,positive(cap)?{total,outputCap:cap}:{total})
  }
  return pairs.size?Object.fromEntries(pairs):undefined
}

// 不保存提示原文。分类只作估算，实际总输入以当次模型回执为准。
export function estimateText(text:string){
  let latin=0,other=0
  for(const char of text)if(char.charCodeAt(0)<128)latin++;else other++
  return Math.ceil(latin/3.5+other)
}

export function usageSnapshot(model:string,sections:UsageSections,images:number,window?:ModelWindow):ContextUsage{
  const estimate=Object.values(sections).reduce((sum,count)=>sum+count,0)
  const value={model,sections,images,estimate}
  if(!window)return value
  // 未指定最大输出时，按窗口八分之一估计回答预留，且不超过服务上限。安全余量按 5% 估计。
  const total=window.total
  const outputReserve=Math.min(Math.ceil(total/8),window.outputCap??total)
  const safety=Math.ceil(total*0.05)
  return {...value,total,outputReserve,safety,available:total-outputReserve-safety}
}
