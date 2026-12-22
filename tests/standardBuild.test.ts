import fs from "node:fs"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { afterEach, expect, it, vi } from "vitest"
import { build, checkArmcc, checkKeilLog, configHash, validateTarget } from "../src/main/build"
import { ensure } from "../src/main/files"
import * as tools from "../src/main/tools"
import type { KeilBuildPort } from "../src/main/keilDriver"
import type { BuildAction, Project } from "../src/shared/types"

// 拦截测试不会真正调用驱动：所有用例都应在启动 UV4 之前通过或失败。
const stubDriver = {
  build: async () => {
    throw Error("测试不应调用 Keil 驱动")
  },
  flash: async () => {
    throw Error("测试不应调用 Keil 驱动")
  }
} as unknown as KeilBuildPort

// 仅用临时项目。构建入口的拦截测试不启动 µVision，也不依赖本机安装的编译器。
async function fixture() {
  const dir = fs.mkdtempSync(path.join(ensure(path.resolve("out/test/standard-build")), "case-"))
  const root = ensure(path.join(dir, "产品"))
  const worker = new tools.Worker(process.cwd(), { ...tools.detect(), uv4: process.execPath })
  const project = "Board.uvprojx"
  const manifest = path.join(root, "Board.ambaiproj")
  const doc = {
    schema_version: 2,
    project_id: randomUUID(),
    name: "Board",
    product: { model: "Board", chip: "M4", description: "检查" },
    firmware_targets: [{ role: "app", project, target: "Board" }]
  }
  function write(name: string, output: string) {
    return (
      "<Target><TargetName>" +
      name +
      "</TargetName><pCCUsed>5060960::V5.06 update 7 (build 960)::ARMCC</pCCUsed>" +
      "<TargetOption><TargetCommonOption><Device>M4</Device><OutputDirectory>" +
      output +
      "</OutputDirectory><OutputName>Board</OutputName></TargetCommonOption></TargetOption></Target>"
    )
  }
  function keil(other: string) {
    fs.writeFileSync(
      path.join(root, project),
      "<Project><Targets>" + write("Board", "out") + write("Hidden", other) + "</Targets></Project>"
    )
  }
  fs.writeFileSync(manifest, JSON.stringify(doc))
  keil("other")
  const p = await worker.run<Project>("inspect", { entry: manifest })
  const t = p.targets[0]
  p.active = t.id
  const run = (action: BuildAction) =>
    build({ p, dir, worker, signal: new AbortController().signal, emit: () => {}, driver: stubDriver }, action)
  return { p, t, dir, run, keil, doc, manifest }
}

afterEach(() => {
  vi.restoreAllMocks()
})

it("does not allow builder actions to touch a managed root Release or use an implicit Keil version", async () => {
  const { p, t, run } = await fixture()
  const shipped = path.join(ensure(path.join(p.root, "Release")), "Board.bin")
  fs.writeFileSync(shipped, "original")
  for (const action of ["clean", "build", "rebuild"] as const) {
    t.binaryDir = "rEleAse/debug"
    const record = await run(action)
    expect(record.passed).toBe(false)
    expect(record.log).toContain("Release")
  }
  // 单文件编译（translate）已随 Keil-only 改造移除。
  t.binaryDir = "out"
  const translate = await run("translate")
  expect(translate.passed).toBe(false)
  expect(translate.log).toContain("已移除")
  expect(fs.readFileSync(shipped, "utf8")).toBe("original")
  t.binaryDir = "build/Release"
  expect(() => validateTarget(p, t)).not.toThrow()
  expect(() => validateTarget(p, { ...t, listingDir: "Release" })).toThrow(/Release/)
  expect(() => validateTarget(p, { ...t, backend: "GCC", binaryDir: "Release/fw" })).toThrow(/Release/)
  expect(() => validateTarget(p, { ...t, toolVersion: "default" })).toThrow(/960/)
  expect(() => validateTarget(p, { ...t, backend: "AC6" })).toThrow(/960/)
  expect(() => validateTarget({ ...p, product: undefined }, { ...t, backend: "AC6" })).toThrow(/960/)
})
it("retains clean and output checks for hidden native targets", async () => {
  const { p, t } = await fixture()
  expect(p.targets).toHaveLength(1)
  expect(p.hiddenTargets).toHaveLength(1)
  expect(() => validateTarget(p, t, "clean")).toThrow(/涉及其他目标/)
  const hidden = p.hiddenTargets![0]
  hidden.binaryDir = t.binaryDir
  expect(() => validateTarget(p, t, "build")).toThrow(/共用/)
  hidden.stem = "second"
  expect(() => validateTarget(p, { ...t, backend: "GCC" }, "rebuild")).toThrow(/960/)
})
it("reopens bindings and hidden targets before any compiler invocation", async () => {
  const { run, doc, manifest, keil } = await fixture()
  doc.firmware_targets[0].role = "iap"
  fs.writeFileSync(manifest, JSON.stringify(doc))
  expect((await run("build")).log).toContain("配置已变化")
  doc.firmware_targets[0].role = "app"
  fs.writeFileSync(manifest, JSON.stringify(doc))
  keil("other2")
  expect((await run("build")).log).toContain("配置已变化")
})
it("checks the actual armcc version, not merely the selected compiler setting", async () => {
  const exe = path.resolve("ARM/ARMCC/bin/armcc.exe")
  const signal = new AbortController().signal
  const text = "Component: ARM Compiler 5.06 update 7 (build 960)\r\nTool: armcc [4d365d]\r\n"
  const call = vi.spyOn(tools, "execute").mockResolvedValue({ code: 0, text, err: "" })
  await expect(checkArmcc(exe, signal)).resolves.toContain("960")
  expect(call).toHaveBeenCalledWith(exe, ["--vsn"], path.dirname(exe), expect.objectContaining({ signal }))
  for (const bad of ["", text.replace("960", "959"), text.replace("armcc", "armclang"), text + text]) {
    call.mockResolvedValue({ code: 0, text: bad, err: "" })
    await expect(checkArmcc(exe, signal)).rejects.toThrow(/960/)
  }
})
it("requires a unique µVision banner matching the exact version and verified compiler directory", () => {
  const exe = path.resolve("ARM/ARMCC/bin/armcc.exe")
  const header = "*** Using Compiler 'V5.06 update 7 (build 960)', folder: '" + path.dirname(exe) + "'\r\n"
  expect(() => checkKeilLog(header + "Build target 'Board'", exe)).not.toThrow()
  for (const log of [
    "0 Error(s)",
    header + header,
    header.replace("960", "9600"),
    header.replace("ARMCC", "ARMCC-alt")
  ])
    expect(() => checkKeilLog(log, exe)).toThrow(/960/)
})
it("includes armcc contents in managed build records", async () => {
  const { dir, p, t } = await fixture()
  const uv4 = path.join(ensure(path.join(dir, "UV4")), "UV4.exe")
  const compiler = path.join(ensure(path.join(dir, "ARM/ARMCC/bin")), "armcc.exe")
  fs.writeFileSync(uv4, "tool")
  fs.writeFileSync(compiler, "before")
  const before = configHash(p, t, uv4)
  fs.writeFileSync(compiler, "after")
  expect(configHash(p, t, uv4)).not.toBe(before)
})
