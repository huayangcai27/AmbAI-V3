import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { startDesktop, openTestFolder, returnAgentChat } from "./desktop.mjs"

// 只打开独立演示工程。状态查询只看驱动快照，不触发连接、编译或硬件命令。
const report=fs.mkdtempSync(path.resolve("out/test/workbench-"))
const profile=path.join(report,"profile")
const executablePath=process.argv[2] && path.resolve(process.argv[2])
const demo=path.join(profile,"examples","DualTarget")
fs.mkdirSync(demo,{recursive:true})
for(const name of ["demo.sct","Minimal.uvprojx","main.c"]) {
  fs.copyFileSync(path.resolve("samples/AC5",name),path.join(demo,name),fs.constants.COPYFILE_EXCL)
}
console.log(report)
const a=await startDesktop({report,profile,mode:"agent",executablePath})
const p=a.page
const bar=p.locator("[data-keil-bar=root]")
const field=p.locator(".ac-compose textarea")
const action=id=>bar.locator("[data-keil-action="+id+"]")
try {
  await a.ready()
  await p.locator("[data-agent-action=projects]").click()
  await openTestFolder(a)
  await returnAgentChat(p)
  if (await p.locator("[data-agent-action=composer-project]").isVisible()) {
    await p.locator("[data-agent-action=composer-project]").click()
    await p.locator('[data-agent-target][title="Minimal.uvprojx"]').first().click()
  }
  await bar.waitFor()
  await field.fill("保持项目草稿")
  await bar.getByText("未连接",{exact:true}).waitFor()
  assert.equal(await bar.locator("select").isDisabled(),true)
  await action("toggle").click()
  await bar.locator("[data-permission-mode=ask]").waitFor()
  assert.equal(await action("exit").isDisabled(),true)
  assert.equal(await action("build").isEnabled(),true)
  assert.equal(await action("flash").getAttribute("data-risk"),"hardware_write")
  assert.equal(await p.locator(".monaco-editor").count(),0)
  for(const width of [1920,1100]) {
    await a.app.evaluate(({BrowserWindow},w)=>BrowserWindow.getAllWindows()[0].setContentSize(w,w>1200?1080:760),width)
    await p.waitForFunction(w=>window.innerWidth===w,width)
    await p.waitForTimeout(250)
    const failures=await bar.evaluate(el=>{
      const bad=[]
      if(el.scrollWidth>el.clientWidth+2) bad.push("横向溢出")
      for(const b of el.querySelectorAll("button")) {
        const r=b.getBoundingClientRect()
        if(!b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))) bad.push(b.textContent)
      }
      return bad
    })
    assert.deepEqual(failures,[])
    await a.screenshot("keil-"+width)
    console.log("PASS toolbar",width)
  }
  await a.app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1920,1080))
  await bar.locator("[data-keil-panel=keilTree]").click()
  await p.locator("[data-panel=keil-tree]").getByText(/main\.c/).first().waitFor()
  for (const tab of ["build","debug","checkpoints"]) {
    await p.locator("[data-page-link="+tab+"]").click()
    await p.locator("[data-page="+tab+"]").waitFor()
    if(tab==="build") {
      await p.locator("[data-build-log=read-driver]").click()
      await p.locator("[data-build-log-result=failed]").getByText(/还没有构建日志/).waitFor()
    }
    if(tab==="checkpoints") await p.locator("[data-checkpoints=panel]").waitFor()
  }
  await returnAgentChat(p)
  await bar.waitFor()
  assert.equal(await field.inputValue(),"保持项目草稿")
  assert.deepEqual(a.errors,[])
  console.log("PASS scoped build log, project tree, debug and checkpoint navigation, draft preservation")
} catch(error) {
  await a.screenshot("failed")
  await a.describe()
  throw error
} finally {
  await a.done()
}
