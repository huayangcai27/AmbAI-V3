import { describe, expect, it } from "vitest"
import { loadDriverSchema, validateToolCatalog } from "../src/main/toolGroups"
import {
  DRIVER_PROTOCOL_VERSION,
  KEIL_ERROR_CODES,
  KEIL_STATES,
  RECOVERABLE_ERROR_CODES,
  isRecoverableError,
  isValidKeilEnvelope,
  type KeilResult
} from "../src/shared/keilDriver"

describe("keilDriver 封套与驱动 schema", () => {
  it("schema 与 TS 错误码/状态一致", () => {
    const schema = loadDriverSchema()
    expect(schema.protocol).toBe(DRIVER_PROTOCOL_VERSION)
    expect(schema.errorCodes).toEqual([...KEIL_ERROR_CODES])
    expect(schema.states).toEqual([...KEIL_STATES])
    expect(validateToolCatalog(schema)).toEqual([])
  })

  it("封套校验：ok=true 无 error_code；可恢复错误必须有 next_actions", () => {
    const base: KeilResult = {
      ok: true,
      error_code: null,
      message: "",
      next_actions: [],
      risk: "read_only",
      state: "ready",
      data: {},
      diagnostics: null
    }
    expect(isValidKeilEnvelope(base)).toBe(true)
    expect(isValidKeilEnvelope({ ...base, ok: false, error_code: null })).toBe(false)
    expect(isValidKeilEnvelope({ ...base, ok: false, error_code: "NOT_A_CODE" } as unknown as KeilResult)).toBe(false)
    expect(isValidKeilEnvelope({ ...base, ok: false, error_code: "KEIL_NOT_RUNNING", next_actions: [] })).toBe(false)
    expect(
      isValidKeilEnvelope({
        ...base,
        ok: false,
        error_code: "KEIL_NOT_RUNNING",
        risk: "hardware_write",
        state: "disconnected",
        next_actions: [{ code: "enable_uvsock", label: "开启 UVSOCK", tool: null }]
      })
    ).toBe(true)
    for (const code of RECOVERABLE_ERROR_CODES) {
      expect(isRecoverableError(code)).toBe(true)
    }
    expect(isRecoverableError("INVALID_PARAM")).toBe(false)
  })
})
