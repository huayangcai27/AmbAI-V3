// 只显示服务在模型目录中明确返回的币种和单价。不从模型名称、折扣倍率或余额推算。
type Price = { currency:string; input?:number; output?:number; cached?:number; write?:number }
export type Rates = Record<string,Price & {offPeak?:Price; window?:string}>
export function readRates(list:unknown[],allowed:string[]):Rates|undefined {
  const rows:Rates=Object.create(null)
  for(const row of list){
    if(!row || typeof row!=="object" || !("id" in row) || typeof row.id!=="string" ||
        !allowed.includes(row.id)|| !("pricing" in row))continue
    const p=row.pricing as Record<string,unknown>
    if(!p||typeof p.currency!=="string"||!["USD","CNY","EUR"].includes(p.currency))continue
    const currency=p.currency
    function price(data:Record<string,unknown>):Price|undefined {
      if(!data||typeof data!=="object"||data.currency&&data.currency!==currency)return
      const unit=data.unit??p.unit
      function read(key:string,alias:string){
        const direct=data[key+"_per_million"]
        const v=direct??data[key]??data[alias]
        if(typeof v!=="number" && !(typeof v==="string" && /^\d+(\.\d+)?$/.test(v)))return
        const mult=direct!=null||unit==="per_million_tokens"?1:unit==="per_token"?1e6:0
        const n=Number(v)*mult
        return mult&&Number.isFinite(n)&&n>=0?n:undefined
      }
      const input=read("input","prompt"),output=read("output","completion"),
        cached=read("cache_read","input_cache_read"),write=read("cache_write","input_cache_write")
      if([input,output,cached,write].some(n=>n!=null))return {currency,input,output,cached,write}
    }
    const base=price(p)
    if(!base)continue
    const offPeak=price(p.off_peak as Record<string,unknown>)
    const window=typeof p.off_peak_hours==="string" && /^[\d:–+ —~至UTC()时区北京-]{3,48}$/.test(p.off_peak_hours)?p.off_peak_hours:undefined
    rows[row.id]={...base,offPeak,window}
  }
  return Object.keys(rows).length?rows:undefined
}
export function rateText(rates:Rates|undefined,id:string){
  const r=rates?.[id]
  if(!r||!r.currency)return ""
  const line=(p:Price)=>[["输入",p.input],["输出",p.output],["缓存读",p.cached],["缓存写",p.write]]
    .filter(([,n])=>n!=null).map(([label,n])=>label+" "+Number(Number(n).toPrecision(10))).join(" · ")
  return r.currency+" / 百万 token　"+line(r)+(r.offPeak?"　闲时"+(r.window?" "+r.window:"")+"　"+line(r.offPeak):"")
}
