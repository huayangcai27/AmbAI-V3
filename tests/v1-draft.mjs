import {startDesktop} from "./desktop.mjs"
import assert from "node:assert/strict"
import {DatabaseSync} from "node:sqlite"
import fs from "node:fs"
import path from "node:path"
const base=fs.realpathSync(process.argv[2])
for(const code of ["4660","4545"]){
 const project=path.join(base,code)
 assert.ok(fs.existsSync(project+".json")&&fs.realpathSync(project)===project)
 const profile=fs.mkdtempSync(path.join(base,"draft-"+code+"-"))
 const input=new DatabaseSync(path.join(base,"qa","next.sqlite"),{readOnly:true})
 const db=new DatabaseSync(path.join(profile,"next.sqlite"))
 db.exec("CREATE TABLE records(id TEXT PRIMARY KEY, project TEXT, target TEXT, kind TEXT, data TEXT)")
 const insert=db.prepare("INSERT INTO records VALUES(?,?,?,?,?)")
 for(const row of input.prepare("SELECT * FROM records WHERE kind='build' ORDER BY rowid").all()){
   if(JSON.parse(row.data).root===project)insert.run(row.id,row.project,row.target,row.kind,row.data)
 }
 db.close();input.close()
 const a=await startDesktop({fixture:false,project,profile,report:path.join(base,"draft"+code),language:code==="4660"?"en":"zh-CN"})
 const page=a.page
 try{
   await a.ready()
   const live=page.locator("[data-live-ac5]")
   await live.waitFor({timeout:12000})
   assert.equal(await live.innerText(),"AC5 · 0")
   await page.locator(".editor-host .view-lines").first().click({position:{x:55,y:35}})
   await page.keyboard.press("Control+Home")
   await page.keyboard.insertText("!")
   await live.filter({hasText:/AC5 · [1-9]/}).waitFor({timeout:9000})
   await page.locator(".squiggly-error").first().waitFor()
   await page.keyboard.press("Control+F2")
   await page.locator(".monaco-editor .mark").first().waitFor({timeout:2500})
   await page.locator(".squiggly-error").first().waitFor({timeout:1500})
   await page.keyboard.press("Control+F2")
   await page.locator(".monaco-editor .mark").first().waitFor({state:"hidden",timeout:2500})
   await page.keyboard.press("F9")
   await page.locator(".monaco-editor .bp").first().waitFor({timeout:2500})
   await page.locator(".squiggly-error").first().waitFor({timeout:1500})
   await a.screenshot("diagnostics")
   await page.keyboard.press("F9")
   await page.locator(".monaco-editor .bp").first().waitFor({state:"hidden",timeout:2500})
   await page.keyboard.press("Control+z")
   await page.locator(".filebar .selected").filter({hasText:"*"}).waitFor({state:"detached",timeout:2000})
   await live.filter({hasText:"AC5 · 0"}).waitFor({timeout:9000})
   assert.deepEqual(a.errors,[])
   console.log("PASS AC5 live temporary draft, bookmark, breakpoint and undo",code)
 }catch(e){await a.describe();await a.screenshot("error");console.error(e);process.exitCode=1}
 finally{await a.done()}
}