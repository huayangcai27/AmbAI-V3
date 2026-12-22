import {useEffect,useState} from "react"
import type {AgentTask,TaskGoal} from "../../shared/agent"
import {invoke} from "../store"
import {act,change,current,inform,update,useAgent,planEdits} from "./session"
import {Glyph} from "./ComposerIcon"
import "./planning.css"

export function showPlan(editGoal=false){
  update({panel:editGoal?"goal":"planning",maximized:false,dialog:""})
}
function discuss(){
  change({options:{...current().draft.options,review:true}})
  document.querySelector<HTMLTextAreaElement>('textarea[aria-label="输入任务"]')?.focus()
}

function Goals({goal,task}:{goal?:TaskGoal;task?:AgentTask}){
  const editing=useAgent(s=>s.panel==="goal")
  const [title,name]=useState(goal?.title||"")
  const [lines,edit]=useState(goal?.checks.map(x=>x.text).join("\n")||"")
  const [busy,lock]=useState(false)
  const rows=lines.split("\n").map(s=>s.trim()).filter(Boolean)
  async function save(next:TaskGoal){
    if(task?.plan&&planEdits.has(task.plan.revision))return inform("请先保存已编辑的计划书，再修改任务目标。")
    if(!task) change({goal:next})
    else {
      lock(true)
      try{
        const result=await invoke("agentGoal",{id:task.id,goal:next})
        if(current().task?.id!==task.id)return
        update({task:result})
      }catch(e){inform(e);return}finally{lock(false)}
    }
    showPlan()
  }
  if(editing)return <section>
    <h3>任务目标</h3>
    <label>想要达成什么？<input value={title} maxLength={240} placeholder="例如，消除温度采样毛刺" onChange={e=>name(e.target.value)}/></label>
    <label>完成条件 · 每行一项<textarea rows={6} value={lines} placeholder={"保留 500 ms 采样周期\n验证报警延迟"} onChange={e=>edit(e.target.value)}/></label>
    <p>只用于当前任务。勾选记录完成进度，不会自动运行程序。</p>
    <footer><button onClick={()=>showPlan()}>取消</button>
    <button className="pl-primary" disabled={busy||!title.trim()||!rows.length||rows.length>30||rows.some(x=>x.length>300)} onClick={()=>save({title:title.trim(),state:"active",checks:rows.map(text=>({text,done:goal?.checks.find(x=>x.text===text)?.done||false}))})}>保存目标</button></footer>
  </section>
  if(!goal)return <button onClick={()=>showPlan(true)}><Glyph icon="add"/> 设置任务目标</button>
  const count=goal.checks.filter(x=>x.done).length
  return <section>
    <header><b>{goal.state==="ended"?"已结束":goal.state==="paused"?"已暂停":"任务目标"}</b><span>{count} / {goal.checks.length}</span></header>
    <h3>{goal.title}</h3><progress value={count} max={goal.checks.length}/>
    {goal.checks.map((x,i)=><label className="pl-check" key={i}><input type="checkbox" disabled={busy||goal.state!=="active"} checked={x.done} onChange={()=>save({...goal,checks:goal.checks.map((c,j)=>i===j?{...c,done:!c.done}:c)})}/>{x.text}</label>)}
    <footer><button onClick={()=>showPlan(true)}>修改目标</button>
      {goal.state!=="ended"&&<><button disabled={busy} onClick={()=>save({...goal,state:goal.state==="active"?"paused":"active"})}>{goal.state==="active"?"暂停":"恢复"}</button>
      <button disabled={busy} onClick={()=>save({...goal,state:"ended"})}>结束目标</button></>}
    </footer>
  </section>
}
function Editor({task,plan}:{task:AgentTask;plan:NonNullable<AgentTask["plan"]>}){
  const [text,edit]=useState(planEdits.get(plan.revision)??plan.text)
  const [status,note]=useState("")
  const [busy,lock]=useState(false)
  const dirty=text.trim()!==plan.text
  const ready=plan.reviewed&&!dirty&&task.status==="waiting"&&!task.queued
  async function save(review=false){
    lock(true)
    try{
      const result=await invoke("agentPlan",{id:task.id,revision:plan.revision,text,review})
      if(current().task?.id===task.id){
        planEdits.delete(plan.revision)
        update({task:result})
        note(review?"正在评审…":"已保存到当前任务")
      }
    }catch(e){inform(e)}finally{lock(false)}
  }
  return <section className="pl-editor">
    <header><b>计划书</b><span>{task.status==="running"?"处理中":dirty?"有未保存的修改":ready?"已评审":"待补充或复查"}</span></header>
    <textarea aria-label="计划书" maxLength={16000} value={text} disabled={busy||task.status!=="waiting"} onChange={e=>{const value=e.target.value;edit(value);note("");if(value.trim()===plan.text)planEdits.delete(plan.revision);else planEdits.set(plan.revision,value)}}/>
    <small>{status || (dirty?"保存后复查修改内容，旧版本不可实施。":ready?(plan.edits?"按已授权的工程范围实施。":"本计划仅生成文字成果，不修改工程。"):"可在对话中补充要求，保存不会启动实施。")}</small>
    <footer><button disabled={dirty||busy} onClick={discuss}>继续讨论</button>
      <button disabled={busy||!text.trim()||task.status!=="waiting"} onClick={()=>save()}>保存计划</button>
      {ready?<button className="pl-primary" onClick={()=>act("approve")}>按计划实施</button>:
        <button className="pl-primary" disabled={!text.trim()||busy||task.status!=="waiting"} onClick={()=>save(true)}>保存并评审</button>}</footer>
  </section>
}
export function Planning(){
  const {task,draft,panel}=useAgent()
  const goal=task?.goal||draft.goal
  return <div className="pl-area">
    <Goals key={String(panel==="goal")} task={task} goal={goal}/>
    {panel!=="goal" && (task?.plan?<Editor key={task.plan.revision} task={task} plan={task.plan}/>:
      <section className="pl-intro"><Glyph icon="review" size={24}/><h3>{draft.options.review?"一起制定计划":"计划模式"}</h3>
        <p>说说你想解决的问题。A宝 会整理已定事项和验收方法，遇到关键选择再问你。</p>
        <button onClick={discuss}>{draft.options.review?"输入需求":"开始制定计划"}</button></section>)}
  </div>
}
export function PlanLink({task}:{task:AgentTask}){
  useEffect(()=>{if(task.status==="waiting"&&task.plan&&current().task?.id===task.id&&current().panel!=="goal")showPlan()},[task.id,task.status,task.plan?.revision])
  return task.plan?<button className="ac-primary" onClick={()=>showPlan()}>查看与编辑计划</button>:<button onClick={discuss}>继续讨论并重新评审</button>
}
