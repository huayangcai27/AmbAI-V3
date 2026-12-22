/** Keil 驱动层共享契约：状态、错误码、统一返回封套（§2.3、§6.4）。 */

import type { RiskLevel } from "./permissions"

export const DRIVER_PROTOCOL_VERSION = 1
export const DRIVER_VERSION = "0.1.0-stage1"

export const KEIL_STATES = [
  "disconnected",
  "ready",
  "building",
  "flashing",
  "entering",
  "debugging",
  "exiting",
  "error"
] as const

export type KeilState = (typeof KEIL_STATES)[number]
export type KeilSubstate = "running" | "paused"

export const KEIL_ERROR_CODES = [
  "KEIL_NOT_RUNNING",
  "UVSOCK_DISABLED",
  "PORT_CLOSED",
  "UVSOCK_TIMEOUT",
  "KEIL_LOST",
  "KEIL_MULTI_INSTANCE",
  "STATE_CONFLICT",
  "INVALID_PARAM",
  "BP_PARSE_OR_REJECTED",
  "BP_NOT_FOUND",
  "PARSE_FAILED",
  "UV4_TIMEOUT",
  "UV4_BUILD_FAILED",
  "UV4_FLASH_FAILED",
  "DRIVER_UNAVAILABLE",
  "DRIVER_PROTOCOL_MISMATCH",
  "CANCELLED",
  "PERMISSION_ASK_NEEDED",
  "PERMISSION_DENIED",
  "TOOL_NOT_LOADED",
  "CHECKPOINT_FAILED",
  "CHECKPOINT_CONFLICT",
  "INTERNAL_ERROR"
] as const

export type KeilErrorCode = (typeof KEIL_ERROR_CODES)[number]

export const RECOVERABLE_ERROR_CODES: KeilErrorCode[] = [
  "KEIL_NOT_RUNNING",
  "UVSOCK_DISABLED",
  "PORT_CLOSED",
  "UVSOCK_TIMEOUT",
  "KEIL_LOST",
  "KEIL_MULTI_INSTANCE",
  "BP_PARSE_OR_REJECTED",
  "BP_NOT_FOUND",
  "UV4_TIMEOUT",
  "CHECKPOINT_CONFLICT",
  "DRIVER_UNAVAILABLE",
  "DRIVER_PROTOCOL_MISMATCH",
  "PERMISSION_ASK_NEEDED"
]

export interface NextAction {
  code: string
  label: string
  tool?: string | null
  args?: Record<string, unknown>
}

export interface KeilResult<T = unknown> {
  ok: boolean
  error_code: KeilErrorCode | null
  message: string
  next_actions: NextAction[]
  risk: RiskLevel
  state: KeilState
  data: T
  diagnostics: Record<string, unknown> | null
}

export interface DriverRequest {
  id: number | string | null
  method: string
  params?: Record<string, unknown>
}

export interface KeilStatusData {
  keil: { state: KeilState; substate: KeilSubstate | null; detail: Record<string, unknown> }
  allowedCommands: string[]
  instances: { pid: number; name: string }[]
  channel: { host: string; port: number; portListening: boolean | null }
}

export interface KeilBuildData {
  exitCode: number
  timedOut: boolean
  logPath: string
  target: string
  flag: string
  elapsedSeconds: number
  diagnostics: { severity: string; file: string; line: number; message: string; code?: string }[]
  warnings: number
  errors: number
  logTail: string
}

export interface KeilBreakpoint {
  number: number
  alreadyExists?: boolean
  type: "execute" | "data"
  address: string
  location: string
  cntRaw: number | null
  enabled: boolean
  raw: string
}

export function isRecoverableError(code: string | null | undefined): code is KeilErrorCode {
  return !!code && (RECOVERABLE_ERROR_CODES as string[]).includes(code)
}

export function isValidKeilEnvelope<T>(value: KeilResult<T>): boolean {
  if (typeof value.ok !== "boolean") return false
  if (value.ok) {
    if (value.error_code !== null) return false
  } else if (!value.error_code || !(KEIL_ERROR_CODES as readonly string[]).includes(value.error_code)) {
    return false
  }
  if (!Array.isArray(value.next_actions)) return false
  if (!KEIL_STATES.includes(value.state)) return false
  if (isRecoverableError(value.error_code) && value.next_actions.length === 0) return false
  return true
}
