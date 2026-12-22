import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import type { Finding } from "../../shared/product"
import type { IssueEvidence } from "../../shared/agent"
import { invoke, useIDE } from "../store"
import { askAgent, useAgent } from "./session"
import { Glyph } from "./ComposerIcon"
import "./ask-finding.css"

export function AskFinding({item,overview}:{item:Finding;overview?:boolean}) {
  const name=useAgent(s=>s.assistantName)
  const token = useIDE(s=>s.p?.token)
  const [preview,setPreview] = useState<{token:string; item:Finding; evidence?:IssueEvidence; error?:string}>()
  const dialog = useRef<HTMLDialogElement>(null)
  const open = !!preview && preview.token===token && preview.item===item
  useEffect(()=>{
    if(open) dialog.current?.showModal()
  },[open])
  function fill(evidence?:IssueEvidence) {
    setPreview(undefined)
    askAgent(item.message,[item.path,item.action].filter(Boolean).join("\n"),evidence)
  }
  async function ask() {
    if(!token || !["partition","version"].includes(item.category)) return fill()
    const pending={token,item}
    setPreview(pending)
    try {
      const evidence=await invoke("agentEvidence",item,token)
      setPreview(prev=>prev===pending ? {...pending,evidence} : prev)
    } catch(e) {
      setPreview(prev=>prev===pending ? {...pending,error:String(e).replace(/^.*?'next:command': (Error: )?/,"")} : prev)
    }
  }
  return <>
    <button className={overview?"po-ask":undefined} onClick={ask}>
      {overview && <Glyph icon="sideChat" size={18}/>}问 {name}
    </button>
    {open && createPortal(<dialog className="issue-preview" ref={dialog} aria-label="工程核对摘要" onCancel={()=>setPreview(undefined)}>
      <header><strong>工程核对摘要</strong><span>本机预览</span>
        <button aria-label="关闭预览" onClick={()=>setPreview(undefined)}>×</button></header>
      <h3>{item.message}</h3>
      <pre>{preview.error || preview.evidence?.text || "正在核对工程文件…"}</pre>
      <p>附带摘要后，本轮只读。点击发送时会重新核对文件，产物原文不会发送。手动添加的引用和附件仍随问题发送。</p>
      <footer><button onClick={()=>fill()}>仅填入问题</button>
        <button disabled={!preview.evidence} onClick={()=>fill(preview.evidence)}>附带摘要，填入对话</button></footer>
    </dialog>,document.body)}
  </>
}
