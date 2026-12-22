import fs from "node:fs"
import path from "node:path"
import { expect, it, vi } from "vitest"
import { trustKey } from "../src/main/agentVerify"
import { build, buildKey, configHash, sourceHash, validateBuild } from "../src/main/build"
import { ensure, readFile, saveFile } from "../src/main/files"
import * as tools from "../src/main/tools"
import type { KeilBuildPort } from "../src/main/keilDriver"
import type { Build, Project } from "../src/shared/types"
import { get, runBuild, set } from "../src/ui/store"

const stubDriver = {
  build: async () => {
    throw Error("测试不应调用 Keil 驱动")
  },
  flash: async () => {
    throw Error("测试不应调用 Keil 驱动")
  }
} as unknown as KeilBuildPort

vi.mock("../src/ui/language", () => ({ tr: (text: string) => text }))

// 仅使用隔离目录和虚构目标，不执行工程命令。
const worker = new tools.Worker(process.cwd(), { ...tools.detect(), uv4: process.execPath })
function fixture() {
  const dir = fs.mkdtempSync(path.join(ensure(path.resolve("out/test/build-inputs")), "case-"))
  const root = ensure(path.join(dir, "工程"))
  const write = (rel: string, content = "initial") => {
    const file = path.join(root, rel)
    ensure(path.dirname(file))
    fs.writeFileSync(file, content)
  }
  write(
    "App.uvprojx",
    `<Project><Targets><Target><TargetName>App</TargetName>
    <pCCUsed>5060960::V5.06 update 7 (build 960)::ARMCC</pCCUsed>
    <TargetOption><TargetCommonOption><OutputDirectory>output</OutputDirectory>
      <AfterMake><RunUserProg1>1</RunUserProg1>
        <UserProg1Name>powershell -File .ambai/build/app/version-output.ps1</UserProg1Name>
      </AfterMake></TargetCommonOption>
      <TargetArmAds><LDads><ScatterFile>output/manual.sct</ScatterFile></LDads></TargetArmAds>
    </TargetOption></Target></Targets></Project>`
  )
  write("output/manual.sct")
  const inspect = async () => {
    const p = await worker.run<Project>("inspect", { entry: root })
    return { ...p, active: p.targets[0].id }
  }
  return { dir, root, write, inspect }
}

it("invalidates both Agent authorization and prior firmware when a hidden post-build script changes", async () => {
  const { write, inspect } = fixture()
  const hook = ".ambai/build/app/version-output.ps1"
  write(hook)
  const p = await inspect()
  expect(p.files).not.toContain(hook)
  expect(p.buildInputs).toContain(hook)
  const key = trustKey(p)
  const record = {
    passed: true,
    root: p.root,
    uid: p.uid,
    target: p.active,
    outputs: [{}],
    source: await sourceHash(worker, p),
    config: configHash(p, p.targets[0], worker.tools.uv4)
  } as Build
  write(hook, "changed")
  expect(trustKey(p)).not.toBe(key)
  await expect(validateBuild(worker, p, record)).rejects.toThrow("请重新构建")
})

it("keeps generated files, test copies, readings and external junctions out of both checks", async () => {
  const { write, inspect, root, dir } = fixture()
  const p = await inspect()
  const key = trustKey(p),
    source = await sourceHash(worker, p)
  for (const file of [
    "output/generated.sct",
    "OBJ/old.sct",
    ".ambai/build/app/output/generated.sct",
    ".ambai/build/.state/evidence.json",
    ".ambai/tests/tools/.work/fake.ps1",
    ".ambai/tests/readings.json"
  ])
    write(file)
  const outside = ensure(path.join(dir, "outside"))
  fs.writeFileSync(path.join(outside, "foreign.ps1"), "foreign")
  fs.symlinkSync(outside, path.join(root, "external"), "junction")
  const latest = await inspect()
  expect(trustKey(latest)).toBe(key)
  expect(await sourceHash(worker, latest)).toBe(source)
  write("output/manual.sct", "modified")
  expect(trustKey(latest)).not.toBe(key)
  expect(await sourceHash(worker, latest)).not.toBe(source)
})

it("detects newly added build scripts and script settings on the execution-time rescan", async () => {
  const { write, inspect } = fixture()
  const p = await inspect()
  let key = trustKey(p),
    source = await sourceHash(worker, p)
  for (const file of ["tools/post.cmd", ".ambai/scripts/version.ps1", ".ambai/scripts/version.json"]) {
    write(file)
    const next = trustKey(await inspect())
    expect(next).not.toBe(key)
    key = next
    const fingerprint = await sourceHash(worker, p)
    expect(fingerprint).not.toBe(source)
    source = fingerprint
  }
})

it("keeps registered sources and link scripts even when a preset claims their folder as output", async () => {
  const { write, inspect } = fixture()
  const p = await inspect()
  const t = p.targets[0]
  t.backend = "GCC"
  t.binaryDir = "shared"
  t.options = { regions: {}, script: "shared/flash.ld" }
  t.groups = [{ name: "APP", files: ["shared/main.c"] }]
  write("shared/main.c")
  write("shared/flash.ld")
  const key = trustKey(p)
  const before = await sourceHash(worker, p)
  write("shared/main.c", "changed")
  expect(trustKey(p)).toBe(key)
  const source = await sourceHash(worker, p)
  expect(source).not.toBe(before)
  write("shared/flash.ld", "modified")
  expect(trustKey(p)).not.toBe(key)
  expect(await sourceHash(worker, p)).not.toBe(source)
})

it("runs manual builds directly but checks changed scripts, cancellation and clean", async () => {
  const { write, dir, inspect } = fixture()
  const hook = ".ambai/build/app/version-output.ps1"
  write(hook)
  write("post.py")
  write("main.c")
  const p = { ...(await inspect()), token: "current" }
  const signal = new AbortController().signal
  const builds: string[] = []
  const call = async (op: string, a: Record<string, string>, token: string) => {
    expect(token).toBe(p.token)
    if (op === "buildKey") return buildKey(worker, p, signal)
    if (op === "save") return saveFile(p, path.join(dir, "backup"), a.file, a.digest, a.text)
    if (op === "build") {
      builds.push(a.trustedKey)
      return { passed: true, issues: [], warnings: 0 }
    }
    if (op === "records") return { builds: [], reports: [] }
    throw Error(op)
  }
  vi.stubGlobal("window", { ambai: { call } })
  const edit = (file: string) => set({ docs: [{ ...readFile(p, file), draft: "changed", dirty: true }] })
  try {
    set({ p, active: "main.c" })
    await runBuild()
    expect(get().modal).toBeUndefined()
    await runBuild("translate")
    await runBuild("rebuild")
    expect(builds).toEqual([trustKey(p),trustKey(p),trustKey(p)])
    builds.length = 0
    write(hook, "changed between commands")
    await runBuild()
    expect(get().modal).toBe("trust")
    write(hook, "edited during confirmation")
    await runBuild("build", true)
    expect(get().error).toContain("构建输入已变化")
    expect(builds).toHaveLength(0)
    await runBuild("build", true)
    edit("main.c")
    await runBuild()
    expect(builds).toEqual([trustKey(p), trustKey(p)])
    edit("post.py")
    await runBuild()
    expect(get().error).toContain("构建输入已变化")
    expect(builds).toHaveLength(2)
    await runBuild("build", true)
    expect(builds[2]).toBe(trustKey(p))
    await runBuild("clean")
    expect(get().pendingBuild?.action).toBe("clean")
    set({ modal: undefined, pendingBuild: undefined })
    write(hook, "replaced after approval")
    await runBuild()
    expect(get().modal).toBe("trust")
    set({ modal: undefined, pendingBuild: undefined })
    await runBuild()
    expect(get().modal).toBe("trust")
    const confirming = runBuild("build", true)
    set({ modal: undefined, pendingBuild: undefined })
    await confirming
    expect(builds).toHaveLength(3)
  } finally {
    vi.unstubAllGlobals()
  }
})

it("rejects an added script between IDE authorization and launching the command", async () => {
  const { write, dir, inspect } = fixture()
  const p = await inspect()
  const signal = new AbortController().signal
  const trustedKey = await buildKey(worker, p, signal)
  write(".ambai/scripts/post.cmd")
  const result = await build({ p, worker, signal, dir, trustedKey, driver: stubDriver, emit: () => {} }, "build")
  expect(result.passed).toBe(false)
  expect(result.log).toContain("构建输入已变化")
  expect(result.log).not.toContain("cwd:")
})

it("keeps old GCC entries only for read-only inspection and rejects non-AC5 builds", async () => {
  const { write, dir, inspect } = fixture()
  write("CMakeLists.txt", "add_executable(app main.c)")
  write("main.c")
  write("post.cmd")
  write(
    "CMakePresets.json",
    JSON.stringify({
      version: 3,
      configurePresets: [{ name: "dev", generator: "Ninja", binaryDir: "out/gcc" }],
      buildPresets: [{ name: "dev", configurePreset: "dev", targets: ["app"] }]
    })
  )
  const p = await inspect()
  expect(p.targets.some(t => t.backend === "GCC")).toBe(false)
  const gcc = p.hiddenTargets!.find(t => t.backend === "GCC")!
  const configure = vi.spyOn(tools, "execute")
  try {
    const result = await build({ p: {...p,active:gcc.id,targets:[{...p.targets[0],...gcc}]},
      worker,signal:new AbortController().signal,dir,driver:stubDriver,emit:()=>{} },"build")
    expect(result.passed).toBe(false)
    expect(result.log).toContain("960")
    expect(configure).not.toHaveBeenCalled()
  } finally {
    configure.mockRestore()
  }
})
