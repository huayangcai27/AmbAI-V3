import {useEffect,useRef,useState} from "react"
import {docLabels,type DocKind,type DocOp,type DocResult,type ProjectDoc} from "../../shared/projectDocs"
import {invoke} from "../store"
import {Glyph} from "./ComposerIcon"

const icons={readme:"file",table:"overview",drawing:"chip",manual:"library"} as const
const empty={readme:"创建或上传",table:"上传 .xlsx",drawing:"上传 .SchDoc",manual:"上传 PDF / Word"}
const kinds=Object.keys(docLabels) as DocKind[]
type Props={token:string;pages:number;problem?:string;open:(id:string)=>void}
export function ProjectDocs({token,pages,problem,open}:Props){
  const dialog=useRef<HTMLDialogElement>(null)
  const [data,set]=useState<DocResult>({items:[]})
  const [loading,busy]=useState(true)
  const [error,fail]=useState("")
  const [kind,choose]=useState<DocKind>()
  const [rel,select]=useState("")
  const [query,search]=useState("")
  const [sheet,tab]=useState("")
  const [version,label]=useState("")
  const [creating,create]=useState(false)
  const [body,edit]=useState("")
  const seq=useRef(0)
  const list=data.items.filter(d=>d.kind===kind)
  const row=list.find(d=>d.file===rel)
  async function run(op:DocOp){
    const id=++seq.current
    fail("");busy(true)
    try{
      const result=await invoke("projectDocs",op,token)
      if(id!==seq.current)return
      set(result)
      if(result.selected){
        if(op.action==="create"){create(false);edit("")}
        const item=result.items.find(i=>i.file===result.selected)
        if(item)await preview(item)
      }
    }catch(e){if(id===seq.current){fail((e as Error).message);set(prev=>({...prev,preview:undefined}))}}
    finally{if(id===seq.current)busy(false)}
  }
  useEffect(()=>{void run({action:"list"});return ()=>{seq.current++}},[token])
  function preview(item:ProjectDoc,s=""){
    select(item.file);search("");tab(s);label(item.revision||"")
    return run({action:"preview",file:item.file,sheet:s})
  }
  function enter(k:DocKind){
    if(k==="drawing"&&pages&&!data.items.some(d=>d.kind==="drawing")){open("hardware");return}
    choose(k);select("");create(false);search("");fail("")
    dialog.current?.showModal()
    const best=data.items.find(i=>i.kind===k)
    if(best)void preview(best)
  }
  const view=!loading&&row?data.preview:undefined
  const rows=view?.text.split("\n").filter(line=>line.toLowerCase().includes(query.trim().toLowerCase()))||[]
  return <section className="po-docs">
    <div className="po-heading"><h2>常用资料</h2>
      <button className="po-link" onClick={()=>open("resources")}>全部资料 <span aria-hidden="true">›</span></button></div>
    <div className="po-doc-grid">{kinds.map(k=>{
      const group=data.items.filter(i=>i.kind===k),first=group[0]
      const hint=k==="drawing"&&problem?problem:k==="drawing"&&pages?pages+" 页 · 已归档":first?
        first.current?first.revision+" · 当前版":k==="drawing"?"PDF · 仅供参考":(group.length>1?group.length+" 份 · ":"")+first.note:
        loading?"读取中…":error?"重新查看":empty[k]
      return <button className="po-record" key={k} data-doc={k} title={[docLabels[k],first?.name,hint].filter(Boolean).join(" · ")} disabled={loading} onClick={()=>enter(k)}>
        <span className="po-symbol"><Glyph icon={icons[k]} size={21}/></span><b>{k==="readme"?"项目说明":docLabels[k]}</b>
      </button>
    })}</div>
    {problem&&<small className="po-warn">{problem}</small>}
    {error&&!kind&&<small role="alert">{error}</small>}
    {data.notice&&<small>{data.notice}</small>}
    <dialog className="doc-view" ref={dialog} aria-label="常用资料" onClose={()=>{choose(undefined);select("")}}>
      {kind&&<>
        <header><h2>{docLabels[kind]}</h2><button onClick={()=>dialog.current?.close()} aria-label="关闭资料"><Glyph icon="close"/></button></header>
        <p>仅在本机预览。上传归档到项目 .ambai，设为当前版需单独确认，不授予模型阅读权限。</p>
        <div className="doc-line">
          {!!list.length&&<select disabled={loading||creating} aria-label="资料版本" value={rel} onChange={e=>void preview(list.find(d=>d.file===e.target.value)!)}>
            {list.map(d=><option key={d.file} value={d.file}>{d.note}　{d.revision} {d.name}</option>)}</select>}
          {row?.name.toLowerCase().endsWith(".pdf")&&<button disabled={loading} onClick={()=>void invoke("projectDocs",{action:"pdf",file:row.file},token).catch(e=>fail(e.message))}>打开 PDF 原图</button>}
          {kind==="readme"&&<button onClick={()=>create(!creating)}>{creating?"返回预览":"创建 README"}</button>}
          {kind==="drawing"?<button onClick={()=>open("hardware")}>{pages?"查看已归档的 "+pages+" 页 .SchDoc":"上传 .SchDoc 并检查"}</button>:
            <button disabled={loading||creating} onClick={()=>void run({action:"upload",kind})}>上传{kind==="table"?" Excel 地址表":"新版本"}</button>}
        </div>
        {error&&<p role="alert">{error}</p>}
        {loading?<p>正在读取本机资料…</p>:creating?<><textarea value={body} maxLength={120000} placeholder="写入项目说明（Markdown）" onChange={e=>edit(e.target.value)}/>
          <button disabled={!body.trim()} onClick={()=>void run({action:"create",body})}>保存到项目归档</button></>:row?<><small>{row.file}</small>
          {kind==="drawing"&&<p>PDF 仅供参考。跨页与引脚检查使用上传的 .SchDoc。</p>}
          {view&&<>
            <div className="doc-line">
              {!!view.sheets?.length&&<select aria-label="工作表" value={sheet} onChange={e=>void preview(row,e.target.value)}>
                <option value="">全部可见工作表</option>{view.sheets.map(s=><option key={s}>{s}</option>)}</select>}
              <input type="search" placeholder={kind==="table"?"搜索地址或字段":"查找正文"} value={query} onChange={e=>search(e.target.value)}/>
            </div>
            {view.warning&&<small>{view.warning}</small>}
            {kind==="table"&&rows.length?<div className="doc-table"><table aria-label="工作表内容"><tbody>
              {rows.map((line,index)=>{
                const [,page,number,cells]=line.match(/^\[工作表 (.+?) 第 (\d+) 行\] (.*)$/)||[]
                return <tr key={index}><th>{page?<>第 {number} 行<small>{page}</small></>:"续行"}</th>
                  <td>{(cells||line).split(" | ").map((cell,i)=><span key={i}>{cell}</span>)}</td></tr>
              })}
            </tbody></table></div>:<pre>{rows.length?rows.join("\n"):"未找到匹配内容"}</pre>}
            {kind!=="drawing"&&!row.current&&<div className="doc-line">
              <input aria-label="适用版本" maxLength={100} placeholder="填写适用型号及版本" value={version} onChange={e=>label(e.target.value)}/>
              <button disabled={!version.trim()} onClick={()=>void run({action:"select",file:rel,digest:view.digest,revision:version})}>
                {rel.startsWith(".ambai/")?"确认设为当前版":"归档并设为当前版"}</button>
            </div>}
          </>}
        </>:<p>还没有{docLabels[kind]}。{empty[kind]}后可在这里查看。</p>}
      </>}
    </dialog>
  </section>
}
