import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const compiler = path.join(process.env.WINDIR,"Microsoft.NET/Framework64/v4.0.30319/csc.exe")

export function verifyNative(assembly,dir) {
  fs.mkdirSync(dir,{recursive:true})
  const test = path.join(dir,"CaptureTest.exe")
  execFileSync(compiler,["/nologo","/codepage:65001","/platform:x64",
    "/out:" + test,fileURLToPath(new URL("./CaptureTest.cs",import.meta.url))],
    {windowsHide:true,stdio:"inherit"})
  execFileSync(test,[assembly],{cwd:dir,windowsHide:true,stdio:"inherit"})
}

export async function editor(desktop, action = "confirm") {
  const driver = path.join(desktop.dir,"DefuWindowTest.exe")
  if (!fs.existsSync(driver)) {
    execFileSync(compiler,["/nologo","/codepage:65001","/reference:System.Management.dll",
      "/out:" + driver, path.resolve("tests/DefuWindowTest.cs")], { windowsHide:true })
  }
  const pid = await desktop.app.evaluate(() => process.pid)
  execFileSync(driver,[String(pid),action],{ windowsHide:true,timeout:18000 })
}
