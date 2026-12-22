import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import {execFileSync,spawn} from "node:child_process"
import {once} from "node:events"
import {DatabaseSync} from "node:sqlite"
import { startDesktop } from "./desktop.mjs"
import { editor,verifyNative } from "./defuWindow.mjs"

fs.mkdirSync("out/test",{recursive:true})
const report = fs.mkdtempSync(path.resolve("out/test/defusnap-"))
const executablePath = process.argv[2] && path.resolve(process.argv[2])
const appRoot=process.env.AMBAI_SNAP_TEST_ROOT || process.cwd()
const synthetic=path.join(report,"UV4.exe")
const profile=path.join(report,"profile")
fs.mkdirSync(profile)
const db=new DatabaseSync(path.join(profile,"next.sqlite"))
db.exec("CREATE TABLE settings(k TEXT PRIMARY KEY,v TEXT NOT NULL)")
db.prepare("INSERT INTO settings VALUES(?,?)").run("tools",JSON.stringify({uv4:synthetic,jlink:""}))
db.close()
const a = await startDesktop({report,mode:"agent",fixture:false,executablePath,appRoot})
let fake
const {page,app} = a
const field = page.locator(".ac-compose textarea")
const chip = page.locator(".ac-chip")
const attached = () => fs.readdirSync(a.data,{recursive:true}).filter(f => /attachments[\\/][^\\/]+\.png$/i.test(f))
const select = async (name) => {
  await page.getByRole("button",{name:"添加附件",exact:true}).click()
  await page.locator(".ac-plus").getByRole("option").filter({hasText:name}).first().click()
  await page.locator(".pl-list button").filter({hasText:"UV4.exe"}).click()
}
const restored = async () => {
  await page.locator(".ac-chips [role=status]").waitFor({state:"hidden"})
  assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isVisible()),true)
  assert.equal(await field.inputValue(),"本地测试草稿")
}
try {
  console.log(report)
  await a.ready()
  assert.equal(await app.evaluate(({app}) => app.getPath("userData")),path.join(a.data,"electron"))
  const root = await app.evaluate(({app}) => app.getAppPath())
  verifyNative(path.join(root,"out","DefuSnap","AmbAI.Capture.exe"),report)
  // 测试不枚举或截取用户窗口。仅替代像素来源，主进程、原生编辑器、回传与附件校验均使用实际实现。
  execFileSync(path.join(process.env.WINDIR,"Microsoft.NET/Framework64/v4.0.30319/csc.exe"),
    ["/nologo","/codepage:65001","/target:winexe","/out:"+synthetic,path.resolve("tests/SyntheticWindow.cs")],{windowsHide:true})
  fake=spawn(synthetic,[],{cwd:report,windowsHide:true,stdio:"pipe"})
  const [handle]=await once(fake.stdout,"data",{signal:AbortSignal.timeout(10000)})
  assert.match(String(handle).trim(),/^[1-9]\d+$/)
  await app.evaluate(({desktopCapturer,nativeImage},hwnd) => {
    const thumbnail = nativeImage.createFromBitmap(Buffer.alloc(800*420*4,255),{width:800,height:420})
    desktopCapturer.getSources = async () => [
      {id:"window:"+hwnd+":0",name:"UV4.exe - QA49",thumbnail},
      {id:"window:0:0",name:"Keil - 仅标题",thumbnail},
      {id:"window:482:0",name:"普通测试窗口",thumbnail}
    ]
  },String(handle).trim())
  await field.fill("本地测试草稿")
  await select("附加窗口")
  await editor(a,"cancel")
  await restored()
  assert.equal(await chip.count(),0)
  assert.equal(attached().length,0)
  console.log("PASS cancel, no attachment, restore window and draft")
  for (const [name,pattern] of [["附加窗口",/^截图-/],["Keil 窗口截图",new RegExp("^Keil-UV4\\.exe - QA49-.*-PID"+fake.pid+"\\.png$")]]) {
    await select(name)
    await editor(a,name === "附加窗口" ? "mark" : "confirm")
    await chip.locator("img").waitFor()
    assert.match(await chip.getAttribute("title"),pattern)
    await restored()
    if (name==="附加窗口") {
      for (const action of ["cancel","confirm"]) {
        await chip.locator("img").click()
        await page.getByRole("button",{name:"继续编辑原图"}).click()
        await editor(a,action)
        await restored()
        assert.equal(await chip.count(),1)
        assert.equal(attached().length,action==="cancel"?1:2)
      }
      console.log("PASS re-edit original, cancel preserves draft, replace in place")
    }
    await chip.locator("button").last().click()
    console.log("PASS",name,"native editor and confirmed PNG")
  }
  assert.equal(attached().length,3)
  let marked = 0
  for (const file of attached()) {
    const bytes = fs.readFileSync(path.join(a.data,file))
    assert.deepEqual([bytes.readUInt32BE(16),bytes.readUInt32BE(20)],[800,420])
    const pixels = await app.evaluate(({nativeImage},file) => {
      const data = nativeImage.createFromPath(file).toBitmap()
      let mask = 0, ink = 0
      for(let i=0;i<data.length;i+=4) {
        if (!data[i] && !data[i+1] && !data[i+2]) mask++
        else if (data[i] !== data[i+2]) ink++
      }
      return {mask,ink}
    }, path.join(a.data,file))
    if (pixels.mask>100 && pixels.ink>20) {
      marked++
      fs.writeFileSync(path.join(report,"qa49-synthetic.png"),bytes)
    }
  }
  assert.equal(marked,2)
  console.log("PASS flattened arrow and opaque mask pixels")
  await select("附加窗口")
  await editor(a,"ready")
  await page.locator("[data-agent-action=new]").evaluate(node => node.click())
  await page.waitForFunction(() => document.querySelector(".ac-compose textarea")?.value === "")
  await editor(a)
  await page.waitForTimeout(500)
  assert.equal(await chip.count(),0)
  assert.equal(attached().length,3)
  console.log("PASS late result discarded after changing task")
  assert.deepEqual(a.errors,[])
} catch (error) {
  await a.describe()
  throw error
} finally {
  fake?.kill()
  await a.done()
}
