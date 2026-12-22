import assert from "node:assert/strict"
import path from "node:path"
import fs from "node:fs"
import {startDesktop,openTestFolder,returnAgentChat} from "./desktop.mjs"
fs.mkdirSync("out/test",{recursive:true})
const report=fs.mkdtempSync(path.resolve("out/test/center49-"))
const profile=path.join(report,"profile")
const demo=path.join(profile,"examples","DualTarget")
fs.mkdirSync(demo,{recursive:true})
for(const name of ["demo.sct","Minimal.uvprojx","main.c"])fs.copyFileSync(path.resolve("samples/AC5",name),path.join(demo,name))
const executablePath=process.argv[2]&&path.resolve(process.argv[2])
console.log(report)
const a=await startDesktop({report,profile,executablePath,mode:"agent",offlineProbe:true})
const page=a.page
try{
  await a.ready()
  await page.locator("[data-agent-action=projects]").click()
  await openTestFolder(a)
  await returnAgentChat(page)
  if(await page.locator("[data-agent-action=composer-project]").isVisible()){
    await page.locator("[data-agent-action=composer-project]").click()
    await page.locator('[data-agent-target][title="Minimal.uvprojx"]').first().click()
  }
  await page.locator("[data-keil-bar=root]").waitFor()
  const token=await page.evaluate(async()=>(await window.ambai.call("open",{source:"restore"},"")).token)
  const ticket=await page.evaluate(token=>window.ambai.call("agentSend",{text:"/mdk_guide keil_build",correct:false,
    options:{model:"",effort:"",review:false,isolated:false},refs:[],selections:[],attachments:[]},token),token)
  const runtime=raw=>page.evaluate(({token,raw})=>window.ambai.call("agentRuntime",raw,token),{token,raw})
  let task
  for(let n=0;n<80;n++){
    const state=await runtime({action:"status"})
    assert.equal(state.online,true,state.message)
    task=state.tasks.find(x=>x.taskId===ticket.id)
    if(task&&task.status!=="running")break
    await page.waitForTimeout(125)
  }
  assert.equal(task?.status,"completed",JSON.stringify(task)?.slice(0,400))
  const id=task.taskId
  const detail=await runtime({action:"check",id})
  assert(detail.tools.includes("keil_build"))
  assert(detail.task.operations.some(o=>o.tool==="agent.conclusion"))
  const op=detail.task.operations.at(-1)
  const proof=await runtime({action:"evidence",id,operation:op.operationId})
  assert.match(proof.text,/keil_build/)
  await page.locator("[data-task-center=open]").first().click()
  const center=page.locator("dialog.tc-window[open]")
  await center.locator("nav button").first().click()
  await center.getByText("结论与依据",{exact:true}).waitFor()
  await center.getByText("核对现场",{exact:true}).click()
  await center.getByText(/驱动声明/).waitFor({timeout:10000})
  await a.screenshot("center")
  await center.getByText("查看依据",{exact:true}).last().click()
  await center.locator(".tc-proof pre").waitFor()
  assert.match(await center.locator(".tc-proof pre").textContent(),/keil_build/)
  await a.screenshot("evidence")
  const dest=path.join(report,"report.md")
  const restore=await a.app.evaluateHandle(({dialog},dest)=>{
    const original=dialog.showSaveDialog
    dialog.showSaveDialog=async()=>({canceled:false,filePath:dest})
    return ()=>{dialog.showSaveDialog=original}
  },dest)
  await center.getByText("导出报告",{exact:true}).click()
  for(let i=0;i<40&&!fs.existsSync(dest);i++)await page.waitForTimeout(100)
  await restore.evaluate(f=>f())
  assert.match(fs.readFileSync(dest,"utf8"),/keil_build/)
  assert.deepEqual(a.errors,[])
  console.log("PASS real Agent request, Rust dispatch, driver discovery, task center, sealed evidence, report")
}catch(e){await a.screenshot("failed");await a.describe();throw e}
finally{await a.done()}
