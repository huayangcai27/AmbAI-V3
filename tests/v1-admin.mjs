import {_electron} from "playwright"
import assert from "node:assert/strict"
import path from "node:path"
import fs from "node:fs"
const folder=fs.realpathSync(process.argv[2])
for(const code of ["4545","4660"])assert.ok(fs.existsSync(path.join(folder,code+".json")))
const sandbox=fs.mkdtempSync(path.join(folder,"panel-"))
const entry=path.join(sandbox,"test.cjs")
fs.writeFileSync(entry,`const {app,BrowserWindow}=require("electron")
app.whenReady().then(()=>{global.panel=new BrowserWindow({show:false,width:1920,height:1080,useContentSize:true});global.panel.loadURL("about:blank")
setTimeout(()=>app.quit(),30000).unref()})`)
const env={...process.env}
delete env.ELECTRON_RUN_AS_NODE
const browser=await _electron.launch({executablePath:path.resolve("runtime/electron.exe"),args:["--user-data-dir="+sandbox,entry],env})
try{
  const page=await browser.firstWindow({timeout:8000})
  await browser.evaluate(()=>global.panel.setContentSize(1920,1080))
  for(const role of ["admin","maintenance","reviewer"]){
    await page.unrouteAll()
    page.setDefaultTimeout(5000)
    const ticket={id:"test",kind:role==="reviewer"?"公共资源审核":"功能建议",module:"测试",version:"QA",status:"已受理",
      attached:true,title:"4545 与 4660 回放",body:"新增回放对比",reply:"已记录",revision:1,created:"2026-12-18"}
    if(role==="reviewer")Object.assign(ticket,{submission:{author:"测试",scope:"4660",verification:"回放",category:"验证经验"},duplicates:0,writable:true})
    await page.route("**/*",route=>{
      const url=new URL(route.request().url())
      if(url.origin!=="https://offline.invalid")return route.abort()
      if(url.pathname==="/admin/test/share"){
        assert.deepEqual(route.request().postDataJSON(),{revision:1})
        Object.assign(ticket,{publishing:1,svn:2,status:"已共享"})
        return route.fulfill({json:{svn:2}})
      }
      if(url.pathname==="/admin")return route.fulfill({json:{tickets:[ticket],role,history:[]}})
      if(url.pathname==="/admin/test/attachments")return route.fulfill({json:{diagnostics:"<b>本地日志</b>",screenshot:"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="}})
      if(url.pathname==="/admin/test/reviews")return route.fulfill({json:[{...ticket,updated:ticket.created}]})
      const file={"/":"index.html","/panel.css":"panel.css","/panel.js":"panel.js"}[url.pathname]
      return file?route.fulfill({path:path.resolve("admin",file)}):route.abort()
    })
    await page.goto("https://offline.invalid/")
    await page.locator("#key").fill("offline")
    await page.locator("#login button").click()
    await page.locator("#reviews").getByText(/已记录/).waitFor()
    await page.locator("#attachments button").click()
    assert.equal(await page.locator("#attachments pre").innerText(),"<b>本地日志</b>")
    await page.locator("#attachments img").evaluate(img=>img.decode())
    assert.equal(await page.locator("#channels").isVisible(),role!=="reviewer")
    assert.equal(await page.locator("#identity").innerText(),{admin:"超级管理员",maintenance:"维护人员",reviewer:"资源审核人员"}[role])
    assert.deepEqual(await page.evaluate(()=>[innerWidth,innerHeight,document.documentElement.scrollWidth]),[1920,1080,1920])
    assert.equal(await page.locator("#reviews p").count(),1)
    assert.equal(await page.locator("#share").isVisible(),role==="reviewer")
    if(role==="reviewer"){
      page.once("dialog",dialog=>dialog.accept())
      await page.locator("#share").click()
      await page.getByText(/已共享 r2/).waitFor()
      assert.ok(await page.locator("#review").isHidden())
    }
    await page.goto("about:blank")
    console.log("PASS maintenance panel",role)
  }
}finally{await browser.close()}