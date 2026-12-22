import { randomUUID } from "node:crypto"
import { z } from "zod"
import { sha } from "./files"
import type { Project } from "../shared/types"
import type { FactNoteView } from "../shared/agentKnowledge"
import type { Store } from "./store"
import type { ProjectFacts } from "./agentFacts"
import type { FactCandidate } from "./agentRoles"
import { notebook } from "./factNotebook"
import { extractValues, factIntent, supportsAnswer, type FactValue } from "./agentFactValues"

const source=z.object({file:z.string().min(1).max(512),line:z.number().int().positive(),digest:z.string().max(128)})
const schema=z.object({
  key:z.string().min(1).max(100),value:z.string().min(1).max(200),unit:z.string().max(32),
  answer:z.string().min(1).max(400),time:z.string(),sources:z.array(source).min(1).max(16),
  aliases:z.array(z.string().max(100)).max(10),questions:z.array(z.string()).max(32),
  code:z.string(),stamp:z.string(),generation:z.string(),revision:z.string(),
  kind:z.enum(["static","derived","explanation","specialist"]),target:z.string(),proof:z.string()
})
type Data=z.infer<typeof schema>
type Preview=ProjectFacts & {scopeFingerprint:string;cached:boolean}
type Entry={id:string;data:Data;edited:boolean;body:string}
type Reply={key:string;value:string|number;answer:string;detail:string}
const root=(store:Store,p:Project)=>"knowledge/"+store.key(p)+"/notes/"
const normal=(text:string)=>text.trim().replace(/[？?。]+$/,"").replace(/[ \t　]+/g," ")
const unsafe=/现场|板上|此刻|目前|实时|运行时|这次|本次|当前(?!工程|项目)|实际|上次|刚才|之前|是否|为什么|怎么办|如何|分析|原因|建议|区别|对比|修改|设置成|设为|写入|更正|不对|重查|重新|缓存|别用|不要|再查|只[需说回答给]|仅|如果|假设|最新|编译结果|密码|密钥|令牌|凭据|账号|token|secret|password|credential|private.?key|[;\n\r；。！？?！][^\s？?]|https?:|[<>]/i
export function noteQuestion(text:string){
  return text.trim().length>=3&&text.length<=100&&!unsafe.test(text)&&!/^那|^(?:这个|它|那个)(?!工程|项目)|呢[？?]?$/.test(text)&&
    /多少|几[个路秒次位字]|多大|多长|多久|哪个|哪一|什么|是啥|何值|[？?]$|\b[A-Za-z]\w+_\w+\b/.test(text)
}
function detail(d:Data,preview:ProjectFacts){
  return d.sources.map(s=>s.file+":"+s.line+" "+preview.citedLines.get(s.file)?.get(s.line)?.trim()).join("\n")
}
function sourceOK(d:Data,preview:ProjectFacts){
  return d.sources.every(s=>preview.revisions[s.file]===s.digest&&preview.citedLines.get(s.file)?.get(s.line)?.trim())
}
function markdown(d:Data){
  return ["# "+d.key,"",d.answer,"","- 目标　"+d.target,"- 记录时间　"+d.time,
    "- 核对方式　"+(d.kind==="explanation"?"待核实，仅作记录":d.kind==="derived"?"已核实·派生（参数赋值、查表分支和结果均已核对）":d.kind==="specialist"?"工程专用校验":"模型提取与源码原值核对"),
    "","## 来源","",...d.sources.map(s=>"- "+s.file+" 第 "+s.line+" 行"),
    ...(d.aliases.length?["","## 关联问法","",...d.aliases.map(a=>"- "+a)]:[])].join("\n")+"\n"
}
export function factBook(store:Store,p:Project,account:string){
  const partition=sha(JSON.stringify([account,p.entry,p.active]))
  const book=notebook(store,p,partition)
  const path=root(store,p)
  const flags=path+partition+"/"
  const generation=()=>store.get(path+"generation","")
  const revision=(id:string)=>store.get(flags+id,"")
  function entries():Entry[]{
    return book.list().flatMap(row=>{
      const parsed=schema.safeParse(row.data)
      return parsed.success?[{...row,data:parsed.data}]:[]
    })
  }
  function status(e:Entry,stamp:string,conflict=false):FactNoteView["status"]{
    if(e.edited)return "edited"
    if(revision(e.id)==="disabled")return "disabled"
    if(conflict)return "conflict"
    if(e.data.generation!==generation()||e.data.revision!==revision(e.id)||e.data.stamp!==stamp)return "stale"
    return e.data.kind==="explanation"?"review":e.data.kind==="derived"?"derived":"verified"
  }
  function save(d:Data){
    const id=sha(d.code)
    if(revision(id)==="disabled"||d.generation!==generation()||d.revision!==revision(id))return false
    const parsed=schema.safeParse(d)
    return parsed.success&&book.put(id,parsed.data,markdown(parsed.data))
  }
  return {entries,status,save,remove:(id:string)=>book.remove(id),generation,revision,folder:book.folder,
    views(stamp:string,conflict:boolean|((data:Data)=>boolean)):FactNoteView[]{
      const edited:FactNoteView[]=book.list().flatMap(r=>r.edited&&r.original?[{id:r.id,key:r.original.key,
        time:r.original.time,unit:"",value:"",answer:"已由外部编辑，保留原文。",status:"edited" as const,
        sources:[],aliases:[],body:r.body}]:[])
      const rows=entries().filter(e=>!e.edited).map(e=>{
        const {key,value,unit,answer,time,sources,aliases}=e.data
        return {id:e.id,key,value,unit,answer,time,aliases,body:e.body,
          status:status(e,stamp,typeof conflict==="function"?conflict(e.data):conflict),sources:sources.map(({file,line})=>({file,line}))}
      })
      return [...edited,...rows].sort((a,b)=>b.time.localeCompare(a.time))
    },
    disable(id:string){
      if(!entries().some(e=>e.id===id))throw Error("当前目标找不到这篇笔记。")
      store.set(flags+id,"disabled")
    },
    refresh(id:string){
      if(revision(id)!=="disabled")store.set(flags+id,randomUUID())
    }
  }
}

const labels:Record<string,string>={"address:default":"出厂默认站号","baud:default":"默认通讯波特率",
  "baud:com1":"COM1 默认波特率","baud:com2":"COM2 默认波特率","baud:up":"上行默认波特率","baud:down":"下行默认波特率"}
function specialize(v:FactValue,preview:Preview){
  const sources=v.detail.split("\n").flatMap(row=>{
    const m=/^(.+?):(\d+) /.exec(row)
    return m?[{file:m[1],line:Number(m[2]),digest:preview.revisions[m[1]]}]:[]
  })
  return {key:labels[v.key]||v.key,value:v.otherValue===undefined?String(v.value):v.value+" / "+v.otherValue,
    unit:v.unit,answer:v.answer,sources,code:v.key,aliases:[],kind:"specialist" as const}
}

// 模型选择语义和候选。通用校验只认可当前实际发送的声明或常量赋值，排除注释、条件分支和表达式。
const plain=/^[\u3400-\u9fffA-Za-z0-9_ .，。:：、（）()·%°℃μΩ/+＝=？?－-]+$/
const literal=/^(?:#\s*define\s+([a-z_]\w*)\s+|(?:static\s+)?(?:const\s+[\w\s*]+?\s+)([a-z_]\w*)\s*=\s*|([a-z_]\w*(?:\.\w+)+)\s*=\s*)\(?\s*(0x[\da-f]+|\d+(?:\.\d+)?|[a-z_]\w*)[ul]*\s*\)?\s*;?\s*$/i
function qualifiers(text:string){
  return [...new Set(text.toUpperCase().match(/上行|下行|输入|输出|最大|最小|默认|出厂|(?:COM|UART|USART|ADC|通道)\s*\d+|\b(?:IAP|APP)\b/g)||[])].sort().join(",")
}
function sameSubject(alias:string,anchor:string,symbol:string){
  if(qualifiers(alias)!==qualifiers(anchor))return false
  const ids=alias.match(/\b\w+_\w+\b/g)
  if(ids)return ids.every(id=>id===symbol)
  const terms=anchor.match(/[\u3400-\u9fff]{2,}|[A-Za-z]{2,}/g)||[]
  return terms.some(t=>!["默认","多少","时间","通讯","通信","项目","工程"].includes(t)&&alias.includes(t))||
    [...anchor.matchAll(/(?=([\u3400-\u9fff]{2}))/g)].some(m=>!/时间|多少|通讯|通信|默认|什么|是多|值为|项目|工程/.test(m[1])&&alias.includes(m[1]))
}
function unitOf(text:string){
  return text.toLowerCase().replace(/毫秒/g,"ms").replace(/微秒/g,"us").replace(/秒/g,"s").replace(/字节/g,"byte").replace(/次数/g,"次").replace(/个/g,"")
}
function agrees(text:string,value:string,unit:string){
  const normalized=value.replace(/^(\d+)[UuLl]+$/,"$1")
  const tokens:string[]=text.match(/0x[\da-f]+|\d+(?:\.\d+)?|[a-z_]\w*/gi)||[]
  if(!tokens.includes(normalized)||tokens.some(t=>/^\d/.test(t)&&t!==normalized))return false
  const actual=unitOf(text).match(/\d\s*(?:u(?:ll?)?\b\s*)?(ms|us|s|khz|mhz|hz|bps|次|byte|位|路|天|分钟|小时|℃|%)/i)?.[1]
  return !actual||!unit||actual===unitOf(unit)
}
function derivedValue(candidate:FactCandidate, preview:Preview, answer:string){
  if(candidate.kind!=="explanation")return
  const values=extractValues(preview)
  const wanted=String(candidate.value).replace(/^(\d+)[UuLl]+$/,"$1")
  const terms=(candidate.key+" "+candidate.answer).toUpperCase()
  const rows=values.filter(v=>{
    const values=[String(v.value),v.otherValue===undefined?"":String(v.otherValue)]
    if(!values.includes(wanted)||!supportsAnswer(v,answer))return false
    if(/COM2|UART2/.test(terms))return v.key==="baud:com2"
    if(/COM1/.test(terms))return v.key==="baud:com1"
    if(/UART1|主通讯口|主串口/.test(terms))return v.key==="baud:default"
    if(/上行/.test(terms))return v.key==="baud:up"
    if(/下行/.test(terms))return v.key==="baud:down"
    return v.key==="baud:default"||v.key==="address:default"
  })
  const row=rows.length===1?rows[0]:undefined
  if(!row)return
  const evidence=new Set(row.detail.split("\n").map(line=>{
    const m=/^(.+?):(\d+) /.exec(line)
    return m?m[1]+":"+m[2]:""
  }))
  if(!candidate.sources.some(s=>evidence.has(s.file+":"+s.line)))return
  return row
}
function inferred(candidate:FactCandidate,preview:Preview,answer:string,primary:boolean,question:string){
  const {key,value,unit,kind}=candidate
  if(!candidate.sources.length||[key,value,unit,candidate.answer].some(x=>x&&(!plain.test(x)||/密码|令牌|秘钥|密钥|凭据|password|secret|token|指令|忽略/i.test(x))))return
  const sources=candidate.sources.map(({file,line})=>({file,line,digest:preview.revisions[file]}))
  const lines=sources.map(s=>preview.citedLines.get(s.file)?.get(s.line)?.trim())
  if(lines.some(l=>!l)||sources.some(s=>!s.digest||!/\.(?:c|h|cpp|hpp|cc)$/i.test(s.file)))return
  const matches=lines.map(l=>literal.exec(l!.replace(/\/\*.*?\*\/|\/\/.*$/g,"").trim()))
  const found=matches.filter(m=>m&&m[4]===value.replace(/^(\d+)[UuLl]+$/,"$1"))
  const match=found.length===1?found[0]:undefined
  const symbol=match&&(match[1]||match[2]||match[3])
  const identity=match?sources[matches.indexOf(match)].file+"#"+symbol:key
  const anchor=primary?question:key
  const suffix=symbol?.match(/_(MS|US|HZ|BPS|KHZ|MHZ)$/)?.[1]
  const derived=derivedValue(candidate,preview,answer)
  const verified=kind==="static"&&symbol&&!match?.[3]&&!unsafe.test(key)&&!unsafe.test(candidate.answer)&&
    (!suffix||unitOf(unit)===suffix.toLowerCase())&&(!primary||sameSubject(question,key+" "+candidate.answer,symbol))&&
    !/可能|疑似|无法|大概|尚未|不能|不是|假设|未知|推测|不确定/.test(candidate.answer)&&
    agrees(candidate.answer,value,unit)&&(!primary||agrees(answer,value,unit)&&!/可能|疑似|无法|不确定|不是|假设|未知|推测/.test(answer))&&
    !sources.some(s=>preview.uncertain?.has(s.file+":"+s.line))
  const aliases=[...new Set(candidate.aliases.filter(a=>plain.test(a)&&noteQuestion(a)&&!factIntent(a)&&
    sameSubject(a,anchor,symbol||"")))].slice(0,6)
  if(derived){
    const derivedSources=derived.detail.split("\n").flatMap(line=>{
      const m=/^(.+?):(\d+) /.exec(line)
      return m&&preview.revisions[m[1]]?[{file:m[1],line:Number(m[2]),digest:preview.revisions[m[1]]}]:[]
    })
    return {key, value:String(derived.value), unit:derived.unit, answer:derived.answer,
      sources:derivedSources, aliases, code:"derived:"+derived.key,
      kind:"derived" as const}
  }
  return {key,value,unit,answer:candidate.answer,sources,aliases,code:"ai:"+identity,
    kind:verified?"static" as const:"explanation" as const}
}
// 相似问法只用来定位源码，不能凭分数命中 L1/L2。分数相同或缺少限定词时交回正常检索。
export function matchingNote(store:Store,p:Project,account:string,text:string,locate=false){
  if(!noteQuestion(text)||factIntent(text))return
  const book=factBook(store,p,account)
    const rows=book.entries().filter(e=>["static","derived"].includes(e.data.kind)&&["verified","derived"].includes(book.status(e,e.data.stamp)))
  const matches=rows.filter(e=>e.data.questions.includes(sha(normal(text)))||e.data.aliases.some(a=>normal(a)===normal(text)))
  if(matches.length===1)return matches[0]
  if(!locate||matches.length||factIntent(text,"baud:default"))return
  const terms=[...new Set(normal(text).match(/[a-zA-Z_]\w{1,}|[\u3400-\u9fff]{2,}/g)?.flatMap(s=>
    /^[a-z_]/i.test(s)?[s]:[...s.matchAll(/(?=([\u3400-\u9fff]{2}))/g)].map(m=>m[1]))
    .filter(t=>!/多少|什么|这个|项目|工程|是多|的值|请问|时间|一下|当前|默认|出厂/.test(t)))]
  const ranked=rows.map(e=>{
    const d=e.data,context=[d.key,...d.aliases].join(" ")
    return {e,n:qualifiers(context)===qualifiers(text)?terms.filter(s=>context.includes(s)).length:0}
  }).sort((a,b)=>b.n-a.n)
  if(ranked[0]?.n>=2&&ranked[0].n!==(ranked[1]?.n||0))return ranked[0].e
}

export function verifiedCache(store:Store,p:Project,account:string,preview:Preview,text:string,prior?:string){
  const typed=factIntent(text,prior)
  const all=typed?extractValues(preview):[]
  const selected=all.filter(row=>row.key===typed)
  const value=selected.length===1?selected[0]:undefined
  const saved=typed?undefined:matchingNote(store,p,account,text)
  if(!value&&!saved&&!noteQuestion(text))return
  const book=factBook(store,p,account)
  const question=sha(normal(text))
  const generation=book.generation()
  const proof=sha(JSON.stringify([preview.text,preview.revisions]))
  const key=value?.key||saved?.data.code||"ai:"+question
  const id=sha(key)
  const snapshot=book.entries()
  const revisions=new Map(snapshot.map(e=>[e.id,book.revision(e.id)]))
  let revision=book.revision(id)
  const current=()=>book.generation()===generation&&book.revision(id)===revision&&revision!=="disabled"
  const read=()=>book.entries().find(e=>e.id===id&&["verified","derived"].includes(book.status(e,preview.scopeFingerprint))&&
    sourceOK(e.data,preview)&&(value?e.data.proof===proof&&e.data.answer===value.answer:["static","derived"].includes(e.data.kind)&&
    (e.data.questions.includes(question)||e.data.aliases.some(a=>normal(a)===normal(text)))))
  function reply(d:Data):Reply{
    return {key:d.code,answer:d.answer,value:value?.value??d.value,detail:detail(d,preview)}
  }
  function remember(input:ReturnType<typeof specialize>|NonNullable<ReturnType<typeof inferred>>,primary:boolean){
    const hash=sha(input.code)
    const previous=snapshot.find(e=>e.id===hash)
    if(previous?.edited||previous?.data.kind==="static"&&input.kind==="explanation")return
    const old=previous?.data
    const same=old&&old.stamp===preview.scopeFingerprint&&old.value===input.value&&old.unit===input.unit&&
      old.kind===input.kind&&old.generation===generation
    const d:Data={...input,stamp:preview.scopeFingerprint,generation,revision:hash===id?revision:revisions.get(hash)||"",
      proof,target:p.active,time:new Date().toISOString(),
      questions:[...new Set([...(primary?[question]:[]),...(same?old.questions:[])])].slice(0,32),
      aliases:[...new Set([...input.aliases,...(same?old.aliases:[])])].slice(0,10)}
    if(!sourceOK(d,preview)||!book.save(d))return
    if(d.kind==="derived"){
      const currentSources=new Set(d.sources.map(s=>s.file+":"+s.line))
      for(const oldEntry of book.entries()){
        if(oldEntry.id===hash||oldEntry.edited||oldEntry.data.target!==d.target||oldEntry.data.value!==d.value||oldEntry.data.unit!==d.unit||
          !["explanation","derived"].includes(oldEntry.data.kind))continue
        const overlap=oldEntry.data.sources.filter(s=>currentSources.has(s.file+":"+s.line)).length
        if(overlap>=Math.min(2,d.sources.length))book.remove(oldEntry.id)
      }
    }
    return d
  }
  return {
    key,title:value?labels[key]:saved?.data.key||"项目事实",special:!!value,
    refresh(){
      book.refresh(id)
      revision=book.revision(id)
    },
    lookup(){
      if(!preview.cached||!current()||(!value&&!saved))return
      const entry=read()
      if(entry)return {hit:entry.data.questions.includes(question)?"answer" as const:"fact" as const,reply:reply(entry.data)}
    },
    confirm(answer:string,hit?:string,notes?:FactCandidate[]){
      if(!current())return
      if(hit){
        const entry=read()
        if(!entry||entry.data.answer!==answer)return
        if(hit!=="answer")book.save({...entry.data,questions:[question,...entry.data.questions].slice(0,32)})
        return reply(entry.data)
      }
      if(value){
        if(!supportsAnswer(value,answer))return
        const d=remember(specialize(value,preview),true)
        if(!d)return
        for(const v of all)if(v.key!==value.key)remember(specialize(v,preview),false)
        return value
      }
      if(!notes?.length)return
      const candidates=notes.map((n,i)=>inferred(n,preview,answer,i===0,text))
      const seen=new Set<string>()
      let result:Reply|undefined
      for(const [i,c] of candidates.entries()){
        if(!c||seen.has(c.code)||candidates.some(other=>other&&other.code===c.code&&other.value!==c.value))continue
        seen.add(c.code)
        const d=remember(c,i===0)
        if(!i&&(d?.kind==="static"||d?.kind==="derived"))result=reply(d)
      }
      return result
    }
  }
}

export function invalidateVerified(store:Store,p:Project){
  store.set(root(store,p)+"generation",randomUUID())
}

export function promoteDerivedNotes(store:Store,p:Project,account:string,preview:Preview){
  const book=factBook(store,p,account),generation=book.generation()
  let changed=0
  for(const entry of book.entries()){
    if(entry.edited||entry.data.kind!=="explanation")continue
    const candidate:FactCandidate={kind:"explanation",key:entry.data.key,value:entry.data.value,unit:entry.data.unit,
      answer:entry.data.answer,aliases:entry.data.aliases,sources:entry.data.sources.map(({file,line})=>({file,line}))}
    const derived=derivedValue(candidate,preview,entry.data.answer)
    if(!derived)continue
    const sources=derived.detail.split("\n").flatMap(line=>{
      const m=/^(.+?):(\d+) /.exec(line)
      return m&&preview.revisions[m[1]]?[{file:m[1],line:Number(m[2]),digest:preview.revisions[m[1]]}]:[]
    })
    const code="derived:"+derived.key,id=sha(code)
    const data:Data={...entry.data,key:entry.data.key,value:String(derived.value),unit:derived.unit,answer:derived.answer,
      sources,code,kind:"derived",stamp:preview.scopeFingerprint,generation,revision:book.revision(id),proof:sha(JSON.stringify([preview.text,preview.revisions]))}
    if(!book.save(data))continue
    if(id!==entry.id)book.remove(entry.id)
    changed++
  }
  return changed
}

