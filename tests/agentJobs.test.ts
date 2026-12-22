import { expect, it } from "vitest"
import { defaultOptions, type JobRound } from "../src/shared/agent"
import { runJobs, pauseJobs, jobSteps } from "../src/main/agentJobs"

function round(...needs:number[][]):JobRound {
  return {id:"a",steps:needs.map((deps,i)=>({question:"问题"+i,needs:deps,material:i===1,state:"waiting"}))}
}
function run(r:JobRound,fn:(prompt:string)=>Promise<string>,controller=new AbortController(),ms=5000) {
  return runJobs(r,controller.signal,()=>{},{
    cli:{run:({prompt})=>fn(prompt)},signal:controller.signal,emit(){},context:"资料甲",images:[],allowed:[],
    draft:{text:"目标",selections:[],attachments:[],refs:[],correct:false,options:defaultOptions},
    extensions:{skills:[],mcp:[]},history:[]
  },ms)
}
it("拒绝循环和重复依赖",()=>{
  const parse=(r:JobRound)=>jobSteps.safeParse(r.steps.map(({state,...s})=>s)).success
  expect(parse(round([],[0]))).toBe(true)
  expect(parse(round([1],[0]))).toBe(false)
  expect(parse(round([],[0,0]))).toBe(false)
})
it("最多两步并行，仅传指定资料和前置结论",async()=>{
  let count=0,peak=0
  const r=round([],[],[],[1])
  const calls:string[]=[]
  await run(r,async prompt=>{
    calls.push(prompt)
    peak=Math.max(++count,peak)
    await new Promise(resolve=>setTimeout(resolve,8))
    count--
    return "结果"+prompt.match(/问题(\d)/)![1]
  })
  expect(peak).toBe(2)
  expect(calls.filter(p=>p.includes("资料甲"))).toHaveLength(1)
  expect(calls[3]).toContain("结果1")
  expect(calls[3]).not.toMatch(/结果0|结果2|资料甲/)
})
it("拒绝操作，阻断所有下游，独立步骤不受影响",async()=>{
  const r=round([],[0],[1],[])
  await run(r,async p=>p.includes("问题0")?'{"action":"change"}':"成功")
  expect(r.steps.map(s=>s.state)).toEqual(["failed","blocked","blocked","done"])
})
it("超时后晚到回答无效",async()=>{
  const r=round([],[0])
  let done!:(s:string)=>void
  await run(r,()=>new Promise(resolve=>{done=resolve}),undefined,10)
  done("晚到")
  await new Promise(resolve=>setTimeout(resolve,5))
  expect(r.steps.map(s=>s.state)).toEqual(["timeout","blocked"])
  expect(r.steps[0].answer).toBeUndefined()
})
it("中断后手动继续保留已完成步骤，取消不再恢复",async()=>{
  const r=round([],[0],[1]),controller=new AbortController()
  await expect(run(r,async prompt=>{
    if (prompt.includes("问题1")) controller.abort()
    return "保留回答"
  },controller)).rejects.toThrow()
  pauseJobs(r,true)
  expect(r.steps.map(s=>s.state)).toEqual(["done","paused","paused"])
  const resumed=structuredClone(r)
  pauseJobs(r,false)
  expect(r.steps.map(s=>s.state)).toEqual(["done","cancelled","cancelled"])
  const calls:string[]=[]
  await run(resumed,async prompt=>{ calls.push(prompt);return "继续" })
  expect(calls).toHaveLength(2)
  expect(calls[0]).toContain("保留回答")
  expect(resumed.steps.every(s=>s.state==="done")).toBe(true)
})
