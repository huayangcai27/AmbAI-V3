import { ArtifactIndex } from "./ArtifactIndex"
import { ProjectDocs } from "./ProjectDocs"
import { useEffect, useRef, useState } from "react"
import type { Project, Target } from "../../shared/types"
import type { Finding, Role, StandardReport } from "../../shared/product"
import type { ProjectMetrics, TargetMetrics } from "../../shared/projectMetrics"
import { invoke, useIDE } from "../store"
import { Glyph } from "./ComposerIcon"
import { AskFinding } from "./AskFinding"
import "./project-overview.css"

type Props = {
  p: Project
  report: StandardReport
  open: (id: string) => void
}
type Row = { target: Target; role?: Role; version?: number; metric?: TargetMetrics }
const toolNames = { AC5: "Keil AC5", AC6: "Keil AC6", GCC: "GCC" }
const address = (n: number) => "0x" + n.toString(16).toUpperCase().padStart(8, "0")
const size = (n: number) => n < 1024 ? n + " B" : (n / 1024).toFixed(n % 1024 ? 2 : 0) + " KiB"
const when = (value: string) => new Date(value).toLocaleString("zh-CN")
const marks = {
  right: "M9 6L15 12L9 18",
  alert: "M10 4Q12 1 14 4L22 18Q23 21 20 21H4Q1 21 2 18Z M12 9V13 M12 17H12.1"
}
function Mark({ icon, n = 16 }: { icon: keyof typeof marks; n?: number }) {
  return <svg width={n} height={n} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={marks[icon]} /></svg>
}

function Firmware({row, multi, uncertain, show}:{row:Row; multi:boolean; uncertain:boolean; show:()=>void}) {
  const {target:t,role,version,metric}=row
  const label=role==="app"?"应用程序":role==="iap"?"引导程序":t.label
  const versionLabel=role!=="app"?null:version==null?"版本待核对":(version & 0x8000 ? "T" : "V") + (version & 0x7fff)
  return <button className="po-firmware-card" data-standard-role={role} data-overview-target={t.id}
    onClick={show} title={t.project} aria-haspopup="dialog">
    <span className="po-card-title">
      {role&&<b className="po-role">{role.toUpperCase()}</b>}
      <b>{label}</b>{versionLabel && <span>{versionLabel}</span>}
      <Mark icon="right"/>
    </span>
    {role&&multi&&<small>{t.label}</small>}
    <span className="po-pair">
      <span><small>起始地址</small><code>{t.flashOrigin==null?"未配置":address(t.flashOrigin)}</code></span>
      <span><small>分配空间</small>{t.flashLength && t.flashLength>0 ? size(t.flashLength) : "未配置"}
        {uncertain&&<span className="po-warn"> · 待核对</span>}
      </span>
    </span>
    {(metric?.notice || metric?.build?.passed===false || metric?.verification?.passed===false) &&
      <small className="po-warn">{[metric.build?.passed===false&&"构建未通过",metric.verification?.passed===false&&"回放未通过",metric.notice].filter(Boolean).join(" · ")}</small>}
  </button>
}

function FirmwareDetails({row}:{row:Row}) {
  const {target:t,metric}=row
  const build=metric?.build,replay=metric?.verification
  return <div className="po-facts">
    <b>{t.label} · {toolNames[t.backend]}</b>
    <p>{t.project}</p>
    <p>起始地址　{t.flashOrigin==null?"未配置":address(t.flashOrigin)}</p>
    <p>分配空间　{t.flashLength && t.flashLength>0 ? size(t.flashLength) : "未配置"}</p>
    {metric?.flashUsed!=null&&<p>镜像大小　{size(metric.flashUsed)}</p>}
    {build&&<p>最近构建　{build.passed?"通过":"未通过"} · {build.warnings} 警告 · {when(build.time)}</p>}
    {replay&&<p>{replay.replayScope || "软件回放"}　{replay.verdict ?? (replay.passed?"通过":"未通过")}
      {!!replay.total&&" · "+replay.passedCases+" / "+replay.total+" 项通过"} · {when(replay.time)}</p>}
    {metric?.notice&&<p className="po-warn">{metric.notice}</p>}
  </div>
}

type Segment = { label: string; bytes: number; tone: string; start?: number }
function Bar({ items, details }: { items: Segment[]; details?:boolean }) {
  const parts = items.filter(x => x.bytes > 0)
  return <>
    <div className="po-track" aria-hidden="true">{parts.map((x,i) =>
      <i key={i} className={x.tone} style={{flexGrow:x.bytes}} title={x.label + " · " + size(x.bytes)} />)}</div>
    <div className="po-legend">{items.map((x,i) =>
      <span key={i}><i className={x.tone} /><b>{x.label}</b>{size(x.bytes)}
        {details && x.start != null && <code>{address(x.start)} – {address(x.start + x.bytes - 1)}</code>}
      </span>)}</div>
  </>
}

function Flash({ rows, uncertain, details }: { rows: Row[]; uncertain:boolean; details:boolean }) {
  // 按配置地址排布。两段之间的空隙没有用途声明，不能视为可写空间。
  const parts: Segment[] = []
  let end: number | undefined
  const ordered = [...rows].sort((a,b) => (a.target.flashOrigin ?? 0) - (b.target.flashOrigin ?? 0))
  for (const { target: t, role } of ordered) {
    const start = t.flashOrigin, length = t.flashLength
    if (start == null || !length || length < 0) return <p className="po-note">目标分区信息不完整，暂不绘制 Flash 布局。</p>
    if (end != null) {
      if (start < end) return <p className="po-note">多个目标的配置范围重叠，请在工程配置中核对。</p>
      if (start > end) parts.push({label:"间隔",bytes:start-end,tone:"po-gap",start:end})
    }
    parts.push({label:role?.toUpperCase() || t.label, bytes:length, tone:role === "iap" ? "po-iap" : "po-app",start})
    end = start + length
  }
  return <div className="po-memory po-flash">
    <div className="po-between"><b>Flash{uncertain&&<small className="po-warn">配置待核对</small>}</b><small title="配置范围">{size(parts.reduce((n,x)=>n+x.bytes,0))}</small></div>
    <Bar items={parts} details={details}/>
  </div>
}

function Ram({ row, multi, loading }: { row: Row; multi: boolean; loading: boolean }) {
  const { ramUsed: used, ramCapacity: capacity } = row.metric || {}
  const title = multi || !row.role ? row.target.label : row.role.toUpperCase()
  const free = used != null && capacity != null ? capacity - used : undefined
  return <div className="po-memory">
    <div className="po-between"><b>{multi || !row.role ? title+" " : ""}RAM</b><small>{capacity ? size(capacity) : "容量待核对"}</small></div>
    {used != null && free != null && capacity && free >= 0 ?
      <Bar items={[
        { label: "已占用及预留", bytes: used, tone: free < capacity * 0.1 ? "po-tight" : "po-used" },
        { label: "剩余", bytes: free, tone: "po-free" }
      ]} /> :
      <p className="po-note">{loading ? "正在核对构建记录…" : free != null && free < 0 ?
        "占用量超出配置范围 " + size(-free) : used != null ?
          "已占用及预留 " + size(used) : row.metric?.notice || "编译后显示实际占用情况"}</p>}
  </div>
}

export function ProjectOverview({ p, report, open }: Props) {
  const [history, setHistory] = useState<{key: string; data?: ProjectMetrics; error?: string}>()
  const records=useIDE(s=>s.records)
  const key = p.token + "/" + report.checkedAt
  useEffect(() => {
    let live = true
    setHistory(undefined)
    invoke("projectMetrics", {}, p.token).then(data => {
      if (live) setHistory({key, data})
    }, e => {
      if (live) setHistory({key, error: e instanceof Error ? e.message : String(e)})
    })
    return () => { live = false }
  }, [key, p.token, records])
  const current = history?.key === key ? history : undefined
  const metrics = current?.data
  const pending = report.findings.filter(x => x.level !== "info")
  const chains = [...new Set(p.targets.map(t => t.backend))].sort()
  const [choice, choose] = useState<{token:string; backend:Target["backend"]}>()
  // 工具链切换仅限此处查看，不改变对话、IDE 或实际构建目标。
  const chain = choice?.token === p.token && chains.includes(choice.backend) ? choice.backend :
    p.targets.find(t=>t.id===p.active)?.backend || chains[0]
  const rows = p.targets.filter(t=>t.backend===chain).map(target => {
    const role = p.product?.bindings.find(b=>b.targetId===target.id)?.role
    return { target, role, version: report.firmware.find(f=>f.role===role)?.version, metric: metrics?.targets[target.id] }
  }).sort((a,b)=>(a.role || "z").localeCompare(b.role || "z"))
  const apps = rows.filter(r=>r.role==="app")
  const memory = apps.length ? apps : rows
  const [panel,setPanel]=useState<{type:"issues"|"memory"|"builds"}|{type:"firmware";id:string}>()
  const modal=useRef<HTMLDialogElement>(null)
  const selected=panel?.type==="firmware"?rows.find(r=>r.target.id===panel.id):undefined
  const partitions=pending.filter(f=>f.category==="partition")
  const isConflict=(f:Finding)=>f.category==="partition" && f.action.includes("Flash 声明不一致")
  // 编号和分区声明冲突需要确认。保留原检查级别，只有明确故障在概览突出为红色。
  const critical=pending.find(f=>f.level==="error" && !isConflict(f) && !(f.category==="version" && f.message.includes("编号") && f.message.includes("不一致")))
  const first=critical || pending.find(isConflict) || pending[0]
  const showMemory=()=>setPanel({type:"memory"})
  useEffect(()=>{
    if(panel && !modal.current?.open)modal.current?.showModal()
  },[panel])
  const title=panel?.type==="builds"?"构建产物":panel?.type==="memory"?"存储空间":
    panel?.type==="issues"?"项目检查":selected?.role==="iap"?"IAP 引导程序":selected?.role==="app"?"APP 应用程序":"固件信息"
  const storage=(details:boolean)=><div className="po-storage">
    {rows.length ? <Flash rows={rows} uncertain={!!partitions.length} details={details}/> : <p className="po-note">尚未取得存储配置。</p>}
    {!!memory.length&&<div className="po-ram">{memory.map(row=><Ram key={row.target.id} row={row}
      multi={memory.length>1} loading={!current}/>)}</div>}
  </div>
  const hasBuild=rows.some(r=>r.metric?.build || r.metric?.notice)
  return <div className="po-overview" data-standard-ready="true">
    {first ? <button className="po-attention" data-conflict={!!critical} onClick={()=>setPanel({type:"issues"})} aria-haspopup="dialog">
      <Mark icon="alert" n={18}/><span>有 {pending.length} 项需要你确认</span>
      <span>查看详情 <Mark icon="right" n={15}/></span>
    </button> : !!report.findings.length&&<button className="po-link" onClick={()=>open("checks")}>查看 {report.findings.length} 条提示 <Mark icon="right"/></button>}
    <section className="po-firmware">
      <div className="po-heading">
        <h2>固件信息</h2>
        {chains.length>1 && <div className="po-chains" role="group" aria-label="查看工具链">
          {chains.map(backend=>
            <button key={backend} aria-pressed={chain===backend} onClick={()=>choose({token:p.token,backend})}>
              {toolNames[backend]}
            </button>)}
        </div>}
        <button className="po-link po-builds" aria-label="构建产物" onClick={()=>setPanel({type:"builds"})} aria-haspopup="dialog">
          {current?.data&&!hasBuild?"暂无构建记录":"构建产物"} <Mark icon="right" n={15}/>
        </button>
      </div>
      {current?.error && <p role="alert" className="po-note">无法读取构建与验证记录。{current.error}</p>}
      {rows.length ? <div className="po-firmware-grid">
        {rows.map(row=><Firmware key={row.target.id} row={row} multi={rows.filter(r=>r.role===row.role).length>1}
          uncertain={partitions.some(f=>!f.role || f.role===row.role)} show={()=>setPanel({type:"firmware",id:row.target.id})}/>)}
      </div> : <p className="po-note">暂无构建目标，请在工程配置中检查入口和角色。</p>}
    </section>
    <section>
      <div className="po-heading"><h2>存储空间</h2>
        <button className="po-link" onClick={showMemory} aria-haspopup="dialog">查看详情 <Mark icon="right" n={15}/></button>
      </div>
      {storage(false)}
    </section>
    <ProjectDocs key={key} token={p.token} pages={report.drawings.length} problem={report.drawingError} open={open}/>
    <dialog ref={modal} className="doc-view po-details" aria-label={title} onClose={()=>setPanel(undefined)}>
      {panel&&<>
        <header><h2>{title}</h2><button onClick={()=>modal.current?.close()} aria-label="关闭详情"><Glyph icon="close"/></button></header>
        {panel.type==="builds"&&<ArtifactIndex key={p.active} project={p}/>}
        {panel.type==="firmware"&&<>
          {selected ? <FirmwareDetails row={selected}/> : <p>目标已变更，请重新选择。</p>}
          <button onClick={showMemory}>查看分区详情</button>
        </>}
        {panel.type==="memory"&&<>
          {storage(true)}
          {!!partitions.length&&<p className="po-warn">图中展示的是工程配置，实际分区需要结合链接设置和 MAP 文件核对。</p>}
          {partitions.map((f,i)=><div key={i} className="po-facts"><b>{f.message}</b><p>{f.action}</p></div>)}
          <button onClick={()=>open("config")}>工程配置</button>
        </>}
        {panel.type==="issues"&&first&&<>
          <p>需确认 {pending.length} 项{report.findings.length>pending.length&&" · 另有 "+(report.findings.length-pending.length)+" 条提示"}</p>
          <div className="po-facts">
            <b>{first.role&&first.role.toUpperCase()+" · "}{isConflict(first)?"存储空间配置不一致":first.message}</b>
            <p>{first.action}</p>
            <details><summary>查看依据</summary>{isConflict(first)&&<p>{first.message}</p>}<p>{first.path}</p></details>
          </div>
          <div className="doc-line"><AskFinding item={first} overview/>
            <button onClick={()=>open("checks")}>查看全部 <Mark icon="right" n={15}/></button></div>
        </>}
      </>}
    </dialog>
  </div>
}
