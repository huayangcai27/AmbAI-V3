import type { AgentTask, JobRound } from "../../shared/agent"
import "./job-plan.css"

const labels = {waiting:"待执行",running:"分析中",done:"已回答",failed:"失败",blocked:"前置失败，未执行",
  timeout:"已超时",cancelled:"已取消",paused:"等待继续"}
export function JobProgress({round,interactive=false}:{round:JobRound;interactive?:boolean}) {
  return <ol className="aj-progress" data-round={round.id}>
    {round.steps.map((s,i)=>{const stepTitle=round.automatic&&i===round.steps.length-1?"汇总结论与依据":s.question
      return <li key={i} data-step-state={s.state}>
      {interactive&&s.answer?<details><summary>{i+1}. {stepTitle}</summary><p>{s.answer}</p></details>:
        <span>{i+1}. {stepTitle}{s.needs.length>0 && <small>依赖 {s.needs.map(n=>n+1).join("、")}</small>}</span>}
      <b>{labels[s.state]}</b>
    </li>})}
  </ol>
}

// 只展示本轮已到达的阶段，模型写在方案里的动作不能充当完成凭据。
export function CurrentProgress({task}:{task:AgentTask}){
  const turn=task.messages.findLast(m=>m.role==="用户")
  if(!turn)return null
  const stages=turn.stages||[]
  const jobs=turn.jobs
  if(!jobs&&!stages.length)return null
  const state=task.status
  const label=state==="running"?"进行中":state==="waiting"?"待确认计划":state==="copy"?"待核对副本":
    state==="interrupted"?"已中断":state==="done"?"已完成":state==="stopped"?"已停止":"未完成"
  return <div className="aj-current" aria-label="本轮进度">
    <div><strong>本轮进度{jobs?.automatic&&" · "+jobs.steps.filter(s=>s.state==="done").length+" / "+jobs.steps.length}</strong><span role="status">{label}</span></div>
    {jobs?<JobProgress round={jobs} interactive/>:<ol className="aj-progress">
      {stages.map((step,i)=>{
        const past=i<stages.length-1
        const done=state==="done"||state==="waiting"||past
        return <li key={i} data-step-state={done?"done":state}>
          <span>{step}</span><b>{past?"已处理":done?"完成":label}</b>
        </li>
      })}
    </ol>}
  </div>
}
