import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createHash } from "node:crypto"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as pause } from "node:timers/promises"
import { startDesktop } from "./desktop.mjs"
import { editor } from "./defuWindow.mjs"
import { buildFakeCli, writeFakeReply, fakeRequest } from "./agentCli-fixture.mjs"

const roots = process.argv.slice(2).map(f=>path.resolve(f))
assert.deepEqual(roots.map(f=>path.basename(f)),["4660","4545"],"需提供两个隔离构建副本")
function inventory(root) {
  const hash = createHash("sha256")
  for(const file of fs.readdirSync(root,{recursive:true}).sort()) {
    const full = path.join(root,file)
    const st = fs.lstatSync(full)
    assert.ok(st.isDirectory() || st.isFile())
    hash.update(file)
    if(st.isFile()) hash.update(fs.readFileSync(full))
  }
  return hash.digest("hex")
}
const hashes = roots.map(inventory)
const report = fs.mkdtempSync(path.resolve("out/test/composer-"))
const profile = path.join(report,"profile")
fs.mkdirSync(profile)
const exe = buildFakeCli(profile)
const db = new DatabaseSync(path.join(profile,"next.sqlite"))
db.exec("CREATE TABLE settings(k TEXT PRIMARY KEY, v TEXT NOT NULL)")
db.prepare("INSERT INTO settings VALUES(?,?)").run("tools",JSON.stringify({codex:exe}))
db.close()
let desktop = await startDesktop({mode:"agent",fixture:false,profile,report,appRoot:process.env.AMBAI_TEST_APP_ROOT})
let page = desktop.page
const call = (op,raw={},token="")=>page.evaluate(args=>window.ambai.call(...args),[op,raw,token])
let field=page.getByRole("textbox",{name:"输入任务"})
const click=name=>page.getByRole("button",{name,exact:true}).click()
const plus=async name=>{
  await click("添加附件")
  await page.locator(".ac-plus").getByRole("option").filter({hasText:name}).first().click()
}
async function open(root){
  await page.locator("[data-agent-action=projects]").click()
  await desktop.app.evaluate(({dialog},folder)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[folder]})},root)
  await page.locator(".pm-picker .pm-open").click()
  await page.locator(".aw-projects").getByText("打开文件夹",{exact:true}).click()

  await page.locator(".aw-projects").waitFor({state:"hidden"})
  await field.waitFor()
  const p=await call("open",{source:"restore"})
  assert.equal(p.root,root)
  return p
}
async function send(text){await field.fill(text);await field.press("Enter")}
async function plan(text){
  await page.waitForFunction(t=>document.querySelector(".pl-editor textarea")?.value===t,text,{timeout:16000})
}
const answer=(n,text,delay=0)=>writeFakeReply(exe,n,{action:"answer",plan:text,answer:"已评审",tool:""},{delay})
try{
  await desktop.ready()
  const a=await open(roots[0])
  console.log("4660",report)
  await click("添加附件")
  await page.locator(".ac-plus").waitFor()
  await desktop.screenshot("plus")
  await page.keyboard.press("Escape")
  await field.press("Control+u")
  await page.locator(".pl-dialog").waitFor()
  await page.locator('input[webkitdirectory]').setInputFiles(path.join(roots[0],"App/user"))
  await page.locator(".pl-list label").filter({hasText:"main.c"}).first().click()
  await click("添加所选文件")
  await page.locator(".ac-chip").first().waitFor()
  await page.locator(".ac-chip button").last().click()
  await plus("绘图");await click("新建空白画布")
  const canvas=page.locator(".pl-sheet canvas")
  await canvas.waitFor()
  const rect=await canvas.boundingBox()
  const draw=async()=>{await page.mouse.move(rect.x+20,rect.y+38);await page.mouse.down();await page.mouse.move(rect.x+218,rect.y+150,{steps:4});await page.mouse.up()}
  await click("箭头");await draw();await click("撤销");await click("方框");await draw();await click("裁剪");await draw()
  assert.ok(await canvas.evaluate(c=>c.width<1280))
  await click("添加到对话")
  await page.locator(".ac-chip img").waitFor()
  await page.locator(".ac-chip button").last().click()
  await desktop.app.evaluate(({BrowserWindow})=>{BrowserWindow.getAllWindows()[0].setTitle("AmbAI QA27 capture")})
  await plus("附加窗口")
  await page.locator(".pl-list button").filter({hasText:"AmbAI QA27 capture"}).click()
  await editor(desktop)
  await page.locator(".ac-chip img").waitFor()
  await page.locator(".ac-chip button").last().click()
  console.log("PASS folder, sketch, window snapshot")
  // 隔离缓存中只使用副本的 PDF，索引与记录模拟，不连接真实 SVN 或探针。
  const digest=x=>createHash("sha256").update(x).digest("hex")
  const library=path.join(profile,"public-library")
  const manual=fs.readdirSync(path.join(roots[0],"Docs/芯片手册")).find(x=>x.endsWith(".pdf"))
  const bytes=fs.readFileSync(path.join(roots[0],"Docs/芯片手册",manual)),key=digest(manual+"\0"+"1")
  fs.mkdirSync(path.join(library,key),{recursive:true})
  fs.writeFileSync(path.join(library,key,"content.bin"),bytes)
  const url=fs.readFileSync("services/library_svn.py","utf8").match(/LIBRARY = "([^"]+)"/)[1]
  fs.writeFileSync(path.join(library,"library.json"),JSON.stringify({url,revision:1,files:[{id:key,name:manual,revision:1,bytes:bytes.length}],cached:{[key]:digest(bytes)}}))
  const records=new DatabaseSync(path.join(profile,"next.sqlite"))
  records.prepare("INSERT INTO records VALUES(?,?,?,?,?)").run("qa27-debug",digest(a.uid+"\0"+a.root.toLowerCase()),a.active,"debug",JSON.stringify({
    id:"qa27-debug",time:new Date().toISOString(),root:a.root,target:a.active,device:"模拟",result:"exit",events:[{at:"01",message:"模拟调试日志"}],reason:"离线回放"
  }))
  records.close()
  for(const text of ["Excel","原理图","芯片与器件手册","编译与调试日志"]){
    await plus(text);await page.locator(".pl-dialog footer").waitFor({timeout:25000})
    console.log(text,await page.locator(".pl-list button").count(),await page.locator(".pl-dialog [role=alert]").allInnerTexts())
    if(text!=="原理图"){
      await page.locator(".pl-list button").first().click()
      await page.locator(".pl-dialog textarea").waitFor({timeout:15000})
      await click("添加到对话")
      await page.locator(".ac-chip button").last().click()
    } else {
      await page.getByText("当前项目暂无可引用的原理图。",{exact:true}).waitFor()
      await page.locator(".pl-dialog header button").click()
    }
  }
  fs.renameSync(path.join(library,"library.json"),path.join(library,"qa27-library.json"))
  await plus("目标")
  await page.locator(".pl-area input").fill("温度采样")
  await page.locator(".pl-area textarea").fill("保留周期\n验证延迟")
  await click("保存目标")
  await page.locator(".pl-check").first().click()
  await click("暂停");await click("恢复")
  await plus("计划")
  answer(1,"第一版方案")
  await send("请规划温度采样")
  await plan("第一版方案")
  assert.ok(fakeRequest(exe,1).input.includes("验证延迟"))
  const index=await call("agentIndex",{},a.token)
  const id=index.tasks[0].id
  const original=await call("agentTask",{id},a.token)
  await page.locator(".pl-editor textarea").fill("修改后的计划")
  await page.locator('[data-agent-action="new"]').click()
  await page.locator(".pl-editor").waitFor({state:"hidden"})
  await page.locator('[data-agent-task="'+id+'"]').click()
  await plan("修改后的计划")
  assert.equal(await page.locator(".pl-editor").getByRole("button",{name:"按计划实施"}).count(),0)
  console.log("PASS retained unsaved edits")
  await click("保存计划")
  await page.getByText("待补充或复查",{exact:true}).waitFor()
  await assert.rejects(call("agentAction",{id,action:"approve",ticket:original.plan.revision},a.token),/版本|评审/)
  answer(2,"第二版方案")
  await click("保存并评审")
  await plan("第二版方案")
  assert.ok(fakeRequest(exe,2).input.includes("修改后的计划"))
  answer(3,"第三版方案",1200);answer(4,"第四版方案")
  await send("按计划实施")
  await page.locator(".ac-stop").waitFor()
  await send("继续")
  await plan("第四版方案")
  assert.equal(fakeRequest(exe,5),undefined)
  await desktop.screenshot("review")
  assert.deepEqual(desktop.errors,[])
  await desktop.done()
  desktop=await startDesktop({mode:"agent",fixture:false,profile,report,appRoot:process.env.AMBAI_TEST_APP_ROOT})
  page=desktop.page;field=page.getByRole("textbox",{name:"输入任务"})
  await desktop.ready()
  const recovered=await call("agentTask",{id})
  assert.equal(recovered.status,"waiting")
  assert.equal(recovered.goal.checks[0].done,true)
  if(!await page.locator(".pl-editor").count())await page.locator('[data-agent-task="'+id+'"]').click()
  await plan("第四版方案")
  assert.equal(fakeRequest(exe,5),undefined)
  console.log("PASS restart")
  writeFakeReply(exe,5,"只读结果已完成")
  await page.locator(".pl-editor").getByRole("button",{name:"按计划实施"}).click()
  await page.getByText("只读结果已完成",{exact:true}).first().waitFor({timeout:15000})
  assert.equal(fakeRequest(exe,6),undefined)
  console.log("PASS goal, edit, review, stale version, queue, explicit approval")
  await open(roots[1])
  assert.equal(await page.locator(".pl-check").count(),0)
  await plus("计划")
  await field.waitFor()
  assert.equal(await page.locator(".pl-check").count(),0)
  await desktop.screenshot("4545")
  assert.deepEqual(desktop.errors,[])
  await plus("原理图")
  await page.locator(".pl-list button").first().click()
  await page.locator(".pl-dialog textarea").waitFor({timeout:15000})
  await page.locator(".pl-dialog header button").click()
  console.log("PASS 4545 isolation and drawing preview")
} catch(e){
  await desktop.screenshot("failure").catch(()=>{})
  console.error(report,(await page.locator("body").innerText()).slice(-440))
  throw e
} finally{
  await desktop.done()
  assert.deepEqual(roots.map(inventory),hashes)
}
