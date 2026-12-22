import { useEffect, useState } from "react"
import type { Project } from "../../shared/types"
import type { Category, Finding, Firmware, StandardReport } from "../../shared/product"
import { invoke } from "../store"
import { AskFinding } from "./AskFinding"
import { Glyph } from "./ComposerIcon"
import { submitFinding, useAgent } from "./session"
import { standardScan } from "./standardScan"
import "./check-advice.css"

const labels: Record<Category,string> = {
  entry:"工程入口", structure:"目录与引用", version:"软件编号与版本",
  partition:"Flash 分区", compiler:"编译器", handoff:"工程交接", delivery:"正式交付"
}
const levels = {error:"冲突",warning:"待核对",info:"提示"}
const base = (path:string)=>path.split(/[\\/]/).pop() || path
const hex = (n:number)=>"0x"+n.toString(16).toUpperCase().padStart(4,"0")
const version = (n:number)=>(n & 32768 ? "T":"V")+(n & 32767)

function LegacyCode({row}:{row:Firmware}){
  const [status,set]=useState("")
  if(row.code==null || row.version==null || !row.source?.toLowerCase().endsWith(".c")) return null
  const lines=[["SoftData.Softversion",hex(row.version)],["SoftData.Softcode",String(row.code)]]
  async function copy(){
    try {
      await navigator.clipboard.writeText(lines.map(([k,v])=>k+" = "+v+";").join("\n"))
      set("已复制")
    } catch {set("请手动复制")}
  }
  return <div className="ca-code">
    <div><Glyph icon="changes"/> C <span>按识别值整理</span>
      <button type="button" aria-label="复制代码" onClick={copy}><Glyph icon={status==="已复制"?"check":"copy"}/>{status}</button>
    </div>
    <pre>{lines.map(([k,v])=><code key={k}><span>{k}</span> = <em>{v}</em>;</code>)}</pre>
  </div>
}

function advice(p:Project,r:StandardReport,f:Finding){
  const {message,path,missingInclude,unlisted,modbusFiles}=f
  const row=r.firmware.find(x=>x.role===f.role && x.source===path)
  const move=r.proposals.find(x=>x.file===path && x.kind==="move")?.destination
  if(missingInclude){
    const target=p.targets.find(t=>t.project===path)
    const role=p.product?.bindings.find(b=>b.targetId===target?.id)?.role
    return {body:<>
      <p>{role?.toUpperCase() || "当前固件"} 的 Keil 工程配置里，要求编译器去这个文件夹找头文件，但在当前工程里找不到它。</p>
      <p>可能是以前移动了驱动文件，旧路径还留在配置里，也可能是工程少拷了一个目录。</p>
    </>, tip:"先检查还有哪些文件用到这个目录。确认不再使用后，移除这条搜索路径并重新编译。"}
  }
  if(unlisted?.length){
    const tools=[...new Set(p.targets.filter(t=>p.product?.bindings.some(b=>b.targetId===t.id))
      .map(t=>t.backend==="GCC"?"GCC":"Keil"))]
    return {body:<>
      <p>工程文件夹里有以下文件，但{tools.join(" 和 ") || "当前工程"} 的启用目标都没有把它们单独列入编译。</p>
      <ul>{unlisted.map(file=><li key={file}><code title={file}>{base(file)}</code></li>)}</ul>
      {modbusFiles?.length ? <p>已参与编译的 {modbusFiles.map(file=><code key={file} title={file}>{base(file)}</code>)} 中有 Modbus 处理函数。这些文件可能是另一套实现，还需要核对实际用途。</p> :
        <p>文件可能通过其他源码或脚本参与构建，也可能是停用或备用的实现。</p>}
    </>,tip:"先核对用途和间接引用，暂时不要删除，也不要直接加入编译。"}
  }
  if(message==="沿用旧版固件字段" && row){
    return {body:<>
      <p>当前 APP 在 <code>{base(path)}</code> 中使用旧写法记录软件编号和版本。</p>
      <LegacyCode row={row}/>
      <p>按新标准，编号和版本集中放在 <code>App/user/Version.h</code> 中。</p>
    </>,tip:(row.version==null?"请先确认当前版本。":"已识别 APP 版本 "+version(row.version)+"。")+"等整理工程时再迁移，保持通信和升级时读取的值不变。"}
  }
  if(message==="未找到唯一的产品清单") return {body:<>
    <p>AmbAI 没找到能唯一确定这个产品的 <code>.ambaiproj</code> 文件。</p>
    <p>它相当于工程的说明书，告诉 AmbAI 哪个是 APP、哪个是 IAP，以及使用什么芯片和工具链。现在仍可按原有工程打开。</p>
  </>,tip:"先确认各个目标对应的固件、芯片和工具链，再补齐产品清单。"}
  if(message==="固件目录或文件命名与标准不同") return {body:<>
    <p>当前路径为 <code>{path}</code></p>
    {move ? <p>按新标准可整理为 <code>{move}</code></p> : <p>这处名称和约定不同，迁移预览里还需要核对配套文件。</p>}
    <p>命名不同本身不会导致编译失败。只改文件名，可能让工程找不到原来的文件。</p>
  </>,tip:"等整理工程时统一改名，同步更新工程配置、头文件引用和构建脚本。"}
  if(f.category==="partition" && / 为 0x/.test(message)){
    const sizes=Array.from(message.matchAll(/\+\s*0x([\da-f]+)/ig),m=>parseInt(m[1],16))
    const diff=sizes.length===2 ? Math.abs(sizes[0]-sizes[1]):0
    return {body:<p>两处配置对程序可以用哪一段 Flash 的说法不一致。{diff>0 && "允许使用的容量相差 "+diff/1024+" KiB。"}单看这两个值，还不能说程序已经写出了范围。</p>,
      tip:"先核对芯片容量、链接脚本和 MAP，再看 HEX 的最后一个地址。确认可用范围后统一配置。"}
  }
  if(message.startsWith("源码编号 ")) return {body:<p>程序里写的软件编号和输出文件名开头的数字不同。直接改编号可能影响设备识别和升级。</p>,tip:"先核对通信协议和历史发布记录，确认哪个编号应该保留。"}
  if(message.startsWith("旧研发版本值")) return {body:<p>旧工程还保留研发版本字段。新标准只使用 APP 的常规或特殊版本。</p>,tip:"核对原有寄存器。若已存在，保留地址并固定返回 0。"}
  if(message.startsWith("构建目录仍有")) return {body:<p>这里除了编译产物，还放着脚本。清空目录时可能把构建需要的文件一起删掉。</p>,tip:"先确认脚本由谁调用，保留仍在使用的文件。"}
  if(message==="沿用旧版产品清单") return {body:<p>工程有产品清单，但格式较早。可以继续使用，部分产品信息还需要人工核实。</p>,tip:"保留原来的项目身份，补齐产品和目标信息后再迁移。"}
  const explain:Record<Category,string>={
    entry:"工程入口决定打开哪些项目和目标。需要核对选择的目标是否对应当前产品。",
    structure:"这项检查涉及文件位置和编译时的引用关系。先核实实际使用路径，避免遗漏依赖。",
    version:"这里记录的软件编号或版本会影响产品识别，需要与工程配置及实际使用的值核对。",
    partition:"分区规定固件可以使用哪些存储地址。实际占用还要看链接结果和生成的镜像。",
    compiler:"编译器和工程设置会影响生成的固件。请核对实际使用的工具链和构建日志。",
    handoff:"这会影响复制或交接工程时应该带走哪些文件。",
    delivery:"这里检查的是交付文件的名称和组成，实际内容还需要单独验证。"
  }
  return {body:<p>{explain[f.category]}</p>,tip:f.action}
}

// 只携带本条诊断，不拼入源码、其他检查项或其他对话草稿。
function instruction(p:Project,r:StandardReport,f:Finding,note:string){
  const move=r.proposals.find(x=>x.file===f.path && x.kind==="move")?.destination
  return [
    note ? "请按我的想法处理这条工程检查。" :
      f.unlisted || f.message==="沿用旧版固件字段" || f.message==="固件目录或文件命名与标准不同"
        ? "采纳建议，本次只读核对，说明后续如何处理。"
        : "采纳这条工程检查的建议，请按以下条件执行。",
    (f.role ? f.role.toUpperCase()+" · ":"")+f.message,
    "位置："+f.path,
    f.unlisted?.slice(0,30).join("\n"),
    f.unlisted && f.unlisted.length>30 ? "以上仅列前 30 个文件，请核对完整列表。":"",
    move && "候选路径："+move,
    "仅在当前工作工程处理这一项，先核实依据。条件不足时说明还缺什么。",
    note ? "我的想法："+note : "处理要求："+advice(p,r,f).tip
  ].filter(Boolean).join("\n")
}

const cache=new WeakMap<Project,Map<string,string>>()
function FindingRow({p,r,item,index}:{p:Project;r:StandardReport;item:Finding;index:number}){
  const key=JSON.stringify([item.category,item.path,item.role,item.message])
  const [note,edit]=useState(()=>cache.get(p)?.get(key)||"")
  const [error,fail]=useState("")
  const [pending,busy]=useState(false)
  const locked=useAgent(s=>s.opening||s.sending)
  const {body,tip}=advice(p,r,item)
  const custom=!!note.trim()
  function change(value:string){
    edit(value)
    let drafts=cache.get(p)
    if(!drafts) cache.set(p,drafts=new Map())
    if(value) drafts.set(key,value)
    else drafts.delete(key)
  }
  async function submit(){
    if(locked || pending) return
    busy(true)
    fail("")
    try {
      const done=await submitFinding(p,async()=>{
        const next=await invoke("standard",{},p.token)
        const found=next.findings.find(f=>JSON.stringify(f)===JSON.stringify(item))
        if(standardScan.getState().result!==r || !found ||
           instruction(p,next,found,note.trim())!==instruction(p,r,item,note.trim()) ||
           JSON.stringify(next.firmware)!==JSON.stringify(r.firmware))
          throw Error("检查内容已变化，请重新检查后再处理。")
        return instruction(p,next,found,note.trim())
      })
      if(done){
        cache.get(p)?.delete(key)
        const task=useAgent.getState().task
        const title=(item.role?item.role.toUpperCase()+" · ":"")+item.message
        const view=await invoke("agentInbox",{action:"list"})
        const row=view.rows.find(x=>x.group==="checks"&&x.project?.entry===p.entry&&x.project.uid===p.uid&&x.sourceId===item.path&&x.title===title&&!x.resolved)
        if(row&&task)await invoke("agentInbox",{action:"link",id:row.id,evidence:row.evidence,note:task.id})
      }
    }catch(e){fail(String(e).replace(/^.*?'next:command': (Error: )?|^Error: /,""))}
    finally{busy(false)}
  }
  return <section id={"finding-"+index} className="ps-finding">
    <div className="ca-heading">
      <h4><span>{index<20?String.fromCodePoint(0x2460+index):index+1+"."}</span> {item.missingInclude ?
        <>未找到包含目录 <code>{item.missingInclude}</code></> : item.message}</h4>
      <span className="ca-level" data-level={item.level}>{levels[item.level]}</span>
    </div>
    {body}
    <p className="ca-tip"><strong>建议：</strong>{tip}</p>
    <div className="ca-source">{item.role && item.role.toUpperCase()+" · "}{labels[item.category]}
      {item.path!=="." && <span title={item.path}>{item.path}</span>}
      <AskFinding item={item}/>
    </div>
    <form onSubmit={e=>{e.preventDefault();void submit()}}>
      <textarea rows={1} aria-label={"第 "+(index+1)+" 项补充想法"} placeholder="有其他想法？写在这里…" value={note}
        maxLength={4000} disabled={locked} onChange={e=>change(e.target.value)}
        onKeyDown={e=>{if(e.key==="Enter" && !e.shiftKey && !e.nativeEvent.isComposing){e.preventDefault();void submit()}}}/>
      <button type="submit" disabled={locked || pending}>
        <Glyph icon={custom?"send":"check"} size={15}/>{pending?"正在核对…":custom?"发送想法":"采纳建议"}
      </button>
    </form>
    {error && <p role="alert">{error}</p>}
  </section>
}

export function Checks({r,p}:{r:StandardReport;p:Project}){
  const [category,filter]=useState("")
  const count=r.findings.filter(f=>f.level!=="info").length
  const [all,include]=useState(!count)
  useEffect(()=>{
    const source=sessionStorage.getItem("mb.check")
    if(!source)return
    sessionStorage.removeItem("mb.check")
    const i=r.findings.findIndex(f=>JSON.stringify([p.entry,f.path,(f.role?f.role.toUpperCase()+" · ":"")+f.message])===source)
    if(i<0)return
    include(true);filter("")
    requestAnimationFrame(()=>document.getElementById("finding-"+i)?.scrollIntoView({block:"center"}))
  },[r,p])
  const visible=r.findings.filter(f=>all || !count || f.level!=="info")
  const list=visible.filter(f=>!category || category===f.category)
  return <div className="ca-report">
    <div className="ps-line">
      <h3>需处理 {count} 项 · 另有 {r.findings.length-count} 条提示</h3>
      {count>0 && count<r.findings.length && <label><input type="checkbox" checked={all} onChange={e=>{include(e.target.checked);filter("")}}/>显示提示</label>}
      <select aria-label="筛选检查类别" value={category} onChange={e=>filter(e.target.value)}>
        <option value="">全部类别（{visible.length}）</option>
        {Array.from(new Set(visible.map(i=>i.category))).map(c=><option key={c} value={c}>{labels[c]}</option>)}
      </select>
    </div>
    <p className="ca-intro">{r.findings.length ? "点击「采纳建议」或发送想法，将创建独立的 Agent 任务。修改前会建立本地 SVN 恢复点。" : "本次静态检查未发现已知问题。编译、仿真和硬件验证需另行执行。"}</p>
    {list.map(item=>{
      const index=r.findings.indexOf(item)
      return <FindingRow key={JSON.stringify([p.token,index,item.path,item.message])} p={p} r={r} item={item} index={index}/>
    })}
  </div>
}
