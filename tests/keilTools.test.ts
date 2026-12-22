import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { KeilTools, clipToolResult, type KeilDriverPort } from "../src/main/keilTools"
import { setConfirmHandler } from "../src/main/permissions"
import { loadToolGroups } from "../src/shared/toolGroups"
import type { KeilResult } from "../src/shared/keilDriver"
import type { Project } from "../src/shared/types"
import { currentBuildLog } from "../src/main/build"
import type { Build } from "../src/shared/types"

function project(): Project {
  // safe() 会 realpath 校验工程根与相对路径，因此使用真实临时目录。
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ambai-keil-tools-")))
  fs.writeFileSync(path.join(root, "Board.uvprojx"), "<Project/>")
  return {
    title: "测试工程",
    root,
    active: "app",
    targets: [{ id: "app", backend: "AC5", project: "Board.uvprojx", name: "APP", label: "APP" }]
  } as unknown as Project
}

function ok(data: Record<string, unknown> = {}): KeilResult<unknown> {
  return { ok: true, error_code: null, message: "", next_actions: [], risk: "read_only", state: "ready", data, diagnostics: null }
}

function port(calls: { method: string; params: unknown[] }[]): KeilDriverPort {
  const record = (method: string) => async (...args: unknown[]) => {
    calls.push({ method, params: args })
    return ok()
  }
  return {
    status: record("status"),
    build: record("build") as KeilDriverPort["build"],
    flash: record("flash") as KeilDriverPort["flash"],
    readBuildLog: record("readBuildLog")
  } as unknown as KeilDriverPort
}

afterEach(() => setConfirmHandler(null))

describe("A宝 Keil 白名单工具执行层（阶段 2）", () => {
  it("长内存块保留起始地址对应的头部，明确标记真实返回长度",()=>{
    const data=clipToolResult(ok({address:"0x20000000",bytes:"ab".repeat(2000)+"cd".repeat(2096),length:4096})).data
    expect(data).toMatchObject({address:"0x20000000",bytes:"ab".repeat(2000),length:2000,requestedLength:4096,truncated:true})
  })
  it("构建记录限定当前目标，不向驱动请求任意文件", () => {
    const p={...project(),uid:"local"}
    const log={uid:p.uid,root:p.root,target:p.active,logFile:"demo.log",log:"APP",issues:[]} as unknown as Build
    expect(currentBuildLog(p,log).text).toBe("APP")
    expect(()=>currentBuildLog(p,log,"private.txt")).toThrow()
    expect(()=>currentBuildLog({...p,active:"iap"},log)).toThrow()
    expect(()=>currentBuildLog({...p,root:p.root+"2"},log)).toThrow()
  })

  it("确认期间切换工程再切回也不得使用旧令牌", async () => {
    const p={...project(),uid:"local",token:"original"}
    let now=p
    const calls: { method: string; params: unknown[] }[] = []
    const tools=new KeilTools(port(calls),{currentProject:()=>now})
    setConfirmHandler(async()=>{ now={...p,token:"new"};return true })
    const loaded=loadToolGroups({intent:"debug",role:"主助手"})
    const result=await tools.execute("keil_flash",{}, {project:p,loaded,globalMode:"full"})
    expect(result.ok).toBe(false)
    expect(result.message).toContain("工作台已切换")
    expect(calls).toHaveLength(0)
  })
  it("未装载的工具直接拒绝 TOOL_NOT_LOADED，不触达驱动", async () => {
    const calls: { method: string; params: unknown[] }[] = []
    const tools = new KeilTools(port(calls))
    const loaded = loadToolGroups({ intent: "edit", role: "主助手" })
    const result = await tools.execute("keil_flash", {}, { project: project(), loaded })
    expect(result.ok).toBe(false)
    expect(result.error_code).toBe("TOOL_NOT_LOADED")
    expect(result.next_actions.length).toBeGreaterThan(0)
    expect(calls).toHaveLength(0)
  })

  it("只读工具在 base 组直接执行并返回统一封套；未知工具与非法参数被拒绝", async () => {
    const calls: { method: string; params: unknown[] }[] = []
    const tools = new KeilTools(port(calls))
    const loaded = loadToolGroups({ intent: "chat", role: "主助手", readOnly: true })
    const status = await tools.execute("keil_status", undefined, { project: project(), loaded })
    expect(status.ok).toBe(true)
    expect(status.risk).toBe("read_only")
    expect(calls.map((c) => c.method)).toEqual(["status"])
    const unknown = await tools.execute("keil_write_memory", {}, { project: project(), loaded })
    expect(unknown.error_code).toBe("INVALID_PARAM")
    const bad = await tools.execute("keil_read_build_log", { path: 42 }, { project: project(), loaded })
    expect(bad.error_code).toBe("INVALID_PARAM")
    const escape = await tools.execute("keil_read_build_log", { path: "../outside.log" }, { project: project(), loaded })
    expect(escape.error_code).toBe("INVALID_PARAM")
    expect(calls).toHaveLength(1)
  })

  it("keil_build 需 permissions.decide：ask 档无确认处理器被取消，auto 档放行工程内可逆构建", async () => {
    const calls: { method: string; params: unknown[] }[] = []
    const tools = new KeilTools(port(calls))
    const loaded = loadToolGroups({ intent: "verify", role: "主助手" })
    expect(loaded.tools.map((t) => t.name)).toContain("keil_build")
    const p = project()
    const canceled = await tools.execute("keil_build", { action: "build" }, { project: p, loaded, globalMode: "ask" })
    expect(canceled.ok).toBe(false)
    // 未配置确认处理器时 ensureAllowed 按默认拒绝返回 PERMISSION_DENIED
    expect(canceled.error_code).toBe("PERMISSION_DENIED")
    expect(calls).toHaveLength(0)
    setConfirmHandler(async () => false)
    const refused = await tools.execute("keil_build", { action: "build" }, { project: p, loaded, globalMode: "ask" })
    expect(refused.error_code).toBe("CANCELLED")
    setConfirmHandler(null)
    const auto = await tools.execute("keil_build", { action: "rebuild" }, { project: p, loaded, globalMode: "auto" })
    expect(auto.ok).toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe("build")
    expect(calls[0].params[0]).toMatchObject({
      project: path.join(p.root, "Board.uvprojx"),
      target: "APP",
      action: "rebuild"
    })
  })

  it("keil_flash 即使 auto 档也必须经确认；确认处理器被调用一次后执行", async () => {
    const calls: { method: string; params: unknown[] }[] = []
    const confirm = vi.fn(async () => true)
    setConfirmHandler(confirm)
    const tools = new KeilTools(port(calls))
    const loaded = loadToolGroups({ intent: "debug", role: "主助手" })
    expect(loaded.tools.map((t) => t.name)).toContain("keil_flash")
    const p = project()
    const result = await tools.execute("keil_flash", {}, { project: p, loaded, globalMode: "auto" })
    expect(result.ok, result.message + " / " + result.error_code).toBe(true)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(calls[0].method).toBe("flash")
    const ask = { confirm: vi.fn(async () => false) }
    setConfirmHandler(ask.confirm)
    const denied = await tools.execute("keil_flash", {}, { project: p, loaded, globalMode: "auto" })
    expect(denied.ok).toBe(false)
    expect(denied.error_code).toBe("CANCELLED")
    expect(calls).toHaveLength(1)
  })

  it("任务当次只读时硬边界拒绝写/硬件工具，即使权限档位为 full", async () => {
    const calls: { method: string; params: unknown[] }[] = []
    const tools = new KeilTools(port(calls))
    const loaded = loadToolGroups({ intent: "verify", role: "主助手" })
    const result = await tools.execute("keil_build", { action: "build" }, {
      project: project(),
      loaded,
      globalMode: "full",
      taskLimits: { readOnly: true }
    })
    expect(result.ok).toBe(false)
    expect(result.error_code).toBe("PERMISSION_DENIED")
    expect(calls).toHaveLength(0)
  })

  it("裁剪给模型的结果去掉 diagnostics 原文与绝对路径", () => {
    const raw: KeilResult<unknown> = {
      ...ok({
        logPath: "C:\\work\\demo\\build\\app.log",
        logTail: "x".repeat(5000),
        diagnostics: [{ file: "C:\\work\\demo\\main.c", line: 1 }],
        channel: { host: "127.0.0.1", port: 4823, portListening: true, token: "secret" },
        keil: { state: "ready", substate: "", pid: 1234 }
      }),
      state: "ready"
    }
    const clipped = clipToolResult(raw, "C:\\work\\demo")
    expect(JSON.stringify(clipped)).not.toContain("secret")
    expect(JSON.stringify(clipped)).not.toContain("C:\\\\work")
    expect(clipped.data).toMatchObject({
      logPath: "build/app.log",
      diagnosticCount: 1,
      channel: { port: 4823, portListening: true },
      keil: { state: "ready", substate: "" }
    })
    expect((clipped.data as Record<string, unknown>).logTail).toBeUndefined()
    expect(clipped.diagnostics).toBeNull()
  })
})
