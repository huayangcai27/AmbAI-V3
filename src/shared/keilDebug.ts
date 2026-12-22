/** 只读调试面板的状态守卫与按钮禁用逻辑（与 sidecar 状态机守卫保持一致）。 */

export type KeilDebugStatus = { state?: string; substate?: string | null }

export type KeilDebugCommand =
  | "enter"
  | "exit"
  | "run"
  | "pause"
  | "reset"
  | "step"
  | "set_breakpoint"
  | "clear_breakpoint"
  | "list_breakpoints"
  | "read_variable"
  | "read_registers"
  | "read_memory"

export const DEBUG_COMMAND_LABELS: Record<KeilDebugCommand, string> = {
  enter: "进入调试",
  exit: "退出调试",
  run: "继续运行",
  pause: "暂停",
  reset: "复位",
  step: "单步（指令）",
  set_breakpoint: "设置断点",
  clear_breakpoint: "清除断点",
  list_breakpoints: "读取断点",
  read_variable: "读取变量",
  read_registers: "读取寄存器",
  read_memory: "读取内存"
}

/** 需要写/控制的调试动作（需确认、风险 debug_control / hardware_write）。 */
export const DEBUG_WRITE_COMMANDS: KeilDebugCommand[] = [
  "enter",
  "exit",
  "run",
  "pause",
  "reset",
  "step",
  "set_breakpoint",
  "clear_breakpoint"
]

export function debugControlDisabled(status: KeilDebugStatus | undefined, command: KeilDebugCommand): boolean {
  const state = status?.state ?? "disconnected"
  const substate = status?.substate ?? null
  const debugging = state === "debugging"
  const paused = debugging && substate === "paused"
  const running = debugging && substate === "running"
  switch (command) {
    case "enter":
      return !status?.state || !["ready", "disconnected", "error"].includes(state)
    case "exit":
      return !debugging
    case "run":
      return !paused
    case "pause":
      return !running
    case "reset":
    case "step":
    case "set_breakpoint":
    case "clear_breakpoint":
    case "list_breakpoints":
    case "read_variable":
    case "read_registers":
    case "read_memory":
      return !paused
    default:
      return true
  }
}

/** 面板控制映射到权限动作与风险。 */
export function debugCommandPermission(command: KeilDebugCommand): {
  action: "keil.enter_debug" | "keil.debug.control"
  risk: "hardware_write" | "debug_control"
} {
  if (command === "enter") return { action: "keil.enter_debug", risk: "hardware_write" }
  return { action: "keil.debug.control", risk: "debug_control" }
}
