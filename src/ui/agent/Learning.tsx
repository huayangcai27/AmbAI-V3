import { useEffect, useState } from "react"
import { invoke } from "../store"
import type { LearningRequest, LearningView, LearningBatch } from "../../shared/learning"
import type { Account } from "../../shared/account"
import {openSettings} from "./session"

type Selection={batch?:string;report?:{id:string;summary:string}}
let opening:Selection|undefined
export function openLearningBatch(batch?:string){
  opening={batch}
  openSettings("learning")
}
export function stageVerification(id:string,summary:string){
  opening={report:{id,summary:"验证记录 "+id+"\n"+summary+"\n请仅根据该次证据提炼可复查的检查方法，区分软件和实物验证，不推广未经验证的结论。"}}
  openSettings("learning")
}

function Candidate({b,refresh}:{b:LearningBatch;refresh:(op:LearningRequest)=>Promise<void>}){
  const [title,name]=useState("个人学习笔记"),[text,edit]=useState(b.result)
  const [busy,lock]=useState(false),[error,warn]=useState("")
  async function adopt(){
    lock(true)
    try{
      await invoke("agentMemory",{action:"save",title,text,batch:b.id})
      await refresh({action:"read"})
    }catch(e){warn(String(e))}finally{lock(false)}
  }
  return <article>
    <h2>审阅候选经验</h2>
    <p>{new Date(b.completed).toLocaleString()} · {b.model} · {b.id.slice(0,8)} {b.reportId&&"· 验证记录 "+b.reportId}</p>
    <details><summary>查看本批材料和原始建议</summary>
      <p style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{b.material}</p>
      <p style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{b.result}</p></details>
    {b.adopted?<p role="status">已加入个人记忆，可在记忆管理中查看或忘记。清除学习材料不会删除已采纳的记忆。</p>:
      b.dismissed?<button onClick={()=>void refresh({action:"review",id:b.id,dismiss:false})}>重新审阅</button>:<>
    <p>请核对内容，仅将可跨项目复用的部分加入个人记忆。</p>
    <fieldset disabled={busy}>
      <input aria-label="记忆标题" maxLength={60} value={title} onChange={e=>name(e.target.value)}/>
      <textarea aria-label="待采纳经验" value={text} onChange={e=>edit(e.target.value)}/>
      <div><button disabled={!title.trim()||!text.trim()||text.length>1200} onClick={()=>void adopt()}>采纳到个人记忆</button>
        <button onClick={()=>void refresh({action:"review",id:b.id,dismiss:true})}>不采纳</button>
        <span>{text.length} / 1200</span></div>
    </fieldset>
    {error&&<p role="alert">{error}</p>}
    </>}
  </article>
}

export function LearningSettings(){
  const [target,setTarget]=useState(()=>opening)
  const [batch,select]=useState(target?.batch)
  const [account,setAccount]=useState<Account>()
  const [url,setUrl]=useState(""),[key,setKey]=useState(""),[modelId,choose]=useState("")
  const [retry,retryLogin]=useState(false)
  const [s,show]=useState<LearningView>()
  const [busy,lock]=useState(false)
  const [error,warn]=useState("")
  async function call(op:LearningRequest){
    lock(true);warn("")
    try{
      show(await invoke("agentLearning",op))
      if(op.action==="clear"){setTarget(undefined);select(undefined)}
    }catch(e){warn(String(e))}finally{lock(false)}
  }
  async function accountAction(action:"logout"|"external"|"refresh"|"read"){
    lock(true);warn("")
    try{
      const state=await invoke("agentLearningAccount",action==="external"?
        {action,baseUrl:url,apiKey:key,model:modelId.trim()||undefined}:{action})
      setAccount(state.account);retryLogin(state.retry)
      warn(state.notice)
    }catch(e){warn(String(e))}
    finally{
      setKey("")
      try{show(await invoke("agentLearning",{action:"read"}))}catch(e){warn(String(e))}
      lock(false)
    }
  }
  useEffect(()=>{opening=undefined;void accountAction("read")},[])
  if(!s)return <p>{error || "正在读取学习计划…"}</p>
  const {enabled,start,end,model,daily,monthly,material,dailyCents,monthlyCents,estimateCents}=s
  const now=new Date()
  const month=now.getFullYear()+"-"+String(now.getMonth()+1).padStart(2,"0")
  const count=s.attempts.filter(day=>day.startsWith(month)).length
  const reserved=Object.entries(s.reserved).reduce((sum,[day,value])=>sum+(day.startsWith(month)?value:0),0)
  const usage=s.usage?.month===month?s.usage:undefined
  const patch=(v:Partial<LearningView>)=>show({...s,...v})
  const history=s.batches||[]
  const selected=batch?history.find(b=>b.id===batch):history[0]
  const report=target?.report
  const known=report&&history.find(b=>b.reportId===report.id)
  async function review(op:LearningRequest){
    try{
      const v=await invoke("agentLearning",op)
      show(old=>old&&({...old,batches:v.batches}))
    }catch(e){warn(String(e))}
  }
  return <div className="dream">
    {report&&<article>
      <h2>从验证记录提取学习候选</h2>
      <p style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{report.summary}</p>
      {known?<button onClick={()=>select(known.id)}>已整理，查看原批次</button>:
        <button disabled={busy||s.reportId===report.id} onClick={()=>patch({enabled:false,material:report.summary,reportId:report.id})}>填入计划草稿</button>}
      <p>填入会替换页面中的材料草稿。核实后保存并启用，才会按计划发送给个人 API。</p>
    </article>}
    {!!history.length&&<label>学习批次<select value={selected?.id||""} onChange={e=>select(e.target.value)}>
      {!selected&&<option value="">原批次已清除</option>}
      {history.map(b=><option key={b.id} value={b.id}>{new Date(b.completed).toLocaleString()} · {b.adopted?"已采纳":b.dismissed?"未采纳":"待审阅"} · {b.id.slice(0,8)}</option>)}
    </select></label>}
    {selected?<Candidate key={selected.id} b={selected} refresh={review}/>:batch&&<p>原批次已清除。</p>}
    <h2>学习专用个人 API</h2>
    <p>独立于聊天账号。退出此处账号会暂停学习，重新登录后需手动启用。</p>
    <fieldset disabled={busy}>
      {account||retry?<div>
        <p>{account?.baseUrl||"上次登录暂不可用"}</p>
        <button onClick={()=>void accountAction("refresh")}>重新连接</button>
        <button onClick={()=>void accountAction("logout")}>退出学习账号</button>
      </div>:<>
        <label>接口地址<input type="url" placeholder="https://…/v1" value={url} onChange={e=>setUrl(e.target.value)}/></label>
        <label>密钥<input type="password" autoComplete="off" value={key} onChange={e=>setKey(e.target.value)}/></label>
        <label>指定模型<input placeholder="可选" value={modelId} onChange={e=>choose(e.target.value)}/></label>
        <div><button disabled={!url.trim()||!key.trim()} onClick={()=>void accountAction("external")}>验证并保存</button></div>
      </>}
    </fieldset>
    <h2>定时计划</h2>
    <p>仅用个人 API。电脑空闲 5 分钟后按本地时间运行，AmbAI 关闭时暂停。只整理下方材料，结果留在此处供你审阅。</p>
    <fieldset disabled={busy}>
      <label><input type="checkbox" checked={enabled} onChange={e=>patch({enabled:e.target.checked})}/> 启用定时学习</label>
      <label>个人模型<select value={model} onChange={e=>patch({model:e.target.value})}>
        <option value="">选择模型</option>{account?.external && account.models.map(m=><option key={m}>{m}</option>)}
        {model && (!account?.external || !account.models.includes(model)) && <option value={model}>{model}（不可用）</option>}
      </select></label>
      <label>开始时间<input type="time" value={start} onChange={e=>patch({start:e.target.value})}/></label>
      <label>结束时间<input type="time" value={end} onChange={e=>patch({end:e.target.value})}/></label>
      <label>每日调用上限<input type="number" min="1" max="1000" value={daily} onChange={e=>patch({daily:Number(e.target.value)})}/></label>
      <label>每月调用上限<input type="number" min="1" max="31000" value={monthly} onChange={e=>patch({monthly:Number(e.target.value)})}/></label>
      <label>单次预计费用（分）<input type="number" min="0" step="1" value={estimateCents} onChange={e=>patch({estimateCents:Number(e.target.value)})}/></label>
      <label>每日预算（分）<input type="number" min="1" step="1" value={dailyCents} onChange={e=>patch({dailyCents:Number(e.target.value)})}/></label>
      <label>每月预算（分）<input type="number" min="1" step="1" value={monthlyCents} onChange={e=>patch({monthlyCents:Number(e.target.value)})}/></label>
      <small>按单次估价预扣，失败也计入。未填写估价时暂停。实际扣费以服务商账单为准，可能超过估算。</small>
      <textarea aria-label="学习材料" maxLength={12000} value={material} onChange={e=>patch({material:e.target.value})} placeholder="粘贴希望整理的个人经验或资料。保存启用后会发送给所选个人模型。"/>
      {s.reportId&&<p>来源验证记录 {s.reportId} <button onClick={()=>patch({reportId:undefined,material:""})}>换用其他材料</button></p>}
      <div><button onClick={()=>void call({action:"save",plan:{enabled,start,end,model,daily,monthly,material,dailyCents,monthlyCents,estimateCents,reportId:s.reportId}})}>保存计划</button>
      <button onClick={()=>void call({action:"read"})}>刷新状态</button>
      <button onClick={()=>{if(window.confirm("停止学习，清除本页材料和候选结果？"))void call({action:"clear"})}}>清除材料</button></div>
    </fieldset>
    {!account?.external && <p>当前没有连接个人 API。后台学习不会使用公司模型。</p>}
    <h2>本月学习用量</h2>
    <p>已尝试 {count} 次　预计占用 {reserved} 分　未返回用量 {count-(usage?.reported||0)} 次</p>
    {!!usage?.reported&&<p>已返回的 Token　输入 {usage.input}　其中缓存 {usage.cached??"未完整返回"}　输出 {usage.output}</p>}
    <p role="status">{s.status}　{(s.completed && new Date(s.completed).toLocaleString())||""}</p>
    {error&&<p role="alert">{error}</p>}
  </div>
}
