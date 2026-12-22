import { afterEach, expect, it, vi } from "vitest"
import fs from "node:fs"
import path from "node:path"
import { Worker, detect } from "../src/main/tools"
import { ensure } from "../src/main/files"
import * as build from "../src/main/build"
import { projectDependencies, creationDependencies } from "../src/main/projectDependencies"
import { environment } from "../src/main/platformCheck"
import net from "node:net"

const target = {
  name:"APP", device:"STM32F401CC", backend:"AC5" as const,
  pack:"TestVendor.STM32_DFP.1.2.3", toolVersion:"5060960::V5.06 update 7 (build 960)::fake/path"
}
const signal = new AbortController().signal
const base = ensure(path.resolve("out/test/project-dependencies"))
const temporary: string[] = []
function setup() {
  const root = fs.mkdtempSync(path.join(base, "test-"))
  temporary.push(root)
  const uv4 = path.join(ensure(path.join(root, "UV4")), "UV4.exe")
  const armcc = path.join(ensure(path.join(root, "ARM/ARMCC/bin")), "armcc.exe")
  fs.writeFileSync(uv4,"")
  fs.writeFileSync(armcc,"")
  const pack = ensure(path.join(root, "TestVendor/STM32_DFP/1.2.3"))
  fs.writeFileSync(path.join(pack,"TestVendor.STM32_DFP.pdsc"),
    '<package><vendor>TestVendor</vendor><name>STM32_DFP</name><releases><release version="1.2.3"/></releases>' +
    '<devices><family><device Dname="STM32F401"><variant Dvariant="-STM32F401CC"/></device></family></devices>' +
    '<examples><device Dname="Different"/></examples></package>')
  vi.stubEnv("CMSIS_PACK_ROOT",root)
  const compiler = vi.spyOn(build,"checkArmcc").mockResolvedValue("OK")
  const worker = new Worker(process.cwd(), {...detect(),uv4})
  const read = vi.spyOn(worker,"run")
  return { worker, read, compiler, armcc }
}
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const dir of temporary.splice(0)) {
    if (path.dirname(fs.realpathSync.native(dir)) === base) fs.rmSync(dir,{recursive:true})
  }
})

it("通用检查可识别仅安装 AC6 的环境，不查 AC5 版本、器件包或调试端口", async () => {
  const {worker,compiler,armcc,read} = setup()
  fs.renameSync(armcc, path.join(ensure(path.resolve(path.dirname(worker.tools.uv4),"../ARM/ARMCLANG/bin")),"armclang.exe"))
  worker.tools.codex = worker.tools.svn = ""
  read.mockResolvedValue([])
  const connect = vi.spyOn(net,"createConnection")
  const result = await environment(worker,signal)
  expect(result.find(row=>row.name==="ARM 编译器")).toMatchObject({detail:"已发现 AC6",issues:[]})
  expect(compiler).not.toHaveBeenCalled()
  expect(connect).not.toHaveBeenCalled()
  expect(read).toHaveBeenCalledExactlyOnceWith("environment",{},signal)
})

it("同包不同目标只读取一次 PDSC，核对器件和变体，只检查本机配置的编译器", async () => {
  const {worker,read,compiler,armcc} = setup()
  const list = [target, {...target, name:"IAP", device:"STM32F401"}, {...target,name:"Other",device:"Different"}]
  const issues = await projectDependencies(worker,list,signal)
  expect(issues).toHaveLength(1)
  expect(issues[0]).toContain("Other · Different")
  expect(read).toHaveBeenCalledTimes(1)
  expect(compiler).toHaveBeenCalledExactlyOnceWith(armcc,signal)
})
it("缺少指定版本、无 Pack 声明、非法路径与只读目标分别处理", async () => {
  const {worker,read} = setup()
  const issues = await projectDependencies(worker,[
    {...target,pack:"TestVendor.STM32_DFP.1.2.4"},
    {...target,name:"Legacy",pack:""},
    {...target,name:"Invalid",pack:"../../outside"},
    {...target,name:"Old",pack:"",toolVersion:"default"},
    {...target,name:"New",pack:"",backend:"AC6"}
  ],signal)
  expect(issues).toHaveLength(4)
  expect(issues.join("\n")).toMatch(/未找到指定版本.*1\.2\.4.*\nInvalid.*无法核实.*\nOld.*960.*\nNew.*AC6/)
  expect(read).not.toHaveBeenCalled()
})
it("新工程使用创建服务给出的 Pack，而外部描述不强制安装到默认目录", async () => {
  const {worker,read} = setup()
  expect(await creationDependencies(worker,target.device,false,signal,target.pack)).toEqual([])
  expect(await creationDependencies(worker,"Other",true,signal,"Extra.Custom.1.0.0")).toEqual([])
  expect(read).toHaveBeenCalledTimes(1)
})
it("无目标不查版本，终止后不显示成功", async () => {
  const {worker,compiler} = setup()
  expect(await projectDependencies(worker,[],signal)).toEqual([])
  await expect(projectDependencies(worker,[target],AbortSignal.abort())).rejects.toThrow()
  expect(compiler).not.toHaveBeenCalled()
})
