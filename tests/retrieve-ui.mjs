import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createHash } from "node:crypto"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as pause } from "node:timers/promises"
import { startDesktop } from "./desktop.mjs"
import { buildFakeCli, fakeConversation } from "./agentCli-fixture.mjs"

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
const report = fs.mkdtempSync(path.resolve("out/test/retrieve-"))
const profile = path.join(report,"profile")
fs.mkdirSync(profile)
const exe = buildFakeCli(profile)
const cli = fakeConversation(exe)
const db = new DatabaseSync(path.join(profile,"next.sqlite"))
db.exec("CREATE TABLE settings(k TEXT PRIMARY KEY, v TEXT NOT NULL)")
db.prepare("INSERT INTO settings VALUES(?,?)").run("tools",JSON.stringify({codex:exe}))
db.close()
let desktop = await startDesktop({mode:"agent",fixture:false,profile,report,appRoot:process.env.AMBAI_TEST_APP_ROOT})
let page = desktop.page
const call = (op,raw={},token="")=>page.evaluate(args=>window.ambai.call(...args),[op,raw,token])
let field=page.getByRole("textbox",{name:"输入任务"})
const click=name=>page.getByRole("button",{name,exact:true}).click()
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

try{
  await desktop.ready()
  console.log(report)
  for(const [i,root] of roots.entries()){
    const p=await open(root)
    const code=path.basename(root)
    const query=i?"wdt_init":"bsp_clear_wdt"
    const ask=q=>call("agentRetrieve",{query:q},p.token)
    const info=await call("knowledge",{action:"inspect"},p.token)
    assert.equal(info.autoRead,true)
    assert.equal(info.grants.length,0)
    await call("knowledge",{action:"autoRead",enabled:false},p.token)
    assert.equal((await ask("main")).hits.length,0)
    const directories=info.directories.map(d=>d.directory).filter(d=>/^(App|Iap)(\/|$)/.test(d)&&(!d.includes("libraries")||process.env.AMBAI_SEARCH_ALL==="1")||i&&d.startsWith("Docs"))
    const view=await call("knowledge",{action:"grant",directory:".",directories,kinds:["code","office"],writes:false},p.token)
    for(const q of [query,"main","看门狗初始化",...(i?["波特率","SysData.Baud"]:[])]){
      const r=await ask(q)
      console.log(code,q,r.indexed,r.changed,r.elapsed,r.hits.slice(0,3).map(x=>x.file+":"+x.line+" "+x.kind).join(", "),r.warnings.join(" ").slice(0,120))
      if(q===query){
        assert.ok(r.hits.some(x=>x.kind==="函数定义"&&x.line===(i?177:164)))
        assert.ok(r.hits.some(x=>x.kind==="调用候选"&&x.file==="App/user/main.c"))
      }else assert.equal(r.changed,0)
      assert.ok(r.hits.length)
      assert.ok(r.hits.every(h=>!h.file.startsWith("Iap/")))
      if(q==="看门狗初始化")assert.ok(r.hits.slice(0,1).some(x=>x.kind==="函数定义"&&x.line===(i?177:145)))
      if(q==="SysData.Baud")assert.ok(r.hits.some(x=>x.line===321&&x.kind==="赋值候选"))
      if(q==="波特率")assert.ok(r.hits.some(x=>x.file.endsWith(".xlsx")&&x.place?.includes("工作表")))
    }
    await field.press("Control+Shift+f")
    const box=page.getByRole("searchbox",{name:"工程检索词"})
    await box.fill(query)
    await box.press("Enter")
    const panel=page.locator(".pf")
    await panel.locator(".pf-row button").first().click({timeout:15000})
    await panel.locator(".pf-preview [data-hit=true]").first().waitFor()
    await desktop.screenshot(code)
    await box.fill("GPIO")
    await panel.getByRole("button",{name:"引脚与网络",exact:true}).click()
    await panel.locator(".pf-row button, .pf [role=alert], .pf p").first().waitFor({timeout:15000})
    assert.equal(await panel.locator("[role=alert]").count(),0)
    assert.ok(await panel.locator(".pf-row").count())
    console.log(code,"source pin rows",await panel.locator(".pf-row").count())
    await box.fill(query)
    await panel.getByRole("button",{name:"工程",exact:true}).click()
    await panel.locator(".pf-row button").first().click({timeout:15000})
    await panel.locator(".pf-preview [data-hit=true]").first().waitFor()
    await click("引用当前选段")
    await page.locator(".ac-chip").first().waitFor()
    const reply="已核对当前检索选段"+code
    const question="请只读解释 "+query+" 的用途"
    const reception=cli.decision("context",query)
    const execution=cli.reply(reply)
    await send(question)
    assert.equal((await reception()).request,question)
    await page.getByText(reply,{exact:true}).first().waitFor({timeout:18000})
    const request=await execution()
    assert.ok(request.includes("void "+query+"("))
    assert.ok(!request.includes("Iap/user/main.c"))
    const history=await call("agentRetrieve",{query,history:true},p.token)
    assert.ok(history.hits.some(x=>x.task))
    await call("knowledge",{action:"revoke",id:view.grants[0].id},p.token)
    assert.equal((await ask(query)).hits.length,0)
    console.log("PASS",code,"selection, context, history, revoke")
  }
  assert.deepEqual(desktop.errors,[])
} catch(e){
  await desktop.screenshot("failure").catch(()=>{})
  throw e
} finally{
  await desktop.done()
  assert.deepEqual(roots.map(inventory),hashes)
}
