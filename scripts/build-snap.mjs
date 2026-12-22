import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, readdirSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

// DefuSnap 使用 Windows 随附的 .NET Framework 编译器，不需要安装额外 SDK 或识别模型。
const root = fileURLToPath(new URL("../", import.meta.url))
const source = path.join(root, "native", "DefuSnap")
const testing = process.argv.includes("--test-snap")
const output = path.join(root, "out", "DefuSnap")
const framework = path.join(process.env.WINDIR || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319")
mkdirSync(output, {recursive: true})
const exe = path.join(output, "AmbAI.Capture.exe")
execFileSync(path.join(framework, "csc.exe"), [
  "/nologo", "/codepage:65001", "/optimize+", "/unsafe+", "/platform:x64",
  "/target:winexe",
  "/win32manifest:DefuSnap.manifest", "/out:" + exe,
  ...["UIAutomationClient","UIAutomationTypes","WindowsBase"].map(name => "/reference:" + path.join(framework, "WPF", name + ".dll")),
  ...readdirSync(source).filter(name => name.endsWith(".cs")).sort()
], {cwd: source, windowsHide: true, stdio:"inherit"})
copyFileSync(path.join(source,"LICENSE"), path.join(output,"LICENSE"))
console.log("Built " + exe)
if (testing) {
  const { verifyNative } = await import("../tests/defuWindow.mjs")
  verifyNative(exe,path.join(root,"out","test","snap"))
}
