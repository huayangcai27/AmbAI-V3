import fs from "node:fs"
import path from "node:path"
import { describe, expect, it, vi } from "vitest"
import { debugControlDisabled, debugCommandPermission } from "../src/shared/keilDebug"
import { checkedKeilPlan, type KeilDebugPlan } from "../src/shared/keilPlan"
import { isKeilWindow, keilCaptureName, keilWindowProcess, matchKeilWindows } from "../src/shared/capture"
import { runKeilPlan } from "../src/main/keilPlan"
import { KeilDriverClient, okEnvelope } from "../src/main/keilDriver"
import { KeilTools, type KeilDriverPort } from "../src/main/keilTools"
import { loadToolGroups } from "../src/shared/toolGroups"
import type { KeilResult } from "../src/shared/keilDriver"
import type { Project } from "../src/shared/types"

const ROOT = path.resolve(__dirname, "..")

function project(): Project {
  return {
    title: "测试工程",
    root: "C:\\work\\demo",
    active: "app",
    files: ["Src/main.c", "Src/uart.c", "README.md"],
    targets: [
      {
        id: "app",
        backend: "AC5",
        label: "APP",
        project: "Board.uvprojx",
        name: "APP",
        groups: [{ name: "Source", files: ["Src/main.c", "Src/uart.c"] }]
      }
    ]
  } as unknown as Project
}

function ok(data: Record<string, unknown> = {}): KeilResult<unknown> {
  return { ok: true, error_code: null, message: "", next_actions: [], risk: "read_only", state: "ready", data, diagnostics: null }
}

function fail(code: KeilResult["error_code"], message: string): KeilResult<unknown> {
  return { ok: false, error_code: code, message, next_actions: [{ code: "retry", label: "重试" }], risk: "debug_control", state: "error", data: {}, diagnostics: null }
}

describe("调试状态机守卫与面板禁用逻辑（阶段 3）", () => {
  it("未连接时可请求连接并进入调试，运行控制和读数仍按状态与子状态禁用", () => {
    expect(debugControlDisabled(undefined, "enter")).toBe(true)
    expect(debugControlDisabled({ state: "ready", substate: null }, "enter")).toBe(false)
    expect(debugControlDisabled({ state: "disconnected" }, "enter")).toBe(false)
    expect(debugControlDisabled({ state: "building" }, "run")).toBe(true)
    expect(debugControlDisabled({ state: "debugging", substate: "paused" }, "run")).toBe(false)
    expect(debugControlDisabled({ state: "debugging", substate: "paused" }, "pause")).toBe(true)
    expect(debugControlDisabled({ state: "debugging", substate: "running" }, "pause")).toBe(false)
    expect(debugControlDisabled({ state: "debugging", substate: "running" }, "run")).toBe(true)
    expect(debugControlDisabled({ state: "debugging", substate: "paused" }, "step")).toBe(false)
    expect(debugControlDisabled({ state: "debugging", substate: "running" }, "step")).toBe(true)
    expect(debugControlDisabled({ state: "debugging", substate: "paused" }, "read_registers")).toBe(false)
    expect(debugControlDisabled({ state: "ready" }, "exit")).toBe(true)
    expect(debugControlDisabled({ state: "debugging", substate: "paused" }, "exit")).toBe(false)
    expect(debugCommandPermission("enter")).toEqual({ action: "keil.enter_debug", risk: "hardware_write" })
    expect(debugCommandPermission("step")).toEqual({ action: "keil.debug.control", risk: "debug_control" })
  })
})

describe("调试计划校验（capture/pause/run，无地址/命令文本）", () => {
  it("仅允许合法计划；拒绝未知字段、错误模式、非法 watch 与不属于当前目标的文件", () => {
    const p = project()
    expect(checkedKeilPlan({ target: "app", mode: "keil", action: "capture" }, p)).toEqual({
      target: "app",
      mode: "keil",
      action: "capture"
    })
    expect(checkedKeilPlan({ target: "app", mode: "keil", action: "run", file: "Src/main.c", line: 42, watch: ["g_rxCount", "s.buf[0]"] }, p)).toMatchObject({
      action: "run",
      file: "Src/main.c",
      line: 42,
      watch: ["g_rxCount", "s.buf[0]"]
    })
    expect(() => checkedKeilPlan({ target: "app", mode: "jlink", action: "capture" }, p)).toThrow(/keil/)
    expect(() => checkedKeilPlan({ target: "other", mode: "keil", action: "capture" }, p)).toThrow(/目标/)
    expect(() => checkedKeilPlan({ target: "app", mode: "keil", action: "capture", address: "0x20000000" }, p)).toThrow(/不得携带/)
    expect(() => checkedKeilPlan({ target: "app", mode: "keil", action: "run", file: "Src/main.c", line: 1, watch: [], command: "BL" }, p)).toThrow(/不得携带/)
    expect(() => checkedKeilPlan({ target: "app", mode: "keil", action: "run", file: "README.md", line: 1, watch: [] }, p)).toThrow(/源文件/)
    expect(() => checkedKeilPlan({ target: "app", mode: "keil", action: "run", file: "Src/main.c", line: 1, watch: Array(9).fill("x") }, p)).toThrow(/8 个/)
    expect(() => checkedKeilPlan({ target: "app", mode: "keil", action: "run", file: "Src/main.c", line: 1, watch: ["a;b"] }, p)).toThrow(/8 个|变量/)
    expect(() => checkedKeilPlan({ target: "app", mode: "keil", action: "halt" }, p)).toThrow(/capture/)
  })
})

describe("调试计划执行的状态校验与确认边界", () => {
  const point = { number: 1, location: "main:42", enabled: true, type: "execute", address: "0x08000100" }
  function driver(state: string, substate: string | null, extra: Partial<Record<keyof KeilDriverPort | "waitForStop", ReturnType<typeof vi.fn>>> = {}) {
    return {
      status: vi.fn(async () => ({ ...ok({ keil: { state, substate } }), state })),
      pause: vi.fn(async () => ok()),
      run: vi.fn(async () => ok()),
      setBreakpoint: vi.fn(async () => ok({ breakpoint: point })),
      listBreakpoints: vi.fn(async () => ok({ breakpoints: [] })).mockResolvedValueOnce(ok({ breakpoints: [] })).mockResolvedValueOnce(ok({ breakpoints: [point] })),
      waitForStop: vi.fn(async () => ok({ pc: "0x08000101", registers: [{ name: "PC", value: point.address }] })),
      clearBreakpoint: vi.fn(async () => ok()),
      readVariable: vi.fn(async expression => ok({ expression, value: "42" })),
      readRegisters: vi.fn(async () => ok({ registers: [{ name: "R0", value: "0x0" }] })),
      ...extra
    } as unknown as KeilDriverPort
  }

  it("未在调试会话中/运行中摘录/暂停态运行等不符合状态时返回 STATE_CONFLICT 且不执行动作", async () => {
    const notDebug = driver("ready", null)
    const capture: KeilDebugPlan = { target: "app", mode: "keil", action: "capture" }
    const r1 = await runKeilPlan(notDebug, capture)
    expect(r1.ok).toBe(false)
    expect(r1.error_code).toBe("STATE_CONFLICT")
    expect(r1.next_actions.length).toBeGreaterThan(0)
    expect(notDebug.readRegisters).not.toHaveBeenCalled()

    const running = driver("debugging", "running")
    const r2 = await runKeilPlan(running, capture)
    expect(r2.error_code).toBe("STATE_CONFLICT")
    const r3 = await runKeilPlan(running, { target: "app", mode: "keil", action: "pause" })
    expect(r3.ok).toBe(true)
    expect(running.pause).toHaveBeenCalledTimes(1)
    expect(r3.data).toMatchObject({ action: "pause", registers: [{ name: "R0", value: "0x0" }] })

    const paused = driver("debugging", "paused")
    const r4 = await runKeilPlan(paused, { target: "app", mode: "keil", action: "pause" })
    expect(r4.error_code).toBe("STATE_CONFLICT")
    expect(paused.pause).not.toHaveBeenCalled()
  })

  it("暂停态 run 设置一次性断点并继续运行；断点设置失败直接透传统一封套", async () => {
    const paused = driver("debugging", "paused", {
      readRegisters: vi.fn(async () => ok({ registers: [{ name: "PC", value: point.address }] }))
    })
    const result = await runKeilPlan(paused, {
      target: "app",
      mode: "keil",
      action: "run",
      file: "Src/main.c",
      line: 42,
      watch: ["g_rxCount"]
    })
    expect(result.ok).toBe(true)
    expect(paused.setBreakpoint).toHaveBeenCalledWith("main:42", false, undefined)
    expect(paused.run).toHaveBeenCalledTimes(1)
    expect(paused.clearBreakpoint).toHaveBeenCalledWith(1, undefined)
    expect(result.data).toMatchObject({ status: "paused", variables: [{ expression: "g_rxCount", value: "42" }] })
    const failed = driver("debugging", "paused", {
      setBreakpoint: vi.fn(async () => fail("BP_PARSE_OR_REJECTED", "Keil 命令窗口拒绝"))
    })
    const r2 = await runKeilPlan(failed, { target: "app", mode: "keil", action: "run", file: "Src/main.c", line: 42, watch: [] })
    expect(r2.ok).toBe(false)
    expect(r2.error_code).toBe("BP_PARSE_OR_REJECTED")
    expect(failed.run).not.toHaveBeenCalled()
    const named = driver("debugging", "paused")
    const r3 = await runKeilPlan(named, { target: "app", mode: "keil", action: "run", file: "Src/中文.c", line: 1, watch: [] })
    expect(r3.error_code).toBe("INVALID_PARAM")
  })

  it("非指定位置停机、取消与超时均不冒充命中，保留已有断点", async () => {
    const plan: KeilDebugPlan = { target: "app", mode: "keil", action: "run", file: "Src/main.c", line: 42, watch: ["g_rxCount"] }
    const prior = driver("debugging", "paused", {
      listBreakpoints: vi.fn(async () => ok({ breakpoints: [point] })),
      waitForStop: vi.fn(async () => ok({ pc: "0x08000444" }))
    })
    const wrong = await runKeilPlan(prior, plan)
    expect(wrong.error_code).toBe("STATE_CONFLICT")
    expect(prior.clearBreakpoint).not.toHaveBeenCalled()
    expect(prior.readVariable).not.toHaveBeenCalled()
    const raced = driver("debugging", "paused", {
      setBreakpoint: vi.fn(async () => ok({ breakpoint: { ...point, alreadyExists: true } })),
      readRegisters: vi.fn(async () => ok({ registers: [{ name: "PC", value: "0x08001000" }] }))
    })
    expect((await runKeilPlan(raced, plan)).message).toMatch(/位置已变化/)
    expect(raced.clearBreakpoint).not.toHaveBeenCalled()
    const timeout = driver("debugging", "paused", {
      waitForStop: vi.fn(async () => fail("UVSOCK_TIMEOUT", "等待超时"))
    })
    expect((await runKeilPlan(timeout, plan)).error_code).toBe("UVSOCK_TIMEOUT")
    expect(timeout.readVariable).not.toHaveBeenCalled()
    expect(timeout.clearBreakpoint).toHaveBeenCalledTimes(1)
    const abort = new AbortController()
    const cancelled = driver("debugging", "paused", {
      waitForStop: vi.fn(async () => { abort.abort(); return fail("CANCELLED", "取消") })
    })
    const interrupted = await runKeilPlan(cancelled, plan, abort.signal)
    expect(interrupted.message).toMatch(/核对并清理/)
    expect(cancelled.clearBreakpoint).not.toHaveBeenCalled()
  })
})

describe("驱动真实进程通信和模拟停机", () => {
  const python = process.env.AMBAI_TEST_PYTHON || process.env.VIRTUAL_ENV && path.join(process.env.VIRTUAL_ENV, "Scripts", "python.exe")
    || path.join(ROOT, "out", "qa48-testenv", "Scripts", "python.exe")
  it.runIf(fs.existsSync(python))("并发握手和离线工程构建能结束，不接入设备或 UVSOCK", async () => {
    const client = new KeilDriverClient({ base: ROOT, resolvePython: () => python, resolveUv4: () => path.join(ROOT, "absent-uv4.exe") })
    try {
      const [first, second] = await Promise.all([client.status(), client.status()])
      expect(first.data.keil.state).toBe("disconnected")
      expect(second.ok).toBe(true)
      const build = await client.build({ project: "test.uvprojx", target: "APP" })
      expect(build.error_code).toBe("KEIL_NOT_RUNNING")
      expect(build.message).toContain("UV4.exe")
      expect((await client.enterDebug()).error_code).toBe("INVALID_PARAM")
    } finally { client.dispose() }
  }, 15000)

  it("等到实际停止且 PC 读数稳定后再返回，支持超时和取消", async () => {
    const client = new KeilDriverClient({ base: ROOT, resolvePython: () => "", resolveUv4: () => "" })
    const state = (substate: "paused" | "running") => okEnvelope({
      keil: { state: "debugging" as const, substate, detail: {} }, allowedCommands: [], instances: [],
      channel: { host: "", port: 0, portListening: false }
    }, "read_only", "debugging")
    const status = vi.spyOn(client, "status").mockResolvedValueOnce(state("running")).mockResolvedValue(state("paused"))
    const regs = vi.spyOn(client, "readRegisters")
      .mockResolvedValueOnce(okEnvelope({ registers: [{ name: "PC", value: "0x8000444" }] }))
      .mockResolvedValueOnce(okEnvelope({ registers: [{ name: "PC", value: "0x8000100" }, { name: "SP", value: "0x20000001" }] }))
      .mockResolvedValue(okEnvelope({ registers: [{ name: "PC", value: "0x8000100" }, { name: "SP", value: "0x20000010" }] }))
    const result = await client.waitForStop(3000)
    expect(result.data.pc).toBe("0x8000100")
    expect(regs).toHaveBeenCalledTimes(4)
    status.mockResolvedValue(state("running"))
    expect((await client.waitForStop(50)).error_code).toBe("UVSOCK_TIMEOUT")
    expect((await client.waitForStop(1000, AbortSignal.abort())).error_code).toBe("CANCELLED")
    expect(regs).toHaveBeenCalledTimes(4)
  })
})

describe("Keil 窗口截图匹配与阶段 3 静态验收", () => {
  it("按窗口标题匹配 UV4/µVision，并生成带元数据的截图名", () => {
    const windows = [
      { id: "w1", name: "APP - µVision" },
      { id: "w2", name: "UV4.exe" },
      { id: "w3", name: "Keil uVision5 - Demo" },
      { id: "w4", name: "Visual Studio Code" },
      { id: "w5", name: "Notepad" }
    ]
    expect(isKeilWindow("APP - µVision")).toBe(true)
    expect(isKeilWindow("UV4.exe")).toBe(true)
    expect(isKeilWindow("Visual Studio Code")).toBe(false)
    expect(matchKeilWindows(windows).map((w) => w.id)).toEqual(["w1", "w2", "w3"])
    expect(keilWindowProcess("UV4.exe")).toBe("UV4.exe")
    expect(keilWindowProcess("APP - µVision")).toBe("µVision")
    const date = new Date(2026, 11, 21, 9, 8, 7)
    const name = keilCaptureName("APP - µVision", date)
    expect(name).toContain("Keil-APP - µVision-20261221-090807")
    expect(keilCaptureName("a/b:c", date)).toContain("a b c")
  })

  it("调试工具只在硬件/上板场景装载；未装载的调试工具返回 TOOL_NOT_LOADED", async () => {
    const loads = loadToolGroups({ intent: "debug", role: "主助手" })
    const names = loads.tools.map((t) => t.name)
    for (const name of ["keil_enter_debug", "keil_read_variable", "keil_read_memory", "keil_set_breakpoint"]) {
      expect(names).toContain(name)
    }
    const edit = loadToolGroups({ intent: "edit", role: "主助手" })
    expect(edit.tools.map((t) => t.name)).not.toContain("keil_read_variable")
    const driver = {
      readVariable: vi.fn(async () => ok({ expression: "x", value: "1" }))
    } as unknown as KeilDriverPort
    const tools = new KeilTools(driver)
    const r = await tools.execute("keil_read_variable", { expression: "x" }, { project: project(), loaded: edit })
    expect(r.error_code).toBe("TOOL_NOT_LOADED")
    expect(driver.readVariable).not.toHaveBeenCalled()
    const allowed = await tools.execute("keil_read_variable", { expression: "x" }, { project: project(), loaded: loads })
    expect(allowed.ok).toBe(true)
    const bad = await tools.execute("keil_read_memory", { address: "0x20000000", length: 65537 }, { project: project(), loaded: loads })
    expect(bad.error_code).toBe("INVALID_PARAM")
    const badBreakpoint = await tools.execute("keil_set_breakpoint", { location: "main.c, 10" }, { project: project(), loaded: loads })
    expect(badBreakpoint.error_code).toBe("INVALID_PARAM")
  })

  it("源码静态核对：只读面板无写内存/写寄存器/任意命令入口；截图链路复用既有窗口 API", () => {
    const panel = fs.readFileSync(path.join(ROOT, "src/ui/agent/DebugSessionPanel.tsx"), "utf8")
    for (const banned of [/writeMemory/i, /writeRegister/i, /execCommand/i, /命令输入框/.source]) {
      expect(panel).not.toMatch(banned)
    }
    expect(panel).toContain("debugControlDisabled")
    expect(panel).toContain("keilDebugSnapshot")
    const main = fs.readFileSync(path.join(ROOT, "src/main/main.ts"), "utf8")
    expect(main).toContain('op==="agentKeilWindows"')
    expect(main).toContain('op==="agentKeilSnapshot"')
    const composer = fs.readFileSync(path.join(ROOT, "src/ui/agent/Composer.tsx"), "utf8")
    expect(composer).toContain('showExtra("keil")')
    const device = fs.readFileSync(path.join(ROOT, "src/ui/agent/Device.tsx"), "utf8")
    expect(device).toContain("checkedKeilPlan")
    expect(device).toContain("keilPlanRun")
    expect(device).not.toContain("switchMode")
    const workspace = fs.readFileSync(path.join(ROOT, "src/main/workspace.ts"), "utf8")
    expect(workspace).toContain('case "keilPlanRun"')
    expect(workspace).toContain('case "keilDebugControl"')
  })
})
