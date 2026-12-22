/**
 * Keil 调试计划执行（阶段 3）：执行前校验 sidecar 状态，计划外的地址/命令一律拒绝。
 * 仅执行 capture/pause/run(文件+行+watch)；控制类动作的风险与确认由 workspace 的 permissions 判定。
 */

import path from "node:path"
import { failEnvelope, okEnvelope } from "./keilDriver"
import type { KeilDriverPort } from "./keilTools"
import type { KeilDebugPlan } from "../shared/keilPlan"
import type { KeilBreakpoint, KeilResult, KeilState } from "../shared/keilDriver"
import type { StopEvidence } from "./keilDriver"

type Snapshot = Record<string, unknown>

function pausedFailure(message: string): KeilResult<Snapshot> {
  return failEnvelope("STATE_CONFLICT", message, { risk: "debug_control", state: "debugging" })
}

async function resumeAndRead(
  driver: KeilDriverPort, plan: Extract<KeilDebugPlan, { action: "run" }>, point: KeilBreakpoint,
  location: string, signal?: AbortSignal
): Promise<KeilResult<Snapshot>> {
  const running = await driver.run(signal)
  if (!running.ok) return running as KeilResult<Snapshot>
  const stopped = await driver.waitForStop!(30000, signal)
  if (!stopped.ok) return stopped as KeilResult<Snapshot>
  const { pc, registers } = stopped.data
  // 只能确认停在断点地址，不能从 CNT 推断停止原因。Thumb 地址最低位是状态位。
  if (!pc || (Number(pc) & ~1) !== (Number(point.address) & ~1))
    return pausedFailure("停止位置 " + (pc || "未知") + " 与预期断点 " + point.address + " 不一致，未采集监视值。")
  const variables: unknown[] = []
  for (const expression of plan.watch) {
    const one = await driver.readVariable(expression, signal)
    if (!one.ok) return one as KeilResult<Snapshot>
    variables.push(one.data)
  }
  if (variables.length) {
    const after = await driver.readRegisters(signal)
    if (!after.ok) return after as KeilResult<Snapshot>
    const finalPc = (after.data as StopEvidence).registers?.find(r => /^(PC|R15)$/i.test(r.name))?.value
    if (!finalPc || (Number(finalPc) & ~1) !== (Number(pc) & ~1))
      return pausedFailure("采集变量过程中停止位置已变化，无法确认数据属于同一次暂停。")
  }
  return okEnvelope({ action: "run", location, breakpoint: point, pc, registers, variables, status: "paused", matchedBy: "pc" },
    "debug_control", "debugging")
}

async function collectReadings(
  driver: KeilDriverPort,
  action: "capture" | "pause",
  signal?: AbortSignal
): Promise<KeilResult<Snapshot>> {
  const registers = await driver.readRegisters(signal)
  if (!registers.ok) return registers as KeilResult<Snapshot>
  const breakpoints = await driver.listBreakpoints(signal)
  if (!breakpoints.ok) return breakpoints as KeilResult<Snapshot>
  return okEnvelope(
    {
      action,
      registers: (registers.data as { registers?: unknown })?.registers ?? [],
      breakpoints: (breakpoints.data as { breakpoints?: unknown })?.breakpoints ?? []
    },
    "read_only",
    "debugging"
  )
}

export async function runKeilPlan(
  driver: KeilDriverPort,
  plan: KeilDebugPlan,
  signal?: AbortSignal
): Promise<KeilResult<Snapshot>> {
  const status = await driver.status(signal)
  if (!status.ok) return status as KeilResult<Snapshot>
  const keil = ((status.data as { keil?: { state?: string; substate?: string | null } })?.keil ?? {}) as {
    state?: string
    substate?: string | null
  }
  const currentState = (status.state ?? "ready") as KeilState
  const risk = plan.action === "capture" ? "read_only" : "debug_control"
  if (keil.state !== "debugging") {
    return failEnvelope("STATE_CONFLICT", "当前不在 Keil 调试会话中，无法执行调试计划", {
      risk,
      state: currentState,
      nextActions: [{ code: "enter_debug", label: "先在 Keil 中进入调试会话", tool: "keil_enter_debug" }]
    })
  }
  if (plan.action === "capture") {
    if (keil.substate !== "paused")
      return failEnvelope("STATE_CONFLICT", "目标正在运行；请选择“暂停并采集”或先暂停", {
        risk,
        state: "debugging",
        nextActions: [{ code: "pause", label: "暂停后重新采集", tool: "keil_pause" }]
      })
    return collectReadings(driver, "capture", signal)
  }
  if (plan.action === "pause") {
    if (keil.substate !== "running")
      return failEnvelope("STATE_CONFLICT", "目标未在运行，无需暂停；可摘录当前暂停快照", {
        risk,
        state: "debugging",
        nextActions: [{ code: "capture", label: "摘录当前暂停快照", tool: "keil_debug_snapshot" }]
      })
    const paused = await driver.pause(signal)
    if (!paused.ok) return paused as KeilResult<Snapshot>
    return collectReadings(driver, "pause", signal)
  }
  // run：暂停态设置一次性断点后继续运行
  if (keil.substate !== "paused")
    return failEnvelope("STATE_CONFLICT", "运行至断点前需要先暂停在起始位置", {
      risk,
      state: "debugging",
      nextActions: [{ code: "pause", label: "先暂停程序", tool: "keil_pause" }]
    })
  const base = path.posix.basename(plan.file.replaceAll("\\", "/")).replace(/\.[^.]+$/, "")
  if (!/^[A-Za-z_]\w*$/.test(base))
    return failEnvelope("INVALID_PARAM", "当前文件的文件名无法生成 Keil 断点位置（需 ASCII 标识符文件名）", {
      risk,
      state: "debugging",
      nextActions: [{ code: "manual_breakpoint", label: "在 Keil 中手动设置断点，或选择其他源文件" }]
    })
  const location = `${base}:${plan.line}`
  if (!driver.waitForStop) return pausedFailure("当前驱动不支持等待断点，请更新驱动。")
  const prior = await driver.listBreakpoints(signal)
  if (!prior.ok) return prior as KeilResult<Snapshot>
  const existing = (prior.data as { breakpoints: KeilBreakpoint[] }).breakpoints
  if (!Array.isArray(existing)) return pausedFailure("未取得原断点列表，已停止执行。")
  const breakpoint = await driver.setBreakpoint(location, false, signal)
  if (!breakpoint.ok) return breakpoint as KeilResult<Snapshot>
  const point = (breakpoint.data as { breakpoint?: KeilBreakpoint }).breakpoint
  if (!point || !point.enabled || point.type !== "execute" || !Number.isInteger(point.number) ||
      !/^0x[\da-f]{1,8}$/i.test(point.address))
    return pausedFailure("未取得已启用的断点编号和地址，请在 Keil 检查断点列表。")
  const owned = !point.alreadyExists && !existing.some(row => row.number === point.number || Number(row.address) === Number(point.address))
  let result: KeilResult<Snapshot>
  try {
    result = await resumeAndRead(driver, plan, point, location, signal)
  } catch (error) {
    result = pausedFailure(String(error))
  }
  if (!owned) return result
  // 取消后不再发起控制。其他路径只在暂停且断点身份未变时移除本轮新建的条目。
  const pending = "请在 Keil 核对并清理临时断点 #" + point.number + "（" + location + "）。"
  if (!signal?.aborted) {
    const listed = await driver.listBreakpoints(signal)
    if (listed.ok) {
      const current = (listed.data as { breakpoints: KeilBreakpoint[] }).breakpoints.find(b => b.number === point.number)
      if (!current) return result
      if (current.address === point.address && current.location === point.location && current.type === point.type &&
          current.enabled === point.enabled && current.cntRaw === point.cntRaw) {
        const cleared = await driver.clearBreakpoint(point.number, signal)
        if (cleared.ok) return result
      }
    }
  }
  if (!result.ok) return { ...result, message: result.message + " " + pending }
  return failEnvelope("STATE_CONFLICT", "已采集数据。" + pending, {
    data: result.data, risk: "debug_control", state: "debugging"
  })
}
