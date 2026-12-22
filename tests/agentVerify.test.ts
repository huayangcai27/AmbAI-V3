import { beforeEach, expect, it, vi } from "vitest"
import type { Project } from "../src/shared/types"
import type { Store } from "../src/main/store"
import type { Worker } from "../src/main/tools"
import { verificationApproval, verifyAgent } from "../src/main/agentVerify"
import { build } from "../src/main/build"
import { runReport } from "../src/main/reports"
import type { KeilBuildPort } from "../src/main/keilDriver"

vi.mock("../src/main/build", async (original) => ({
  ...await original<typeof import("../src/main/build")>(),
  build: vi.fn(async ({ p }: { p: Project }) => ({ id: p.active, passed: true, warnings: 0, source: "test" })),
  validateBuild: vi.fn(async () => "image")
}))
vi.mock("../src/main/reports", () => ({
  benchPlans: () => [],
  runReport: vi.fn(),
  requireCurrentReplay: async () => "replay"
}))

// 两个角色同名且各有独立命令。借用仓内普通配置文件生成授权指纹，无实际编译、设备访问。
function setup() {
  const roles = ["app", "iap"]
  const p = {
    title: "合成双目标", root: process.cwd(), active: "app", files: ["shared.h", "uart.h", "main.h"],
    targets: roles.map((id, i) => ({
      id, backend: "AC5", flashLength: i ? 0x3000 : 0x3c000, device: "AT32F423CCT7", label: "Board", groups: [],
      project: i ? "tsconfig.json" : "package.json", hooks: ["hook-" + id],
      flashOrigin: i ? 0x08000000 : 0x08004000
    })),
    product: {
      schema: 2, model: "AMB100-TX", description: "PDU测温", chip: "AT32F423CCT7",
      bindings: roles.map(role => ({ role, targetId: role, source: "manifest" }))
    }
  } as unknown as Project
  const worker = { run: async () => p, tools: {} } as unknown as Worker
  const store = { lastBuild: vi.fn(), folder: vi.fn(), record: vi.fn() } as unknown as Store
  // 构建在 mock 中直接返回，驱动端口只需满足接口；验证链不再需要 GDB/Renode。
  const driver = { build: vi.fn(), flash: vi.fn() } as unknown as KeilBuildPort
  return {
    p, worker, store, driver, files: ["shared.h"], signal: new AbortController().signal, log: vi.fn(),
    trusted: true, ...verificationApproval(p)
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(runReport).mockResolvedValue({
    passed: true, plan: "合成回归", cases: [{ ok: true }]
  } as Awaited<ReturnType<typeof runReport>>)
})

it("确认框列出两个角色及命令，缺少配对授权或更换命令均不执行构建", async () => {
  const ctx = setup()
  expect(ctx.details).toMatch(/APP.*Board[\s\S]*hook-app[\s\S]*IAP.*Board[\s\S]*hook-iap/)
  expect((await verifyAgent({ ...ctx, partnerKey: undefined })).summary).toContain("同时授权")
  ctx.p.targets[1].hooks = ["changed"]
  expect((await verifyAgent(ctx)).summary).toContain("重新核对")
  expect(build).not.toHaveBeenCalled()
})

it("双目标分别使用各自授权，配对回归失败保留用例和实测值", async () => {
  const ctx = setup()
  vi.mocked(runReport).mockResolvedValueOnce({
    passed: false, scope: "合成回归", cases: [{ ok: false, name: "toggle", expected: "500", actual: "1000" }]
  } as Awaited<ReturnType<typeof runReport>>)
  const stages:string[]=[]
  const result = await verifyAgent({...ctx,onStage:text=>stages.push(text)})
  expect(stages).toEqual([expect.stringMatching(/^编译 IAP/),expect.stringMatching(/^编译 APP/),"双固件软件回归"])
  expect(vi.mocked(build).mock.calls.map(([job, action]) => [job.p.active, job.trustedKey, action])).toEqual([
    ["iap", ctx.partnerKey, "rebuild"], ["app", ctx.trustedKey, "rebuild"]
  ])
  expect(result.passed).toBe(false)
  expect(result.summary).toContain("toggle，预期 500，实际 1000")
})

it("缺少适用的模拟串口计划时不允许报告全部通过，启动代码变更改为提示在 Keil 中确认真实现象", async () => {
  const ctx = setup()
  const result = await verifyAgent({ ...ctx, files: ["uart.h", "main.h"] })
  expect(result.passed).toBe(false)
  expect(result.summary).toMatch(/部分通过.*模拟串口未验/)
  expect(result.summary).not.toMatch(/Renode/)
  expect(result.summary).toContain("启动代码变更")
  expect((await verifyAgent(ctx)).passed).toBe(true)
})
