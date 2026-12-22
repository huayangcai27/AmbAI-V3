import fs from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  failEnvelope,
  normalizeDriverResponse,
  okEnvelope,
  parseKeilDiagnostics,
  uv4ExitOutcome
} from "../src/main/keilDriver"

const ROOT = path.resolve(__dirname, "..")

describe("Keil 构建日志解析与 UV4 退出码映射（阶段 2）", () => {
  it("退出码 0/1 成功、2 错误、>=3 不完整、-1/超时 归为超时", () => {
    expect(uv4ExitOutcome("build", 0, false)).toEqual({ passed: true, error_code: null })
    expect(uv4ExitOutcome("build", 1, false)).toEqual({ passed: true, error_code: null })
    expect(uv4ExitOutcome("build", 2, false)).toEqual({ passed: false, error_code: "UV4_BUILD_FAILED" })
    expect(uv4ExitOutcome("build", 3, false)).toEqual({ passed: false, error_code: "UV4_BUILD_FAILED" })
    expect(uv4ExitOutcome("build", 0, true)).toEqual({ passed: false, error_code: "UV4_TIMEOUT" })
    expect(uv4ExitOutcome("build", -1, false)).toEqual({ passed: false, error_code: "UV4_TIMEOUT" })
    expect(uv4ExitOutcome("flash", 2, false)).toEqual({ passed: false, error_code: "UV4_FLASH_FAILED" })
    expect(uv4ExitOutcome("flash", 1, false)).toEqual({ passed: true, error_code: null })
  })

  it("解析 armcc 与 armclang 两种诊断格式并忽略普通日志行", () => {
    const log = [
      "*** Using Compiler 'V5.06 update 7 (build 960)', folder: 'C:\\Keil_v5\\ARM\\ARMCC\\bin'",
      "Build target 'APP'",
      "..\\Src\\main.c(42): error:  #20: identifier \"foo\" is undefined",
      "..\\Src\\main.c(43): warning:  #177-D: variable \"x\" was declared but never referenced",
      "src/uart.c:17:5: error: use of undeclared identifier 'baud'",
      "src/uart.c:18:9: note: did you mean 'baudrate'?",
      "linking...",
      "APP\\APP.axf: Error: L6218E: Undefined symbol foo (referred from main.o).",
      "0 Error(s), 1 Warning(s)."
    ].join("\r\n")
    const rows = parseKeilDiagnostics(log)
    expect(rows.map((r) => [r.file, r.line, r.severity])).toEqual([
      ["..\\Src\\main.c", 42, "error"],
      ["..\\Src\\main.c", 43, "warning"],
      ["src/uart.c", 17, "error"],
      ["src/uart.c", 18, "note"]
    ])
    expect(rows[0].message).toContain("foo")
    expect(rows[1].code).toBe("#177-D")
    expect(rows[2].column).toBe(5)
  })

  it("成功/失败封套字段完整，可恢复错误必须带 next_actions", () => {
    const ok = okEnvelope({ exitCode: 0 })
    expect(ok).toMatchObject({ ok: true, error_code: null, next_actions: [], risk: "read_only", state: "ready" })
    const fail = failEnvelope("UV4_TIMEOUT", "超时")
    expect(fail.ok).toBe(false)
    expect(fail.next_actions.length).toBeGreaterThan(0)
    const mismatch = normalizeDriverResponse({ id: 3, ok: true, error_code: null, message: "", next_actions: [], risk: "read_only", state: "ready", data: {}, diagnostics: null })
    expect(mismatch.ok).toBe(true)
    // 可恢复错误（如 UV4_TIMEOUT）缺少 next_actions 时按封套契约不合法
    const broken = normalizeDriverResponse({ id: 4, ok: false, error_code: "UV4_TIMEOUT", message: "x", next_actions: [], risk: "project_write", state: "error", data: {}, diagnostics: null })
    expect(broken.ok).toBe(false)
    expect(broken.error_code).toBe("DRIVER_PROTOCOL_MISMATCH")
    expect(normalizeDriverResponse("not json").error_code).toBe("DRIVER_PROTOCOL_MISMATCH")
  })
})

describe("阶段 2 纸面验收：单工具链与主进程接入", () => {
  const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8")

  it("build.ts 不再引用 GCC/CMake/Ninja/arm-none-eabi/armclang/compile_commands", () => {
    const source = read("src/main/build.ts")
    for (const token of [/cmake/i, /ninja/i, /gcc/i, /arm-none-eabi/i, /armclang/i, /compile_commands/i]) {
      expect(source, String(token)).not.toMatch(token)
    }
    // 仍保留 UV4/AC5 单路径与产物登记
    expect(source).toContain("driver.build(")
    expect(source).toContain("validateBuild")
    expect(source).toContain("checkKeilLog")
  })

  it("agentVerify.ts 不再引用 Renode/GDB/boot() 启动步骤", () => {
    const source = read("src/main/agentVerify.ts")
    expect(source).not.toMatch(/renode/i)
    expect(source).not.toMatch(/gdb/i)
    expect(source).not.toMatch(/\bboot\s*\(/)
    expect(source).toContain("driver: KeilBuildPort")
    expect(source).toContain("driver,")
    const service = read("src/main/agentService.ts")
    expect(service).toContain("driver: this.ctx.keil ?? NO_KEIL_DRIVER")
  })

  it("ToolName 不再包含被删除的旧工具，workspace/main 走 keilDriver 单入口", () => {
    const types = read("src/shared/types.ts")
    expect(types).toMatch(/export type ToolName\s*=\s*"python"\s*\|\s*"uv4"\s*\|\s*"svn"\s*\|\s*"codex"/)
    const workspace = read("src/main/workspace.ts")
    for (const op of ['case "keilStatus"', 'case "keilBuild"', 'case "keilFlash"', 'case "keilReadBuildLog"']) {
      expect(workspace).toContain(op)
    }
    expect(workspace).toContain("ensureAllowed(")
    expect(workspace).toContain("checkpointStore.rollback")
    const main = read("src/main/main.ts")
    expect(main).toContain("new KeilDriverClient(")
    expect(main).toContain("setConfirmHandler(")
  })

  it("agentChanges.apply 写前记录检查点、写后提交，创建失败不写文件", () => {
    const source = read("src/main/agentChanges.ts")
    expect(source).toContain("checkpoints.record(")
    expect(source).toContain("checkpoints.commit(")
    expect(source.indexOf("checkpoints.record(")).toBeLessThan(source.indexOf("writeVerified(p, backup, disk, data)"))
  })
})
