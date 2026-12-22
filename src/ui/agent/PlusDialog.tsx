import {useEffect,useRef,useState} from "react"
import {createPortal} from "react-dom"
import {invoke,useIDE} from "../store"
import {Glyph} from "./ComposerIcon"
import {Sketch} from "./Sketch"
import type {CaptureWindow} from "../../shared/capture"

const titles={files:"文件和文件夹",window:"附加窗口",keil:"Keil 窗口截图",draw:"绘图",table:"Excel 地址表",drawing:"原理图",manual:"芯片与器件手册",logs:"编译与调试日志"}
export type Extra=keyof typeof titles
type Row={name:string;note:string;read:()=>Promise<{text:string;warning?:string}>}
type Props={kind:Extra;close:()=>void;attach:(files:File[])=>Promise<void>;pick:()=>void;open:(tool:string)=>void;capture:(source:CaptureWindow & {kind:"window"|"keil"})=>Promise<void>}
async function sources(kind:Extra,p:ReturnType<typeof useIDE.getState>["p"]):Promise<Row[]>{
  if(kind==="manual"){
    const library=await invoke("library",{action:"list"})
    return library.files.filter(f=>/\.(pdf|docx|txt|md)$/i.test(f.name)).map(f=>({
      name:f.name,note:"公共库 r"+f.revision+" · "+(f.local?"已缓存":"点击获取此版"),
      async read(){
        if(!f.local)await invoke("library",{action:"fetch",id:f.id})
        return invoke("agentManual",{id:f.id})
      }
    }))
  }
  if(!p)throw Error("请先选择工程。")
  if(kind==="logs"){
    const [{builds},debug]=await Promise.all([invoke("records",{},p.token),invoke("debugHistory",{},p.token)])
    return [
      ...builds.filter(x=>x.uid===p.uid&&x.root===p.root&&x.target===p.active).map(x=>({
        name:"编译 · "+x.time,note:x.tool+" · "+(x.passed?"通过":"未通过"),read:async()=>({text:x.log})
      })),
      ...debug.filter(x=>x.root===p.root&&x.target===p.active).map(x=>({
        name:"调试 · "+x.time,note:x.device+" · "+x.result,read:async()=>({text:[x.reason,...x.events.map(e=>e.at+" "+e.message)].join("\n")})
      }))
    ]
  }
  const docs=await invoke("projectDocs",{action:"list"},p.token)
  const rows:Row[]=docs.items.filter(x=>x.kind===kind).map(x=>({
    name:x.name,note:[x.note,x.revision,x.file].filter(Boolean).join(" · "),
    async read(){
      const doc=await invoke("projectDocs",{action:"preview",file:x.file},p.token)
      if(!doc.preview)throw Error("暂无预览。")
      return doc.preview
    }
  }))
  if(kind==="drawing"){
    const diagram=await invoke("schematic",{},p.token).catch(e=>{if(!rows.length)throw e})
    if(diagram?.pages.length)rows.unshift({
      name:diagram.chip+" · "+(diagram.revision||"当前硬件版"),note:diagram.pages.map(x=>x.name).join("、")+" · 引脚与网络摘要",
      read:async()=>({text:[...diagram.warnings,...diagram.rows.flatMap(r=>r.pads.map(a=>[a.page,a.part,a.pad,r.pin,a.function,a.net].join(" · ")))].join("\n")})
    })
  }
  return rows
}
export function PlusDialog({kind,close,attach,pick,open,capture}:Props){
  const dialog=useRef<HTMLDialogElement>(null),folder=useRef<HTMLInputElement>(null),upload=useRef<HTMLInputElement>(null)
  const p=useIDE(s=>s.p)
  const [files,list]=useState<File[]>([])
  const [selected,check]=useState<Set<File>>(new Set())
  const [windows,show]=useState<{name:string;id:string;process?:string;pid?:number;capturedAt?:string}[]>([])
  const [rows,setRows]=useState<Row[]>([])
  const [query,search]=useState("")
  const [error,fail]=useState("")
  const [preview,see]=useState<{name:string;text:string;warning?:string}>()
  const [busy,lock]=useState(false)
  const [picture,paint]=useState<{image:string;name:string}>()
  const material=kind!=="draw"&&kind!=="window"&&kind!=="keil"&&kind!=="files"
  async function run(work:()=>Promise<void>){
    lock(true);fail("")
    try{await work()}catch(e){fail(e instanceof Error?e.message:String(e))}finally{lock(false)}
  }
  useEffect(()=>{
    const el=dialog.current!
    el.showModal()
    folder.current?.setAttribute("webkitdirectory","")
    if(kind==="window")void run(async()=>show(await invoke("agentWindows",{})))
    if(kind==="keil")void run(async()=>show(await invoke("agentKeilWindows",{})))
    if(material)void run(async()=>setRows(await sources(kind,p)))
    return ()=>el.close()
  },[])
  function add(items:File[]){close();void attach(items)}
  const matches=(s:string)=>s.toLowerCase().includes(query.trim().toLowerCase())
  const empty=kind==="manual"?"暂无已收录的手册，可到资源中心同步公共目录。":kind==="logs"?"当前目标暂无编译和调试记录。":kind==="drawing"?"当前项目暂无可引用的原理图。":"当前项目暂无 Excel 地址表。"
  const tool=kind==="manual"?"resourceCenter":kind==="drawing"?"hardware":kind==="table"?"standard":"reports"
  return createPortal(<dialog ref={dialog} className={"pl-dialog"+(picture?" drawing":"")} aria-label={titles[kind]} onCancel={close} onKeyDown={e=>e.stopPropagation()}>
    <header><b>{picture?.name||titles[kind]}</b><button aria-label="关闭" onClick={close}><Glyph icon="close"/></button></header>
    {error&&<p role="alert">{error}</p>}
    {picture?<Sketch {...picture} done={file=>add([file])}/>:<>
      {kind==="files"&&<>
        <input ref={folder} aria-label="选择文件夹" type="file" hidden multiple onChange={e=>{
          list(Array.from(e.target.files||[]));check(new Set());search("");e.target.value=""
        }}/>
        <div className="pl-bar"><button onClick={()=>{pick();close()}}><Glyph icon="file"/>选择文件</button>
          <button onClick={()=>folder.current?.click()}><Glyph icon="folder"/>选择文件夹</button></div>
        <small>选择文件夹后，只会附加你勾选的文件。每条消息最多 12 个文件，合计 40 MiB。</small>
      </>}
      {kind==="window"&&<small>选择窗口后截取一次画面，可裁剪和标注。不会操作该窗口。</small>}
      {kind==="keil"&&<small>已核对 UV4.exe 窗口所属进程，请确认工程和目标。截图名称包含标题、进程号与时间，精确数值以驱动读数为准。</small>}
      {kind==="draw"&&<div className="pl-bar"><button onClick={()=>paint({name:"草图",image:""})}>新建空白画布</button>
        <input type="file" ref={upload} hidden accept="image/png,image/jpeg,image/webp" onChange={e=>{
          const file=e.target.files?.[0];if(!file)return
          if(file.size>20*1024*1024)return fail("图片不能超过 20 MiB。")
          const reader=new FileReader()
          reader.onload=()=>paint({name:file.name,image:String(reader.result)})
          reader.onerror=()=>fail("读取图片失败。")
          reader.readAsDataURL(file)
        }}/><button onClick={()=>upload.current?.click()}>标注本地图片</button></div>}
      {busy?<p>正在读取…</p>:preview?<><small>{preview.name} · 仅附加以下内容</small>
        {preview.warning&&<p>{preview.warning}</p>}
        <textarea rows={12} aria-label="引用内容" maxLength={120000} value={preview.text} onChange={e=>see({...preview,text:e.target.value})}/>
        <footer><button onClick={()=>see(undefined)}>返回选择</button>
        <button className="pl-primary" disabled={!preview.text.trim()} onClick={()=>add([new File([preview.name+"\n"+preview.text],preview.name.replace(/[\\/:*?"<>|]/g,"_").slice(0,130)+".txt")])}>添加到对话</button></footer></>:
      <>
        {!!(files.length+rows.length+windows.length)&&<input type="search" aria-label="筛选" placeholder="按名称筛选" value={query} onChange={e=>search(e.target.value)}/>}
        <div className="pl-list">
          {files.filter(f=>matches(f.webkitRelativePath)).map(f=><label key={f.webkitRelativePath}><input type="checkbox" checked={selected.has(f)} disabled={!selected.has(f)&&selected.size>=12} onChange={e=>{
            const s=new Set(selected);if(e.target.checked)s.add(f);else s.delete(f);check(s)
          }}/>{f.webkitRelativePath}</label>)}
          {windows.filter(w=>matches(w.name)).map(w=><button key={w.id} onClick={()=>{
            if(kind!=="window"&&kind!=="keil")return
            close()
            void capture({kind,id:w.id,title:w.name})
          }}><Glyph icon="computer"/>{w.name||"无标题窗口"}{w.process&&<small> · {w.process} · PID {w.pid}</small>}</button>)}
          {rows.filter(r=>matches(r.name+r.note)).map((r,i)=><button key={i} onClick={()=>run(async()=>{
            const result=await r.read()
            see({name:r.name+" · "+r.note,text:result.text.slice(0,120000),warning:result.text.length>120000?"仅引用前 12 万字":result.warning})
          })}><span>{r.name}<small>{r.note}</small></span></button>)}
        </div>
        {!!files.length&&<footer><small>已选 {selected.size} / {files.length}</small><button className="pl-primary" disabled={!selected.size} onClick={()=>add([...selected])}>添加所选文件</button></footer>}
        {material&&<footer><small>{rows.length?"选择一项预览，可删减后再附加。":empty}</small><button onClick={()=>{close();open(tool)}}>{kind==="manual"?"打开资源中心":kind==="logs"?"查看报告":kind==="drawing"?"打开硬件设计":"查看项目资料"}</button></footer>}
        {!busy&&!error&&(kind==="window"||kind==="keil")&&!windows.length&&<small>{kind==="keil"?"未找到可核验的 UV4.exe 窗口，请还原 Keil 窗口并检查权限。":"没有可截取的窗口，请先打开目标窗口。"}</small>}
      </>}
    </>}
  </dialog>,document.querySelector(".agent-workbench")||document.body)
}
