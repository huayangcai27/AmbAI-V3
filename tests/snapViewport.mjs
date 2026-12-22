import {execFileSync} from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import {pathToFileURL} from "node:url"
import {chromium,_electron} from "playwright"

const directory=path.resolve("out/test")
fs.mkdirSync(directory,{recursive:true})
const dir=fs.mkdtempSync(path.join(directory,"snap-viewport-"))
const test=path.join(dir,"SnapViewport.exe")
const engine=path.resolve("out/DefuSnap/AmbAI.Capture.exe")
const run=(...args)=>execFileSync(test,[engine,...args],{windowsHide:true,stdio:"inherit",timeout:20000})
execFileSync(path.join(process.env.WINDIR,"Microsoft.NET/Framework64/v4.0.30319/csc.exe"),
  ["/nologo","/codepage:65001","/platform:x64","/out:"+test,path.resolve("tests/SnapViewport.cs")],{windowsHide:true,stdio:"inherit"})
run()
const html=`<!doctype html><meta charset="utf-8"><style>
  *{box-sizing:border-box}body{margin:0;font:16px Consolas,sans-serif;color:#173343}
  main{width:920px;margin:auto}article{height:45px;display:grid;align-items:center;
  grid-template-columns:120px 170px 1fr;border-bottom:1px solid #8bb7c9;padding:0 20px}
  article:nth-child(even){background:#e9f2f5}i{height:20px}
  @page{size:960px 3000px;margin:0}</style><main>`+
  Array.from({length:64},(_,i)=>'<article><span>Row '+(1000+i)+'</span><b>Header '+(991-i*13)+'</b>'+
    '<i style="width:'+(60+(i*127)%362)+'px;background:hsl('+((i*117)%360)+',62%,38%)"></i></article>').join("")+"</main>"
const edge=process.argv.includes("--edge")
// 只加载本次生成的 HTML / PDF，不访问现有网页、默认浏览器配置和用户文档。
const shell=path.join(dir,"viewport.cjs")
fs.writeFileSync(shell,`const {app,BrowserWindow,session}=require('electron')
app.setPath("userData",__dirname)
app.whenReady().then(()=>{
  session.defaultSession.webRequest.onBeforeRequest({urls:["http://*/*","https://*/*"]},(_,done)=>done({cancel:true}))
  global.sample=new BrowserWindow({width:1120,height:780,useContentSize:true,autoHideMenuBar:true,
    webPreferences:{plugins:true,sandbox:true,contextIsolation:true,nodeIntegration:false}})
  sample.loadURL("about:blank")
})`)
const browser=edge?await chromium.launch({channel:"msedge",headless:false,
  args:["--window-size=1320,920","--disable-background-networking","--disable-sync","--no-first-run"]}):
  await _electron.launch({executablePath:path.resolve("runtime/electron.exe"),args:["--force-device-scale-factor=1","--disable-background-networking",shell]})
try {
  const page=edge?await browser.newPage({viewport:{width:1120,height:780}}):await browser.firstWindow()
  await page.route(/^https?:/,route=>route.abort())
  await page.setContent(html)
  const pdf=path.join(dir,"sample.pdf")
  if(edge)await page.pdf({path:pdf,preferCSSPageSize:true,printBackground:true})
  else fs.writeFileSync(pdf,await browser.evaluate(async ({BrowserWindow})=>{
    const data=await BrowserWindow.getAllWindows()[0].webContents.printToPDF({preferCSSPageSize:true,printBackground:true})
    return data.toString("base64")
  }),"base64")
  for (const kind of ["html","pdf"]) {
    if(kind==="pdf") {
      await page.goto(pathToFileURL(pdf).href+"#zoom=100")
      await page.waitForTimeout(1500)
    }
    const files=[]
    await page.mouse.move(900,360)
    for(let i=0;i<4;i++) {
      if(i)await page.mouse.wheel(0,176)
      await page.waitForTimeout(500)
      const file=path.join(dir,kind+i+".png")
      // 只保存隔离浏览器中生成样张的中央区域，避开阅读器工具栏与侧栏。
      await page.screenshot({path:file,clip:{x:315,y:150,width:585,height:555}})
      files.push(file)
    }
    console.log(edge?"Edge":"Electron Chromium",kind)
    run(...files)
    if(!edge) {
      const hwnd=await browser.evaluate(({BrowserWindow})=>{
        const sample=BrowserWindow.getAllWindows()[0]
        sample.focus()
        return String(sample.getNativeWindowHandle().readBigUInt64LE(0))
      })
      await page.waitForTimeout(150)
      run("live",hwnd,String(await browser.evaluate(()=>process.pid)))
    }
  }
}finally{await browser.close()}
