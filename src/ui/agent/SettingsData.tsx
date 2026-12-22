import {useEffect,useState} from "react"
import {invoke} from "../store"
import {setPersonal,usePersonal} from "./personal"
import type {Activity,Space} from "../../shared/settings"
import {cacheSummary} from "./taskInsights"

function dateKey(t:string,boundary:string){
 const d=new Date(t)
 if(!Number.isFinite(+d))return ""
 const [h,m]=boundary.split(":").map(Number)
 d.setMinutes(d.getMinutes()-60*h-m)
 return [d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-")
}
export function ActivityView({heat=false}:{heat?:boolean}){
 const [rows,load]=useState<Activity[]>()
 const [error,warn]=useState("")
 useEffect(()=>{invoke("agentActivity",{}).then(load,e=>warn(String(e)))},[])
 const [period,range]=useState(7),[day,select]=useState(""),[project,pick]=useState(""),[model,choose]=useState("")
 const boundary=usePersonal(s=>s.value.boundary)
 if(!rows)return <p role="status">{error||"正在读取本机记录…"}</p>
 const entries=rows.filter(x=>(!project||x.project===project)&&(!model||x.model===model))
 const days=Array.from({length:364},(_,i)=>{const d=new Date();d.setDate(d.getDate()-363+i);return dateKey(d.toISOString(),boundary)})
 const counts=new Map<string,number>()
 const dated=entries.filter(r=>!r.legacy).map(r=>{const key=dateKey(r.time,boundary);counts.set(key,(counts.get(key)||0)+1);return {...r,key}})
 const from=period===365?days[363].slice(0,4)+"-01-01":days[364-period]
 const list=dated.filter(r=>day?r.key===day:r.key>=from&&r.key<=days[363])
 const sum=(k:"calls"|"input"|"output")=>list.reduce((n,r)=>n+(r[k]||0),0)
 const legacy=entries.filter(x=>x.legacy)
 return <>
 <h2>{heat?"研发足迹":"本机用量"} <small>每天 {boundary} 划分工作日</small></h2>
 {heat&&<div className="gs-heat">{days.map(d=>{
   const n=counts.get(d)||0
   return <button type="button" key={d} title={d+" · "+n+" 条记录"} aria-label={d+" · "+n+" 条记录"} aria-pressed={d===day} onClick={()=>select(day===d?"":d)} style={{background:n?"color-mix(in srgb,var(--brand) "+Math.min(100,22+n*11)+"%,var(--paper))":"var(--line)"}}/>
 })}</div>}
 <div className="gs-filter">
 <select aria-label="统计时间" value={day?0:period} onChange={e=>{select("");range(+e.target.value)}}>
 {day&&<option value={0}>{day}</option>}{[1,7,30,365].map((n,i)=><option value={n} key={n}>{["今天","近 7 天","近 30 天","今年"][i]}</option>)}</select>
 <select aria-label="统计项目" value={project} onChange={e=>pick(e.target.value)}><option value="">全部项目</option>{[...new Set(rows.map(x=>x.project))].map(p=><option key={p}>{p}</option>)}</select>
 <select aria-label="统计模型" value={model} onChange={e=>choose(e.target.value)}><option value="">全部模型</option>{[...new Set(rows.map(x=>x.model).filter(Boolean))].map(m=><option key={m}>{m}</option>)}</select>
 </div>
 <div className="gs-counts">{Object.entries({"项目":new Set(list.filter(x=>x.project!=="全局").map(x=>x.project)).size,"任务":new Set(list.filter(r=>r.task&&(r.kind==="提问"||r.kind==="请求")).map(r=>r.task)).size,"编译":list.filter(x=>x.kind==="编译").length,"实物测试":list.filter(x=>x.kind==="实物测试").length,"请求":sum("calls"),Token:sum("input")+sum("output")}).map(([k,v])=><span key={k}><b>{v.toLocaleString()}</b>{k}</span>)}</div>
 {!heat&&<><p>实报输入 {sum("input")} · 输出 {sum("output")} · {cacheSummary(list)}。缺用量 {list.filter(r=>r.calls&&r.input==null).length} 次。</p>
 {["公司","个人","未知"].map(source=>{
 const req=list.filter(x=>x.source===source)
 if(!req.length)return null
 const costs=new Map<string,number>()
 for(const r of req)if(r.currency&&r.estimate!=null)costs.set(r.currency,(costs.get(r.currency)||0)+r.estimate)
 return <p key={source}>{source} · {req.length} 次 · 实付未知 · {Array.from(costs,([c,v])=>"估算 "+v.toFixed(6)+" "+c+" · ")}费用未知 {req.filter(x=>x.estimate==null).length} 次</p>})}
 <p>估算仅按请求时服务返回的固定单价计算，不抵扣余额。学习用量见后台学习。</p>
 {!!legacy.length&&<details><summary>旧版未分日汇总（不计入所选时段）</summary>{legacy.map((r,i)=><p key={i}>{r.project} · {r.calls} 次 · {(r.input||0)+(r.output||0)} Token</p>)}</details>}</>}
 {(!heat||day)&&<div className="gs-records">{!list.length&&<p>这个时段还没有本机记录。</p>}{list.map((r,i)=><div key={i}><time>{new Date(r.time).toLocaleString()}</time><b>{r.kind}</b><span>{r.project} · {r.title}{r.model&&" · "+r.model}</span></div>)}</div>}
 </>
}
const size=(n:number)=>n<1024?n+" B":n<1048576?(n/1024).toFixed(1)+" KiB":(n/1048576).toFixed(1)+" MiB"
export function Storage(){
 const [data,show]=useState<Space>(),[error,warn]=useState(""),[busy,setBusy]=useState(false),[preview,ask]=useState(false),[project,pick]=useState("")
 const days=usePersonal(s=>s.value.days)
 async function scan(ticket?:string){
   setBusy(true);warn("");ask(false)
   try{show(await invoke("agentSpace",ticket?{action:"clear",ticket}:{action:"preview",days,project}))}
   catch(e){warn(String(e));show(undefined)}finally{setBusy(false)}
 }
 useEffect(()=>{void scan()},[days,project])
 const list=(data?.rows||[]).filter(x=>!project||x.project===project)
 const total=list.reduce((n,r)=>n+r.size,0)
 const colors=["var(--go)","#75a4cb","#d8a65a","#9985b9","#68afa9","#b9867a"]
 const categories=Array.from(new Set(list.map(x=>x.kind)),(kind,i)=>({kind,bytes:list.filter(x=>x.kind===kind).reduce((n,x)=>n+x.size,0),color:colors[i%colors.length]}))
 const free=list.reduce((n,r)=>n+r.eligible,0)||0
 return <>
 <div className="ap-row"><div><b>保留可重建的代码索引</b><p>只清理已登记项目在 AmbAI 数据目录下的过期索引。关闭 IDE 后再清理。</p></div>
 <select disabled={busy} aria-label="保留期限" value={days} onChange={e=>setPersonal({days:+e.target.value})}>{[0,7,30,90,365].map(n=><option key={n} value={n}>{n?n+" 天":"不保留"}</option>)}</select></div>
 <div className="gs-filter"><select disabled={busy} aria-label="存储项目" value={project} onChange={e=>{pick(e.target.value);ask(false)}}><option value="">全部项目</option>{[...new Set(data?.rows.map(x=>x.project))].map(n=><option key={n}>{n}</option>)}</select>
 <button disabled={busy} onClick={()=>scan()}>重新统计</button>
 <button disabled={busy||!data} onClick={()=>ask(!preview)}>清理预览 · {project||"全部项目"} {size(free)}</button></div>

 {error&&<p role="alert">{error}</p>}
 {busy?<p>正在核对文件…</p>:data&&<>
 {preview&&<div className="gs-sample"><b>以下 {data.files.length} 个文件可重建，预计释放 {size(free)}</b>
 <div className="gs-records">{data.files.map(f=><p key={f.path}>{f.path}　{size(f.size)}</p>)}</div>
 <button disabled={!data.files.length} onClick={()=>{if(confirm("仅删除预览中的过期索引，继续吗？"))void scan(data.ticket)}}>确认清理</button> <button onClick={()=>ask(false)}>取消</button></div>}
 <h2>已统计 {size(total)}{data.skipped>0?" · "+data.skipped+" 项未能读取":""}</h2>
 <div className="gs-storage" aria-hidden="true">{categories.filter(c=>c.bytes).map(c=><span key={c.kind} style={{flex:c.bytes,background:c.color}} title={c.kind+" · "+size(c.bytes)}/>)}</div>
 {categories.map(c=><small className="gs-key" key={c.kind}><i style={{background:c.color}}/>{c.kind} {size(c.bytes)}</small>)}
 <p>按本机应用数据、当前内置运行环境和登记工程的 .ambai 统计。源码、资料、构建、凭据、会话、SVN、备份和安装包均不清理。</p>
 {list.sort((a,b)=>b.size-a.size).map(row=><div className="ap-row" key={row.path}><div><b>{row.project} · {row.kind}</b><p>{row.path}</p><progress value={row.size} max={total||1}/></div><span>{size(row.size)}{row.count>0&&<p>可清理 {size(row.eligible)}</p>}</span></div>)}</>}
 </>
}
