import {useEffect,useState} from "react"
import type {Project} from "../../shared/types"
import type {MaterialPreview,MaterialChanges,Material,MaterialInput,MaterialRequest} from "../../shared/materials"
import {invoke} from "../store"
import "./materials.css"

export function Materials({p}:{p:Project}) {
  const [items,setItems]=useState<Material[]>([])
  const [comparison,compare]=useState<MaterialChanges>()
  const [preview,view]=useState<MaterialPreview>()
  const [busy,wait]=useState(false)
  const [note,notify]=useState("")
  const [input,setInput]=useState<MaterialInput>({kind:"需求",title:"",revision:"",sheet:"",origin:""})
  async function load(op:MaterialRequest) {
    wait(true)
    view(undefined)
    compare(undefined)
    notify("")
    try {
      const result=await invoke("materials",op,p.token)
      if(!result)return
      if(!Array.isArray(result)){if("body" in result)view(result);else compare(result);return}
      setItems(result)
      if(op.action==="upload")notify("已核对本地快照，旧版本保留。")
      if(op.action==="verify")notify("快照与上传时一致。")
    } catch(e) { notify(e instanceof Error ? e.message : String(e)) }
    finally {wait(false)}
  }
  useEffect(()=>{
    const id=sessionStorage.getItem("mb.material")
    sessionStorage.removeItem("mb.material")
    void load({action:"list"}).then(()=>{if(id)void load({action:"preview",id})})
  },[p.token])
  return <div className="material-book fill scroll">
    <header><h2>需求与协议</h2><span>{items.length} 份快照</span></header>
    <p>上传应用需求或产品协议，归档到当前工程的 .ambai。飞书来源仅作记录，请选择导出文件。不会发送工程内容。</p>
    <form onSubmit={e=>{e.preventDefault();void load({action:"upload",input})}}>
      <label>用途<select value={input.kind} onChange={e=>setInput({...input,kind:e.target.value as MaterialInput["kind"]})}>
        <option>需求</option><option>反馈</option><option>协议</option>
      </select></label>
      <label>资料名称<input required maxLength={100} value={input.title} onChange={e=>setInput({...input,title:e.target.value})}/></label>
      <label>版本<input required maxLength={60} value={input.revision} onChange={e=>setInput({...input,revision:e.target.value})}/></label>
      <label>工作表（可选）<input maxLength={100} value={input.sheet} onChange={e=>setInput({...input,sheet:e.target.value})}/></label>
      <label>提出人（可选）<input maxLength={60} value={input.author||""} onChange={e=>setInput({...input,author:e.target.value})}/></label>
      <label>截止日期（可选）<input type="date" value={input.deadline||""} onChange={e=>setInput({...input,deadline:e.target.value})}/></label>
      <label>内容摘要（可选）<input maxLength={600} value={input.summary||""} onChange={e=>setInput({...input,summary:e.target.value})}/></label>
      <label>飞书来源（可选，去掉问号及后面的参数）<input type="url" maxLength={500} value={input.origin} onChange={e=>setInput({...input,origin:e.target.value})}/></label>
      <button disabled={busy}>选择文件并归档</button>
    </form>
    <p role="status">{busy?"正在核对…":note}</p>
    {preview&&<section className="material-diff">
      <header><strong>{preview.title}</strong><button onClick={()=>view(undefined)}>收起预览</button></header>
      <p>{preview.warning||"仅本机预览，未发送给模型。"}</p><pre style={{whiteSpace:"pre-wrap",maxHeight:420,overflow:"auto"}}>{preview.body||"没有找到可读取的文字。"}</pre>
    </section>}
    {comparison&&<section className="material-diff">
      <header><strong>{comparison.title}　{comparison.from} → {comparison.to}</strong>
        <button onClick={()=>compare(undefined)}>收起对比</button></header>
      <p>仅比较可读取的文字和表格。排版、图片和公式逻辑需另行核对。</p>
      {comparison.warnings.map((msg,i)=><p key={i} role="alert">{msg}</p>)}
      {comparison.changes.length===0?<p>可读取的正文相同。</p>:
        <div>{comparison.changes.map(({added,text},i)=><pre key={i} data-added={added}>
          <b>{added?"新增":"移除"}</b>{text}</pre>)}</div>}
    </section>}
    {items.map(({id,title,kind,file,revision,origin,time,sheet,bytes,digest},index)=>{
      const prior=items.slice(index+1).find(r=>r.kind===kind && r.title===title && r.sheet===sheet)
      return <article key={id} id={"material-"+id}>
        <div><b>{kind} · {title}</b>　{revision}
          {prior && <small>与 {prior.revision} {prior.digest===digest?"内容一致":"文件不同"}</small>}
          <p>{file}　{sheet}　{Math.ceil(bytes/1024)} KiB　{new Date(time).toLocaleString("zh-CN")}</p>
          {origin && <p>{origin}</p>}
        </div>
        <button disabled={busy} onClick={()=>void load({action:"preview",id})}>预览正文</button>
        {prior && <button disabled={busy} onClick={()=>void load({action:"compare",prior:prior.id,id})}>对比上一版</button>}
        <button disabled={busy} onClick={()=>setInput({kind,title,sheet,origin,revision:""})}>新增版本</button>
        <button disabled={busy} onClick={()=>void load({action:"verify",id})}>核对快照</button>
      </article>
    })}
  </div>
}
