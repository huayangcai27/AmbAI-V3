import { describe, expect, it } from "vitest"
import { loadDriverSchema, loadForRound, validateToolCatalog } from "../src/main/toolGroups"
import { ACTION_TABLE, isActionId } from "../src/shared/permissions"
import {
  KEIL_TOOLS,
  MAX_SCHEMA_BYTES,
  MAX_TOOLS_PER_ROUND,
  isToolLoaded,
  loadToolGroups,
  toolSpecOf
} from "../src/shared/toolGroups"

describe("toolGroups 按场景装载", () => {
  it("schema.json 与共享工具清单/动作表一致", () => {
    const schema = loadDriverSchema()
    expect(validateToolCatalog(schema)).toEqual([])
    expect(schema.tools).toHaveLength(KEIL_TOOLS.length)
    for (const tool of KEIL_TOOLS) {
      expect(isActionId(tool.action)).toBe(true)
      expect(ACTION_TABLE[tool.action].risk).not.toBeUndefined()
    }
  })

  it("只读问答/编辑/验证/调试场景装载不同工具组", () => {
    const chat = loadToolGroups({ intent: "chat", role: "主助手" })
    expect(chat.groups).toEqual(["base", "analysis"])
    expect(chat.tools.map((tool) => tool.name)).toEqual(["keil_status", "keil_read_build_log"])
    expect(isToolLoaded(chat, "keil_build")).toBe(false)
    expect(isToolLoaded(chat, "keil_flash")).toBe(false)
    expect(isToolLoaded(chat, "keil_enter_debug")).toBe(false)

    const edit = loadToolGroups({ intent: "edit", role: "主助手" })
    expect(edit.groups).toEqual(["base", "edit"])
    expect(edit.panelIds).toContain("checkpoints")
    expect(isToolLoaded(edit, "keil_build")).toBe(false)

    const verify = loadToolGroups({ intent: "verify", role: "实施" })
    expect(verify.groups).toEqual(["base", "verify"])
    expect(isToolLoaded(verify, "keil_build")).toBe(true)
    expect(isToolLoaded(verify, "keil_flash")).toBe(false)
    expect(isToolLoaded(verify, "keil_enter_debug")).toBe(false)
    expect(verify.panelIds).toContain("build")

    const hardware = loadToolGroups({ intent: "debug", role: "实施" })
    expect(hardware.groups).toEqual(["base", "hardware"])
    for (const name of ["keil_status", "keil_enter_debug", "keil_set_breakpoint", "keil_read_variable", "keil_read_memory", "keil_flash"]) {
      expect(isToolLoaded(hardware, name)).toBe(true)
    }
    expect(hardware.tools.length).toBeLessThanOrEqual(MAX_TOOLS_PER_ROUND)
    expect(hardware.schemaBytes).toBeLessThanOrEqual(MAX_SCHEMA_BYTES)

    const project = loadToolGroups({ intent: "project", role: "主助手" })
    expect(project.groups).toEqual(["base", "project"])
    expect(isToolLoaded(project, "keil_flash")).toBe(false)
  })

  it("release 组不默认装载给模型；调试会话保持 hardware 组", () => {
    const release = loadToolGroups({ intent: "release", role: "主助手" })
    expect(release.groups).not.toContain("release")
    expect(release.tools.every((tool) => tool.group === "base")).toBe(true)

    const session = loadToolGroups({ intent: "chat", role: "主助手", hasDebugSession: true })
    expect(session.groups).toContain("hardware")
    expect(isToolLoaded(session, "keil_read_registers")).toBe(true)
  })

  it("复核/只读限制不装载写与硬件工具", () => {
    for (const ctx of [
      { intent: "debug" as const, role: "复核" },
      { intent: "verify" as const, role: "主助手", readOnly: true },
      { intent: "edit" as const, role: "主助手", discussionOnly: true }
    ]) {
      const loaded = loadToolGroups(ctx)
      expect(loaded.tools.every((tool) => tool.group === "base")).toBe(true)
      expect(isToolLoaded(loaded, "keil_build")).toBe(false)
      expect(isToolLoaded(loaded, "keil_flash")).toBe(false)
      expect(isToolLoaded(loaded, "keil_enter_debug")).toBe(false)
    }
  })

  it("loadForRound 返回目录校验结果，prompt 与工具一致", () => {
    const loaded = loadForRound({ intent: "verify", role: "主助手" })
    expect(loaded.catalogErrors).toEqual([])
    expect(loaded.prompt).toContain("keil_build")
    expect(loaded.prompt).not.toContain("keil_flash")
    expect(toolSpecOf("keil_read_memory")?.risk).toBe("read_only")
  })
})
