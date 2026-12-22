import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react"
import { faults, type Bench, type Project } from "../../shared/types"
import type { Point, ProtocolCatalog, ProtocolChoice, ToolPage, ToolProject, ToolRecord, ToolResult } from "../../shared/publicTools"
import { invoke } from "../store"
import { Glyph } from "./ComposerIcon"
import { openTool } from "./session"
import "./public-tools.css"

const Plot = lazy(() => import("../TracePlot"))
const tabs = { trace: "报文分析", simulation: "模拟串口", history: "工具历史" }
const errorText = (error: unknown) => String(error).replace(/^Error: (?:Error invoking remote method '[^']+': Error: )?/, "")
const hex = (n: number) => "0x" + n.toString(16).toUpperCase().padStart(4, "0")
const plan = (): Bench => ({
  unit: 1, baud: 9600, port: "SIM-RTU", device: "内存从站", firmware: "", procedure: "公共模拟",
  address: 0x501b, expected: 1234, times: 1, timeout: 500, injection: { fault: "normal", at: 1, delayMs: 30 }
})
const pointFor = (record: ToolRecord, address = record.address) => record.points.find(p => p.address === address)
function displayValue(value: number, point?: Point) {
  if (point?.scale == null) return "原始值 " + value
  return Number((value * point.scale).toPrecision(12)) + " " + point.unit
}
const describe = (point: Point) => point.name + (point.scale == null ? " · 未提供倍率，保留原始值" : " · 原始值 × " + point.scale + " " + point.unit)
function summary(r: ToolRecord) {
  const t = r.trace
  if (t) return "报文分析　" + t.valid + " / " + t.total + " 帧有效"
  const s = r.simulation!
  return "模拟串口　" + (s.observed ? "已观察" : s.passed ? "模拟通过" : "模拟未通过") + " · " + s.cases.length + " 次收发"
}

function Details({ r }: { r: ToolRecord }) {
  const t = r.trace, s = r.simulation, point = pointFor(r)
  return <div className="pt-details">
    <p>{new Date(r.time).toLocaleString("zh-CN")}　站号 {r.unit}　{r.address != null ? "起始地址 " + hex(r.address) : "未指定寄存器"}</p>
    {r.source && <p>协议来源　{[r.source.title,r.source.target,r.source.plan,r.source.table].filter(Boolean).join(" / ")}</p>}
    {r.warnings.map(w => <p key={w} className="pt-warn">{w}</p>)}
    {t && <>
      <p>{t.file}　CRC 错误 {t.badCrc}　异常响应 {t.exception}　格式错误 {t.invalid}　其他 {t.other}</p>
      {point && <p>{describe(point)}　{point.location}</p>}
      {t.valid > 0 && <>
        <p>原始范围 {t.min} – {t.max}　均值 {Number((t.sum/t.valid).toFixed(4))}</p>
        {point?.scale != null && <b>{point.name}　{displayValue(point.scale < 0 ? t.max! : t.min!,point)} – {displayValue(point.scale < 0 ? t.min! : t.max!,point)}</b>}
        <p>原始值趋势　{t.points.length} 个点</p>
        <Suspense fallback={<p>载入趋势图…</p>}><Plot input={t}/></Suspense>
      </>}
    </>}
    {s && <>
      <p>内存模拟　{s.parameters.baud} 8N1　{faults[s.parameters.injection!.fault]}　未执行 {s.notRun} 次</p>
      <div className="pt-rows">{s.cases.map((row,i) => {
        const step = [s.parameters,...(s.parameters.additional || [])][(row.step || 1)-1]
        const pt = pointFor(r,step.address)
        return <div key={i}><strong>{row.name}　{hex(step.address)}　{pt && describe(pt)}</strong>
          <p>预期　{row.expected}　超时 {step.timeout} ms</p>
          <p className={row.ok?"":"pt-warn"}>{row.value != null && <>原始值 {row.value}　{pt?.scale!=null && displayValue(row.value,pt)}　</>}
            {row.issue || (row.observed?"仅观察":row.ok?"符合预期":"未通过")}</p>
          <code>发　{row.tx || "未发送"}<br/>收　{row.rx || "未收到响应"}</code>
        </div>
      })}</div>
    </>}
  </div>
}

function RecordDetails({r}:{r:ToolRecord}) {
  const [expanded,expand] = useState(false)
  return <details onToggle={e=>expand(e.currentTarget.open)}>
    <summary><span><b>{summary(r)}</b><small>{new Date(r.time).toLocaleString("zh-CN")}　{r.source?.title || "独立运行"}</small></span></summary>
    {expanded && <Details r={r}/>}
  </details>
}

function Records({ records, archive }: { records: ToolRecord[]; archive?: (r: ToolRecord) => void }) {
  return <>{records.map(r => <div className="pt-item" key={r.id}>
    <RecordDetails r={r}/>
    {archive && <button onClick={()=>archive(r)}><Glyph icon="folder"/>归入项目</button>}
  </div>)}</>
}

export function ProjectToolRecords({p}: {p: Project}) {
  const [items,show] = useState<ToolRecord[]>()
  const [error,fail] = useState("")
  useEffect(()=>{
    let active=true
    show(undefined)
    fail("")
    invoke("publicTools",{action:"records"},p.token).then(r=>{if(active)show(r.records)}).catch(e=>{if(active)fail(errorText(e))})
    return ()=>{active=false}
  },[p.token])
  return <section className="pt pt-project">
    <div className="pt-head"><h2>公共工具结果</h2><button onClick={()=>openTool("utilities")}>打开通用工具</button></div>
    <p>仅列出手动归入本项目的记录，不计入正式软件回归。</p>
    {error?<p role="alert">{error}</p>:!items?<p>正在读取…</p>:items.length?<Records records={items}/>:<p className="pt-empty">尚未归入记录</p>}
  </section>
}

function Popup({title,children,close}:{title:string; children:ReactNode; close:()=>void}) {
  const root=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const d=root.current!
    d.showModal()
    return ()=>d.close()
  },[])
  return <dialog ref={root} aria-label={title} className="pt-popup" onCancel={close}>
    <div className="pt-head"><h2>{title}</h2><button aria-label="关闭" onClick={close}><Glyph icon="close"/></button></div>
    {children}
  </dialog>
}
type Profile = {source:ToolProject; selected:ProtocolChoice; points:Point[]; label:string; warnings:string[]}
function Picker({projects,apply,close}:{
  projects:ToolProject[];apply:(profile:Profile,params?:Bench)=>void;close:()=>void
}) {
  const [key,pick]=useState("")
  const [catalog,list]=useState<ProtocolCatalog>()
  const [target,setTarget]=useState(""),[hash,setHash]=useState(""),[table,setTable]=useState("")
  const [busy,wait]=useState(false),[error,fail]=useState("")
  const plans=catalog?.targets.find(t=>t.id===target)?.plans || []
  async function load(id:string){
    pick(id);list(undefined);setHash("");setTable("");fail("")
    if (!id) return
    wait(true)
    try{
      const {catalog}=await invoke("publicTools",{action:"catalog",key:id})
      list(catalog)
      setTarget(catalog?.active || catalog?.targets[0]?.id || "")
    }catch(e){fail(errorText(e))}finally{wait(false)}
  }
  async function confirm(){
    wait(true);fail("")
    try{
      const result=table?(await invoke("publicTools",{action:"table",key,table})).table:undefined
      const parameters=plans.find(v=>v.hash===hash)?.parameters
      const source=projects.find(p=>p.key===key)!
      apply({source,selected:{key,target,plan:hash||undefined,table:table||undefined,digest:result?.digest},
        points:result?.points||[],warnings:result?.warnings||[],label:[source.title,parameters?.procedure,table].filter(Boolean).join(" / ")},parameters)
    }catch(e){fail(errorText(e))}finally{wait(false)}
  }
  return <Popup title="加载项目协议" close={close}>
    <p>仅读取所选项目的参数，不切换对话，也不会打开真实串口。</p>
    <fieldset disabled={busy}>
      <label>项目<select value={key} onChange={e=>load(e.target.value)}><option value="">选择项目</option>
        {projects.map(p=><option key={p.key} value={p.key}>{p.title}　{p.root}</option>)}</select></label>
      {!projects.length&&<p>暂无项目可选。先打开一次项目，或直接独立运行。</p>}
      {catalog&&<>
        {!!catalog.targets.length&&<label>目标<select value={target} onChange={e=>{setTarget(e.target.value);setHash("")}}>
          {catalog.targets.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}</select></label>}
        <label>测试方案<select value={hash} onChange={e=>setHash(e.target.value)}>
          <option value="">{plans.length?"不加载方案":"此目标没有已保存的方案"}</option>
          {plans.map(v=><option key={v.hash} value={v.hash}>{v.source==="bench"?"实物方案转模拟":"模拟方案"}　{v.parameters.procedure}　站号 {v.parameters.unit}　{new Date(v.saved).toLocaleString("zh-CN")}</option>)}
        </select></label>
        <label>协议点表<select value={table} onChange={e=>setTable(e.target.value)}>
          <option value="">{catalog.tables.length?"不加载点表":"未找到 CSV 或 XLSX"}</option>
          {catalog.tables.map(name=><option key={name} value={name}>{name}</option>)}
        </select></label>
        {catalog.truncated&&<p className="pt-warn">项目资料较多，仅列出扫描到的表格。</p>}
        <p>点表以「寄存器地址」「名称」为表头，可附「倍率」「单位」。支持十进制地址和 0x 前缀十六进制地址。仅换算单个无符号 16 位寄存器，不识别公式。</p>
      </>}
      <div className="pt-actions"><button disabled={!catalog||(!hash&&!table)} className="pt-main" onClick={confirm}>加载</button></div>
    </fieldset>
    {busy&&<p role="status">正在读取项目资料…</p>}{error&&<p role="alert">{error}</p>}
  </Popup>
}

export function PublicTools({initial="trace"}:{initial?:ToolPage}){
  const [tab,select]=useState(initial),[busy,wait]=useState(false)
  const [error,fail]=useState(""),[message,tell]=useState("")
  const [projects,setProjects]=useState<ToolProject[]>([]),[records,show]=useState<ToolRecord[]>([])
  const [profile,change]=useState<Profile>(),[modal,popup]=useState<"pick"|"archive"|"clear">()
  const [latest,update]=useState<ToolRecord>(),[record,choose]=useState<ToolRecord>()
  const [destination,dest]=useState("")
  const [params,configure]=useState(plan),[input,address]=useState(""),[unit,station]=useState("1")
  const [simAddr,register]=useState(String(plan().address))
  const [stepIndex,chooseStep]=useState(0)
  const [running,start]=useState(false)
  const sim=tab==="simulation",text=sim?simAddr:input
  const validAddress=/^(0x[0-9a-f]{1,4}|[0-9]{1,5})$/i.test(text.trim())&&Number(text)<=65535
  const validUnit=/^\d{1,3}$/.test(unit)&&Number(unit)>0&&Number(unit)<=247
  const ready=validUnit&&(validAddress||(!sim&&!input.trim()))
  const matched=validAddress?profile?.points.find(p=>p.address===Number(text)):undefined
  const close=()=>popup(undefined)
  const reset=()=>{update(undefined);fail("");tell("")}
  const go=(page:ToolPage)=>{reset();select(page)}
  useEffect(()=>{select(initial);update(undefined)},[initial])
  useEffect(()=>{
    let current=true
    invoke("publicTools",{action:"home"}).then(r=>{
      if(current){setProjects(r.projects||[]);show(r.records||[])}
    }).catch(e=>{if(current)fail(errorText(e))})
    return ()=>{current=false}
  },[])
  function apply(next?:Profile,parameters?:Bench){
    const picked=parameters||plan()
    reset();change(next);configure(picked);close()
    station(String(picked.unit));address(parameters?String(picked.address):"");register(String(picked.address));chooseStep(0)
  }
  function archive(r:ToolRecord){
    fail("");tell("");choose(r)
    dest(projects.find(p=>r.source?.key===p.key)?.key||"")
    popup("archive")
  }
  async function commit(){
    fail("");wait(true)
    try{
      if(modal==="clear"){
        await invoke("publicTools",{action:"clear"})
        reset();show([]);tell("本机工具历史已清空，项目记录已保留。")
      }else if(record&&destination){
        const r=await invoke("publicTools",{action:"archive",id:record.id,key:destination})
        tell(r.saved?"已归入 "+projects.find(p=>p.key===destination)?.title+" 的测试验证。":"该项目已有这条记录。")
      }
      close()
    }catch(e){fail(errorText(e))}
    finally{wait(false)}
  }
  async function run(){
    if(!ready||busy)return
    reset();wait(true);start(true)
    try{
      const protocol=profile?.selected
      const result:ToolResult=sim?
        await invoke("publicTools",{action:"simulation",protocol,parameters:{...params,unit:Number(unit),address:Number(simAddr)}}):
        await invoke("publicTools",{action:"trace",protocol,unit:Number(unit),address:input.trim()?Number(input):undefined})
      if(result.records){show(result.records);update(result.records[0])}
    }catch(e){fail(errorText(e))}
    finally{wait(false);start(false)}
  }
  return <div className="pt pt-page" data-public-tools={tab}>
    <div className="pt-heading">
      <span className="pt-symbol"><svg width="31" height="31" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round"><path d="M3 7H21V20H3Z M8 7V4H16V7M3 12H21 M10 12V14H14V12"/></svg></span>
      <div><h1>通用工具</h1><p>可独立运行，也可加载项目协议。结果先保存在本机。</p></div>
    </div>
    <nav aria-label="通用工具">
      {(Object.keys(tabs) as ToolPage[]).map(t=><button key={t} disabled={busy} onClick={()=>go(t)} aria-current={t===tab}>{tabs[t]}</button>)}
    </nav>
    {error&&<p role="alert">{error}</p>}
    {message&&<p role="status">{message}</p>}
    {running&&<div className="pt-head"><p role="status">{sim?"正在运行内存模拟…":"正在本机分析…"}</p>
      <button onClick={()=>invoke("cancel",{}).catch(e=>fail(errorText(e)))}>停止</button></div>}
    <fieldset disabled={busy}>
      {tab==="history"?<>
        <div className="pt-head"><h2>本机记录</h2><button disabled={!records.length} onClick={()=>popup("clear")}>清空历史</button></div>
        <Records records={records} archive={archive}/>
        {!records.length&&<p className="pt-empty">暂无本机记录</p>}
      </>:<div className="pt-panes">
        <section>
          <div className="pt-head"><h2>{tabs[tab]}</h2><button onClick={()=>popup("pick")}><Glyph icon="folder"/>{profile?"更换项目协议":"加载项目协议"}</button></div>
          <div className="pt-head"><p>{profile?.label||"未加载项目协议"}</p>{profile&&<button className="pt-link" onClick={()=>apply()}>解除加载</button>}</div>
          {profile?.warnings.map(w=><p key={w} className="pt-warn">{w}</p>)}
          <div className="pt-form" onChange={reset}>
            <label>站号<input value={unit} inputMode="numeric" onChange={e=>station(e.target.value)} aria-invalid={!validUnit}/></label>
            <label>寄存器地址<input placeholder={sim?"十进制或 0x 前缀":"可留空，十进制或 0x 前缀"} aria-label="寄存器地址" value={text}
              aria-invalid={!validAddress&&(sim||!!input.trim())} onChange={e=>{(sim?register:address)(e.target.value);chooseStep(-1)}}/></label>
            {sim&&<label>波特率<select value={params.baud} onChange={e=>configure({...params,baud:Number(e.target.value)})}>
              {[1200,2400,4800,9600,19200,38400,57600,115200].map(n=><option key={n}>{n}</option>)}
            </select></label>}
          </div>
          {profile&&!!profile.points.length&&<label>点表定位 · {profile.points.length} 个寄存器
            <select value={matched?.address??""} onChange={e=>{(sim?register:address)(e.target.value);reset();chooseStep(-1)}}>
              <option value="">手动输入地址，仅对匹配项换算</option>
              {profile.points.map(pt=><option key={pt.address} value={pt.address}>{hex(pt.address)}　{describe(pt)}</option>)}
            </select></label>}
          {!ready&&<p className="pt-warn">站号范围 1–247，地址范围 0–65535。</p>}
          {sim?<div onChange={reset}>
            <p>使用内存从站 1，仅支持 03 读取 0x501A–0x501D。其他站号会超时，越界地址返回异常。不会连接实物。</p>
            {params.additional?.length?<details className="pt-settings">
              <summary>已加载 {params.additional.length+1} 步测试，以下参数只调整首步</summary>
              {params.additional.map((s,i)=><p key={i}>第 {i+2} 步　{hex(s.address)}　{s.observe?"仅观察":"预期 "+s.expected}　{s.times} 次</p>)}
            </details>:null}
            <div className="pt-form">
              <label>预期原始值<input type="number" min="0" max="65535" disabled={!!params.observe} value={params.expected} onChange={e=>configure({...params,expected:Number(e.target.value)})}/></label>
              <label>请求次数<input type="number" min="1" max="100" value={params.times} onChange={e=>configure({...params,times:Number(e.target.value)})}/></label>
              <label>超时（ms）<input type="number" min="50" max="5000" value={params.timeout} onChange={e=>configure({...params,timeout:Number(e.target.value)})}/></label>
            </div>
            <label className="pt-observe"><input type="checkbox" checked={!!params.observe} onChange={e=>configure({...params,observe:e.target.checked})}/>仅观察响应，不判定通过</label>
            <div className="pt-form">
              <label>模拟条件<select value={params.injection!.fault} onChange={e=>configure({...params,injection:{...params.injection!,fault:e.target.value as keyof typeof faults}})}>
                {Object.entries(faults).map(([key,label])=><option key={key} value={key}>{label}</option>)}
              </select></label>
              <label>注入序号<input type="number" min="1" max="100" value={params.injection!.at} onChange={e=>configure({...params,injection:{...params.injection!,at:Number(e.target.value)}})}/></label>
              <label>延时（ms）<input type="number" min="0" max="5000" value={params.injection!.delayMs} onChange={e=>configure({...params,injection:{...params.injection!,delayMs:Number(e.target.value)}})}/></label>
            </div>
          </div>:<>
            {!!params.additional?.length&&<label>按测试步骤填写接收帧地址<select value={stepIndex} onChange={e=>{
              chooseStep(Number(e.target.value));address(String([params,...(params.additional||[])][Number(e.target.value)].address));reset()
            }}><option value="-1" disabled>手动输入</option>{[params,...params.additional].map((s,i)=><option key={i} value={i}>第 {i+1} 步　{hex(s.address)}</option>)}</select></label>}
            <p>每行一条接收帧。只统计指定站号的 03 单寄存器应答。应答不含地址，仅当所有记录对应同一地址时才填写地址进行换算。</p>
            <pre>time_us,frame{"\n"}20000,01 03 02 00 FA 38 07</pre>
          </>}
          <button className="pt-main" onClick={run} disabled={!ready}><Glyph icon={sim?"trace":"folder"}/>{sim?"运行模拟":"打开报文 CSV…"}</button>
          {latest&&<section className="pt-latest">
            <div className="pt-head"><h2>{summary(latest)}</h2><button onClick={()=>archive(latest)}><Glyph icon="folder"/>归入项目</button></div>
            <p>已保存至本机工具历史</p><Details r={latest}/>
          </section>}
        </section>
        <section>
          <div className="pt-head"><h2>本机工具历史</h2><button className="pt-link" onClick={()=>go("history")}>查看全部</button></div>
          {records.length?<Records records={records.slice(0,4)}/>:<p className="pt-empty">暂无本机记录</p>}
          <p>展开记录查看详情。在工具历史中选择「归入项目」后，才会出现在该项目的「测试验证」中。工具记录不计入正式回归。</p>
        </section>
      </div>}
    </fieldset>
    {modal==="pick"&&<Picker projects={projects} close={close} apply={apply}/>}
    {modal==="clear"&&<Popup title="清空本机工具历史" close={close}>
      {error&&<p role="alert">{error}</p>}
      <p>将移除全部 {records.length} 条本机工具记录，已归入项目的副本保留。</p>
      <div className="pt-actions"><button onClick={close}>取消</button><button className="pt-main" disabled={busy} onClick={commit}>确认清空</button></div>
    </Popup>}
    {modal==="archive"&&record&&<Popup title="归入项目" close={close}>
      <p>{summary(record)}　{record.source?.title||"独立运行"}</p>
      {error&&<p role="alert">{error}</p>}
      <label>目标项目<select value={destination} onChange={e=>dest(e.target.value)}>
        <option value="">选择项目</option>{projects.map(p=><option key={p.key} value={p.key}>{p.title}　{p.root}</option>)}
      </select></label>
      {!projects.length?<p>暂无可选项目，打开项目后可在工具历史中归入。</p>:
        <p>{destination&&record.source&&record.source.key!==destination?"目标项目与协议来源不同，将保留原协议来源。":"仅复制这条结果，不改变项目配置。"}</p>}
      <div className="pt-actions"><button onClick={close}>取消</button><button className="pt-main" disabled={busy||!destination} onClick={commit}>确认归入</button></div>
    </Popup>}
  </div>
}
