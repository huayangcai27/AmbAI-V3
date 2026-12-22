import {useEffect,useState} from "react"
import type {CreationPlan, NewProduct, Diagram, Delivery, FieldResult} from "../../shared/product"
import {get,invoke,useIDE} from "../store"
import {checkStandard} from "./standardScan"
import {perform,selectProject,update} from "./session"
import "./engineering.css"

function useAction(){
  const [busy,setBusy]=useState(false),[error,fail]=useState("")
  async function run(fn:()=>Promise<void>){
    if(busy)return
    setBusy(true)
    fail("")
    try{await fn()}catch(e){fail((e instanceof Error?e.message:String(e)).replace(/^Error invoking remote method '[^']+': Error: /,""))}
    finally{setBusy(false)}
  }
  return {run,busy,status:busy?<p role="status">正在核对本机资料…</p>:error?<p role="alert">{error}</p>:null}
}
function initial():NewProduct{
  return {id:crypto.randomUUID(),origin:"blank",files:[],model:"",description:"",board:"",code:"",
    roles:"pair",chip:"AT32F423RCT7",boot:"32",gap:"0",app:"V100",chain:"AC5",periodic:true,crc:false,cpuHz:""}
}
export function ProductWizard(){
  const [a,set]=useState(initial)
  const [step,jump]=useState(0),[plan,show]=useState<CreationPlan>()
  const [source,list]=useState<{name:string;files:string[]}>()
  const [catalog,loaded]=useState<import("../../shared/product").ProductRequest["deviceCatalog"][1]>()
  const [term,filter]=useState("")
  const devices=catalog?.devices.filter(d=>d.chip.toLowerCase().includes(term.trim().toLowerCase()))||[]
  const device=catalog?.devices.find(d=>d.chip===a.chip&&d.stamp===a.stamp)
  const mods=a.modules||[]
  const modbus=mods.includes("master")||mods.includes("slave")
  function scan(pick:boolean){
    return run(async()=>{const res=await invoke("deviceCatalog",{pick});if(res)loaded(res)})
  }
  const {run,busy,status}=useAction()
  function change(patch:Partial<NewProduct>){set({...a,...patch});show(undefined)}
  function field(key:keyof NewProduct,label:string,hint=""){
    return <label>{label}<input name={key} value={String(a[key])} placeholder={hint} onChange={e=>change({[key]:e.target.value})}/></label>
  }
  function choice(key:keyof NewProduct,label:string,values:Record<string,string>){
    return <label>{label}<select name={key} value={String(a[key])} onChange={e=>{
      const v=e.target.value
      if(key==="origin"){list(undefined);change({origin:v,files:[],sourceKey:undefined,mature:false})}
      else if(key==="chip"){loaded(null);filter("");change({chip:v,stamp:undefined,boot:v.includes("RC")?"32":"12",gap:v.includes("RC")?"0":"4"})}
      else if(key==="roles")change({roles:v,mature:v==="pair"?a.mature:false,modules:v==="iap"?[]:mods})
      else change({[key]:v})
    }}>{Object.entries(values).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
  }
  async function next(){
    if(!step){jump(1);return}
    const result=await invoke("projectCreate",{...a,app:a.roles==="iap"?undefined:a.app,digest:step===2?plan?.digest:undefined})
    if(result){show(result);jump(2)}
  }
  return <div className="eng scroll">
    <ol>{["产品信息","芯片与分区","确认创建"].map((t,i)=><li key={t} aria-current={i===step}>{i+1}　{t}</li>)}</ol>
    <fieldset disabled={busy}>
      {!step&&<>
        {choice("origin","创建方式",{blank:"从零创建",derive:"从已有工程选取组件",template:"从本地公司模板选取组件"})}
        {a.origin!=="blank"&&<>
          <button onClick={()=>run(async()=>{
            const res=await invoke("productSource",{origin:a.origin})
            if(res){list(res);change({files:[],sourceKey:res.sourceKey,mature:false})}
          })}>{source?.name||"选择来源目录"}</button>
          <p>仅选取已核对的自研 C 文件与头文件。请排除客户信息，核对接口依赖。脚本、产品配置和历史不会复制。</p>
          {source&&<section className="eng-list">{!source.files.length&&"没有可选组件。"}
            {source.files.map(f=><label key={f}><input type="checkbox" checked={a.files.includes(f)}
            onChange={e=>change({files:e.target.checked?[...a.files,f]:a.files.filter(n=>n!==f)})}/>{f}</label>)}</section>}
        </>}
        <div className="eng-grid">{field("code","软件编号","1–65535")}{field("model","产品型号","例如 AMB500")}
          {field("description","功能描述","例如 234S")}{field("board","硬件版本","待确认可留空")}
        </div>
        {choice("roles","固件组合",{pair:"APP + IAP",app:"仅 APP"})}
        {source&&a.roles==="pair"&&<label><input type="checkbox" checked={!!a.mature} onChange={e=>change({mature:e.target.checked,chain:"AC5"})}/>整体引用来源 IAP（仅限已核对的 4660 / 4545 双工具链副本，保留原编号，仅供适配）</label>}
        {a.roles!=="iap"&&<>
          <div className="eng-grid">{field("app","APP 版本")}</div>
          <p>V 为常规版本，T 为特殊版本。软件版本保存在 App/user/Version.h。</p>
        </>}
      </>}
      {step===1&&<>
        {choice("chip","芯片与封装",{"AT32F423RCT7":"AT32F423RCT7 · LQFP64","AT32F423CCT7":"AT32F423CCT7 · LQFP48",...(a.stamp?{[a.chip]:a.chip+" · 器件包候选"}:{})})}
        <div className="eng-row"><button onClick={()=>scan(false)}>扫描本机器件包</button><button onClick={()=>scan(true)}>选择 .pdsc</button></div>
        {catalog&&<section>
          <input aria-label="搜索芯片" value={term} placeholder="输入完整型号或系列" onChange={e=>filter(e.target.value)}/>
          <p>匹配 {devices.length} 项，最多显示 60 项。选择新器件将切换为单 APP，保留产品信息。</p>
          {!!catalog.unreadable.length&&<p className="eng-warning">无法读取 {catalog.unreadable.join("、")}</p>}
          <div className="eng-devices">{devices.slice(0,60).map(d=><button key={d.stamp+d.chip} disabled={!d.supported||/^AT32F423[RC]CT7$/.test(d.chip)}
            aria-pressed={d===device} onClick={()=>change({chip:d.chip,stamp:d.stamp,roles:"app",boot:"0",gap:"0",mature:false})}>
            {d.chip} · {d.core} · {d.pack}{!d.supported?" · 仅供查阅":""}</button>)}</div>
        </section>}
        {device&&<details><summary>{device.pack} · {device.core}{device.fp?" FPU":""} · 仅生成通用启动代码</summary>
          <p>包内启动文件（候选）　{device.startup.join("、")||"未列出"}</p><p>包内示例　{device.examples.join("、")||"未列出"}</p></details>}
        <p>Keil AC5 · {a.roles==="pair"?"先构建 IAP，再构建 APP":a.roles.toUpperCase()}</p>
        <p>{a.stamp&&!device?"器件资料已变更，请重新选择":<>Flash {device?device.flash/1024:256} KiB　RAM {device?device.ram/1024:48} KiB　复位时钟</>}<br/>
        AC5 5.06 update 7 build 960</p>
        {a.roles!=="app"&&<div className="eng-grid">{field("boot","IAP 大小（KiB）")}{a.roles==="pair"&&field("gap","预留区（KiB）")}</div>}
        {a.roles!=="iap"&&<>
          <label>APP 调度<select name="scheduler" value={mods.includes("rtos")?"rtos":a.periodic?"tick":"loop"} onChange={e=>change({
            periodic:e.target.value==="tick",modules:e.target.value==="rtos"?[...mods,"rtos"]:mods.filter(m=>m!=="rtos")})}>
            <option value="tick">裸机周期轮询</option><option value="loop">超级循环</option><option value="rtos">FreeRTOS 10.3.1 · Cortex-M4F</option></select></label>
          {mods.includes("rtos")&&field("cpuHz","复位后实际内核时钟（Hz）","按板卡填写")}
          <div className="eng-grid">{Object.entries({fifo:"串口 FIFO",master:"Modbus 主站（03 / 06）",slave:"Modbus 从站（03 / 06）",storage:"存储读写接口",watchdog:"看门狗任务检查",log:"调试日志",upgrade:"升级镜像入口检查"}).map(([key,text])=>
            <label key={key}><input type="checkbox" checked={mods.includes(key)} onChange={e=>change({modules:e.target.checked?[...mods,key]:mods.filter(m=>m!==key)})}/>{text}</label>)}</div>
        </>}
        {(!a.mature||a.roles!=="iap")&&<label><input type="checkbox" checked={a.crc||modbus} disabled={modbus} onChange={e=>change({crc:e.target.checked})}/>加入 Modbus CRC16 源文件{modbus?"（通信依赖）":""}</label>}
        <p>串口、存储与看门狗需绑定板级驱动。{a.roles!=="app"&&(a.mature?"原 IAP 的协议、标志和产品编号须重新核对，禁止直接交付。":"空白 IAP 不含跳转或升级协议。")}</p>
      </>}
      {step===2&&plan&&<>
        <h3>{plan.folder}</h3>
        {plan.issues?.length?<p className="eng-warning">{plan.issues.join(" · ")}。可先创建，补齐工具后再编译。</p>:<p>已核对所选工具版本，尚未编译。</p>}
        {plan.partitions.map(s=><div key={s}>{s}</div>)}
        <p>{plan.files.length} 个输入文件 · {plan.package} · {plan.pack} · 创建后需实际构建</p>
        <section className="eng-list">{plan.files.map(s=><div key={s}>{s}</div>)}</section>
        <p>{plan.entry||"下一步选择父目录。同名目录将保留，创建会停止。"}</p>
      </>}
      {status}
      <footer>
        {!!step&&!plan?.entry&&<button onClick={()=>jump(step-1)}>上一步</button>}
        {plan?.entry?<button className="eng-primary" onClick={()=>{
          update({after:"standard"});perform(()=>selectProject({source:"recent",entry:plan.entry}))
        }}>打开新工程</button>:<button className="eng-primary" onClick={()=>run(next)}>{["下一步","预览文件","选择位置并创建"][step]}</button>}
      </footer>
    </fieldset>
  </div>
}

function EditField({where,name,rule}:{where:string;name:string;rule?:{min:number;max:number;unit:string}}){
  const version=name==="SOFTWARE_VERSION"
  const [value,type]=useState(""),[unit,units]=useState(rule?.unit||""),[lo,low]=useState(String(rule?.min??"")),[hi,high]=useState(String(rule?.max??""))
  const [plan,show]=useState<FieldResult>()
  const {run,busy,status}=useAction()
  function request(ticket?:string){
    return run(async()=>{
      show(undefined)
      if(!version&&(!lo.trim()||!hi.trim()||!unit.trim()))throw Error("请先核实上下限与单位。")
      show(await invoke("fieldChange",{name,where,value,unit:version?"版本":unit,min:version?0:Number(lo),max:version?32767:Number(hi),ticket}))
    })
  }
  return <div onChange={()=>show(undefined)}>
    {!version&&<div className="eng-row">
      <input value={lo} onChange={e=>low(e.target.value)} placeholder="最小值"/>
      <input value={hi} onChange={e=>high(e.target.value)} placeholder="最大值"/>
      <input value={unit} onChange={e=>units(e.target.value)} placeholder="单位或无量纲"/>
    </div>}
    <div className="eng-row">
      <input value={value} onChange={e=>type(e.target.value)} placeholder={version?"下一版本，如 V101":"新的整数值"}/>
      <button disabled={busy} onClick={()=>request()}>预览差异</button>
    </div>
    {status}
    {plan&&<section><strong>{plan.file} · 第 {plan.line} 行　{plan.prior}</strong>
      <span className="eng-code">− {plan.before}</span><span className="eng-code">+ {plan.after}</span>
      <p>引用候选　{plan.modules.join("、")||"未检出"}{plan.limit&&"（部分结果）"}</p>
      <p>需重编本固件。RAM 变化以链接结果为准。</p>
      {plan.saved?<b>已备份并写入，请重新检查。</b>:<button disabled={busy} onClick={()=>request(plan.ticket)}>核对写入</button>}
    </section>}
  </div>
}

function PackagePins({data,search}:{data:Diagram;search:(q:string)=>void}){
  const pins=data.rows.flatMap(r=>r.pads.map(p=>({...p,pin:r.pin})))
  const size=data.chip==="AT32F423RCT7"?64:data.chip==="AT32F423CCT7"?48:0
  if(!size||!pins.length||new Set(pins.map(p=>p.page+p.part)).size!==1)return null
  const side=size/4
  return <details><summary>封装引脚 · {pins[0].part} · {pins[0].package}</summary>
    <div className="eng-package" style={{gridTemplateColumns:"repeat("+(side+2)+",minmax(0,1fr))",gridTemplateRows:"repeat("+(side+2)+",minmax(0,1fr))"}}>
      <strong style={{gridColumn:"3 / -3",gridRow:"3 / -3"}}>{data.chip}<br/>顶视图 · 1 脚在左上<br/>浅灰为未取得连线</strong>
      {Array.from({length:size},(_,i)=>{
        const p=pins.find(p=>Number(p.pad)===i+1), s=Math.floor(i/side), n=i%side
        return <button key={i} disabled={!p} title={p?p.pin+" · "+p.function+" · "+p.net:"未取得连线"}
          style={{gridRow:[n+2,side+2,side+1-n,1][s],gridColumn:[1,n+2,side+2,side+1-n][s]}}
          onClick={()=>p&&search(p.pin)}>{i+1}</button>
      })}
    </div>
  </details>
}

export function PlatformView(){
  const uv4=useIDE(s=>s.host?.tools.uv4)
  const python=useIDE(s=>s.host?.tools.python)
  const token=useIDE(s=>s.p?.token)
  return <PlatformReport key={JSON.stringify([token,uv4,python])}/>
}
function PlatformReport(){
  const [data,show]=useState<import("../../shared/product").PlatformStatus>()
  const {run,busy,status}=useAction()
  function scan(){return run(async()=>{show(undefined);show(await invoke("platform",{}))})}
  useEffect(()=>{void scan()},[])
  return <div className="eng scroll"><fieldset disabled={busy}>
    <h3>平台适配与依赖</h3>
    <p>按工程目标核对芯片、器件包和编译器。未声明器件包时不推测型号或版本。这里只检查本机依赖与构建记录，不连接设备。</p>
    <button onClick={scan}>重新核对</button>
    {status}
    {data&&<>
      <h3>{data.sdk?"SDK "+data.sdk:"工程未登记 SDK 锁"}</h3>
      {!!data.checked&&<p>核对 {data.checked} 项配置与依赖。配置按锁定内容比较，依赖检查文件是否存在。</p>}
      {data.issues.map((s,i)=><p className="eng-warning" key={i}>{s}</p>)}
      {data.bindings.map((b,i)=><section key={i}><strong>{b.level}　{b.name}　{b.chip}</strong><p>{b.detail}</p></section>)}
      <p>L0 资料收录　L1 目标识别　L2 工具链构建<br/>L3 仿真或调试、L4 实板验证需另核对记录。</p>
    </>}
  </fieldset></div>
}

const ercLabels:Record<string,string>={
  DuplicateComponentDesignator:"位号重复",FloatingNetLabel:"网络标签悬空",MultipleNamesForNet:"同一网络有多个名称",
  NetWithNoDrivingSource:"网络缺少驱动源",SinglePinNet:"网络仅有一个引脚",SheetEntryNotLinkedToPort:"父页入口未连接子页端口",
  PortNotLinkedToSheetSymbol:"子页端口未连接父页入口",Matrix:"引脚类型与连接检查",MissingChildDocument:"子页缺失"
}
function ercLabel(kind:string){return ercLabels[kind]||(/[\u4e00-\u9fff]/.test(kind)?kind:"其他连接提示")}
function electricalMessage(text:string){
  return text.replace(/^Duplicate Component Designators (.+)$/,"位号 $1 在项目中重复出现")
    .replace(/^Floating Net Label (.+)$/,"网络标签 $1 未接入导线")
    .replace(/^Nets? (.+) has multiple names (.+)$/,"网络 $1 同时使用多个名称 $2")
    .replace(/^Net (.+) has no driving source (.+)$/,"网络 $1 没有明确驱动源 $2")
    .replace(/^Net (.+) has only one pin (.+)$/,"网络 $1 仅连接一个引脚 $2")
    .replace(/^Sheet Entry (.+) not linked to child sheet (.+)$/,"入口 $1 未连接子页 $2")
    .replace(/^Port (.+) not linked to parent sheet symbol$/,"端口 $1 未连接父页图符")
    .replace(/^Missing child sheet for sheet symbol (.+)$/,"找不到图符 $1 对应的子页")
    .replace(/\bNet Label /g,"标签 ").replace(/\bPin /g,"引脚 ")
}
export function Hardware(){
  const [data,show]=useState<Diagram>(),[query,search]=useState(""),[revision,edit]=useState("")
  const [category,choose]=useState("")
  const [tab,select]=useState(0)
  const {run,busy,status}=useAction()
  function read(options:import("../../shared/product").ProductRequest["schematic"][0]={}){
    return run(async()=>{
      const project=get().p
      try{
        const d=await invoke("schematic",options)
        if(get().p?.token!==project?.token)return
        if(d){show(d);edit(d.revision||"");choose("");if(!d.network&&tab>1)select(0)}
        if(d&&project&&options.upload)void checkStandard(project)
      }catch(e){if(!options.upload)show(undefined);throw e}
    })
  }
  useEffect(()=>{void read()},[])
  const matches=(item:unknown)=>JSON.stringify(item).toLowerCase().includes(query.toLowerCase())
  const rows=data?.rows.filter(matches)||[],params=data?.params.filter(matches)||[]
  const graph=data?.network,crossings=graph?.crossings.filter(matches)||[]
  const issues=graph?.issues.filter(m=>(!category||category===m.kind)&&(matches(m)||matches(ercLabel(m.kind))||matches(electricalMessage(m.text))))||[]
  return <div className="eng scroll">
    <fieldset disabled={busy}>
    <h3>{data?.chip||"硬件设计"}　{data?.role.toUpperCase()}</h3>
    <div className="eng-row">
      <input placeholder="硬件版本" aria-label="硬件版本" value={revision} onChange={e=>edit(e.target.value)}/>
      <button onClick={()=>read({upload:true,revision})}>上传 .SchDoc</button>
      <button onClick={()=>read()}>重新检查</button>
    </div>
    <p>请一次上传同一硬件版本的全部图纸（最多 16 页）。仅在本机归档到 <code>.ambai/hardware/schematics/</code>，不修改原文件。</p>
    {status}
    {data&&<>
      {data.pages.length>0&&<p>当前归档　{data.revision} · {data.pages.length} 页　重新上传成功后切换到新图纸。</p>}
      {data.pages.map(page=><section key={page.name}><strong>{page.name}</strong>
        <p>{page.components} 个器件对象 · {page.nets} 条网络 · {page.cached?"内容未变":"已解析"}　{page.mcus.join("、")}</p></section>)}
      {data.warnings.map(w=><p className="eng-warning" key={w}>{w}</p>)}
      <PackagePins data={data} search={q=>{select(0);search(q)}}/>
      {graph&&<label>跨页连接规则<select aria-label="跨页连接规则" value={data.mode} onChange={e=>read({mode:Number(e.target.value)})}>
        <option value="0">自动识别层次入口，否则按平面连接</option><option value="1">平面 · 端口跨页</option>
        <option value="2">层次 · 按父子页端口连接</option><option value="3">全局 · 同名标签也跨页</option>
      </select></label>}
      <div className="eng-row">{["引脚与网络","参数候选","跨页网络","电气检查"].slice(0,graph?4:2).map((t,i)=><button key={t} aria-pressed={tab===i} onClick={()=>select(i)}>{t} · {[rows,params,crossings,issues][i].length}</button>)}</div>
      <input placeholder="搜索引脚、网络、器件或源码位置" aria-label="搜索硬件" value={query} onChange={e=>search(e.target.value)}/>
      {tab===2&&graph?<><p>项目共 {graph.netCount} 条网络 · {graph.mode==="hierarchical"?"层次":graph.mode==="flat"?"平面":"全局"}。跨页连接按图纸端口和网络作用域解析。</p>
        {crossings.map((c,i)=><details key={i}><summary>{c.name}　{c.pages.length} 页 · {c.endpoints.length} 个端点</summary>
          <p>{c.via.join("、")}</p>{c.endpoints.map((s,j)=><div key={j}>{s}</div>)}</details>)}</>:
      tab===3&&graph?<><p>需核对 {graph.issueCount} 项，最多展示前 600 项。另有 {graph.counts.OffGridObject||0} 处网格对齐提示。结果取决于选定页组和连接规则。</p>
        <div className="eng-row"><button aria-pressed={!category} onClick={()=>choose("")}>全部</button>{Object.entries(graph.counts).filter(([k])=>k!=="OffGridObject").map(([k,n])=>
          <button key={k} aria-pressed={category===k} onClick={()=>choose(k)}>{ercLabel(k)} · {n}</button>)}</div>
        {issues.map((m,i)=><section key={i}><strong className={m.level==="error"?"eng-warning":""}>{ercLabel(m.kind)}　{m.page}</strong><p title={m.text}>{electricalMessage(m.text)}</p></section>)}</>:
      tab!==1?<><p>同名引脚仅供核对。请按板卡版本确认连接，源码命中包括未参编文件。</p>
        {rows.map(row=><details key={row.id}><summary><b>{row.pin}</b>　{row.pads.map(x=>x.net).join(" / ")}　{row.confirmed?"已核对":row.state}</summary>
          {row.pads.map((p,i)=><p key={i}>{p.page} · {p.part} / {p.pad} · {p.package}　{p.direction}<br/>{p.function} → {p.projectNet||p.net} → {(p.endpoints||p.neighbors).join("、")||"无其他端点"}</p>)}
          {row.refs.map((r,i)=><p key={i}><b>{r.signal}</b><br/>{r.port} · {r.pin}{r.uses.map(u=><span className="eng-code" key={u}>{u}</span>)}</p>)}
          {!!row.refs.length&&!!row.pads.length&&!row.confirmed&&<button onClick={()=>read({confirm:row.id})}>已人工核对该引脚</button>}
        </details>)}</>:<><p>仅列出头文件中的数值宏，使用前需核实范围与单位。</p>
        {params.map(p=><details key={p.where}><summary>{p.name}　{p.value}　{p.rule?.unit}</summary><small>{p.where}</small>
          <div>{p.line}</div><EditField where={p.where} name={p.name} rule={p.rule}/></details>)}</>}
    </>}
    </fieldset>
  </div>
}

export function DeliveryView({open,hasApp}:{open:(id:string)=>void;hasApp:boolean}){
  const [data,set]=useState<Delivery>(),[notes,edit]=useState("")
  const {run,busy,status}=useAction()
  function check(ticket?:string){
    return run(async()=>{set(undefined);set(await invoke("delivery",ticket?{ticket,notes}:{}))})
  }
  return <div className="eng scroll"><fieldset disabled={busy}>
    <h3>本地固件交付</h3>
    {hasApp&&<details><summary>APP 升版</summary>
      <p>只调整 App/user/Version.h，保留原编号和 V/T 类型。旧工程先核对协议与编号。</p>
      <EditField where="app" name="SOFTWARE_VERSION"/>
    </details>}
    <p>先在 IDE 构建各角色绑定的发布目标。检查会读取本地 SVN、比对产物和分区，不会改写 Release。</p>
    <div className="eng-row"><button className="eng-primary" onClick={()=>check()}>检查交付文件</button>
    <button onClick={()=>open("versions")}>本地版本</button><button onClick={()=>open("standard")}>工程概览</button></div>
    {status}
    {data&&<>
      <h3>{data.issued?"已保存到本地 r"+data.issued:"文件预览"}</h3>
      {data.traceWarning&&<p className="eng-warning">{data.traceWarning}</p>}
      <p>L1 结构与版本见下方检查项　·　L2 已核对构建与镜像<br/>
      L3 {data.inputs.every(i=>i.replay)?"已匹配软件回归":"未取得全部匹配的通过记录"}　·　L4 实物结果需单独核对</p>
      {data.inputs.map(i=><p key={i.role}>{i.role.toUpperCase()} · {i.tool} · 0x{i.start.toString(16).padStart(8,"0")} · {i.bytes} 字节</p>)}
      {data.outputs.map((f,i)=><section key={f.file}><strong>{f.file}</strong><p>{i?"仅 "+data.inputs.at(-1)?.role.toUpperCase():data.inputs.length===2?"IAP + APP 合并":"单固件"} · {f.bytes} 字节</p></section>)}
      {data.blocks.map(x=><p className="eng-warning" key={x}>{x}</p>)}
      <h3>本地修改历史 · r{data.revision}</h3>
      {data.history.map(h=><p key={h.rev}>r{h.rev}　{h.message}</p>)}
      {!data.blocks.length&&!data.issued&&<>
      <label>审核范围与验证结论<textarea rows={4} value={notes} onChange={e=>edit(e.target.value)}/></label>
      <button disabled={notes.trim().length<4} onClick={()=>check(data.ticket)}>核对并确认本地发布</button></>}
    </>}
  </fieldset></div>
}
