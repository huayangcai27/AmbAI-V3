import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  auditEntry,
  decide,
  ensureAllowed,
  loadRuleFile,
  saveRuleFile,
  setConfirmHandler,
  validateRuleFile
} from "../src/main/permissions"
import type { PermissionRuleFile } from "../src/shared/permissions"

const temps: string[] = []

function projectWithRules(rules?: unknown) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ambai-permissions-"))
  temps.push(root)
  if (rules !== undefined) {
    fs.mkdirSync(path.join(root, ".ambai"), { recursive: true })
    fs.writeFileSync(path.join(root, ".ambai", "permissions.json"), JSON.stringify(rules), "utf8")
  }
  return root
}

const SAMPLE_RULES: PermissionRuleFile = {
  version: 1,
  mode: "ask",
  rules: [
    { action: "project.build", mode: "auto" },
    { action: "agent.apply", mode: "auto", requireCheckpoint: true },
    { action: "keil.*", mode: "ask" }
  ],
  never: ["release.publish"]
}

afterEach(() => {
  setConfirmHandler(null)
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe("permissions 统一模型", () => {
  it("校验项目规则文件：合法通过，未知字段/非法值拒绝", () => {
    expect(validateRuleFile(SAMPLE_RULES).ok).toBe(true)
    expect(validateRuleFile({ version: 2 }).ok).toBe(false)
    expect(validateRuleFile({ version: 1, mode: "wat" }).ok).toBe(false)
    expect(validateRuleFile({ version: 1, extra: true }).ok).toBe(false)
    expect(validateRuleFile({ version: 1, rules: [{ action: "nope", mode: "auto" }] }).ok).toBe(false)
    expect(validateRuleFile({ version: 1, never: ["keil.*", "bad action"] }).ok).toBe(false)
    expect(validateRuleFile({ version: 1, rules: [{ action: "project.build", mode: "auto", x: 1 }] }).ok).toBe(false)
  })

  it("项目规则文件缺失/损坏回退 ask 而非 full；保存严格校验", () => {
    const empty = projectWithRules()
    expect(loadRuleFile(empty)).toMatchObject({ exists: false, invalid: false, rules: null })
    const decision = decide({ action: "project.write", projectRoot: empty })
    expect(decision.effectiveMode).toBe("ask")
    expect(decision.decision).toBe("ask")

    const broken = projectWithRules()
    fs.mkdirSync(path.join(broken, ".ambai"), { recursive: true })
    fs.writeFileSync(path.join(broken, ".ambai", "permissions.json"), "{not json", "utf8")
    const loaded = loadRuleFile(broken)
    expect(loaded.invalid).toBe(true)
    const fallback = decide({ action: "project.write", projectRoot: broken, globalMode: "ask" })
    expect(fallback.decision).toBe("ask")
    expect(fallback.ruleFileInvalid).toBe(true)
    for (const globalMode of ["auto","full"] as const)
      expect(decide({action:"agent.apply",projectRoot:broken,globalMode})).toMatchObject({decision:"ask",effectiveMode:"ask"})
    expect(fallback.effectiveMode).toBe("ask")

    const saved = saveRuleFile(broken, SAMPLE_RULES)
    expect(saved.invalid).toBe(false)
    expect(saved.rules?.mode).toBe("ask")
    expect(saveRuleFile(broken, { version: 1, mode: "bad" }).invalid).toBe(true)
  })

  it("Ask 档：只读放行，其余非只读逐次确认", () => {
    expect(decide({ action: "project.read", globalMode: "ask" })).toMatchObject({ decision: "allow", risk: "read_only" })
    for (const action of ["project.write", "agent.apply", "project.build", "keil.flash", "keil.enter_debug", "keil.debug.control", "release.local"]) {
      const result = decide({ action, globalMode: "ask" })
      expect(result.decision).toBe("ask")
      expect(result.effectiveMode).toBe("ask")
    }
  })

  it("自动档：工程内可逆动作放行，硬件/调试/远程/发布仍询问", () => {
    const auto = { globalMode: "auto" as const }
    for (const action of ["project.read", "project.write", "agent.apply", "project.build", "project.migration", "svn.local"]) {
      expect(decide({ action, ...auto }).decision).toBe("allow")
    }
    for (const action of ["keil.flash", "keil.enter_debug", "keil.debug.control", "keil.breakpoint", "release.local", "svn.remote", "keil.eraseAll"]) {
      expect(decide({ action, ...auto }).decision).toBe("ask")
    }
    expect(decide({ action: "agent.apply", ...auto }).requireCheckpoint).toBe(true)
  })

  it("完全访问档：放行但不可逆动作仍需确认，never 与硬边界不可突破", () => {
    const full = { globalMode: "full" as const }
    expect(decide({ action: "project.write", ...full }).decision).toBe("allow")
    for (const action of ["keil.flash", "keil.enter_debug", "keil.debug.control", "keil.breakpoint"])
      expect(decide({ action, ...full }).decision).toBe("ask")
    expect(decide({ action: "keil.eraseAll", ...full }).decision).toBe("ask")
    expect(decide({ action: "project.write", globalMode: "full", taskLimits: { readOnly: true } })).toMatchObject({ decision: "deny", source: "task-limit" })
    expect(decide({ action: "project.write", globalMode: "full", taskLimits: { discussionOnly: true } }).decision).toBe("deny")
    expect(decide({ action: "project.read", globalMode: "full", taskLimits: { readOnly: true } }).decision).toBe("allow")
    expect(decide({ action: "project.write", globalMode: "full", outsideProject: true })).toMatchObject({ decision: "deny", source: "hard-boundary" })
    expect(decide({ action: "project.write", globalMode: "full", rules: SAMPLE_RULES }).decision).toBe("ask")
    expect(decide({ action: "release.publish", globalMode: "full", rules: SAMPLE_RULES })).toMatchObject({ decision: "deny", source: "project-never" })
  })

  it("项目规则优先于档位：具体动作优先于通配，requireCheckpoint 透传", () => {
    const root = projectWithRules(SAMPLE_RULES)
    const build = decide({ action: "project.build", projectRoot: root, globalMode: "ask" })
    expect(build).toMatchObject({ decision: "allow", source: "project-rule", matchedRule: "project.build" })
    const apply = decide({ action: "agent.apply", projectRoot: root, globalMode: "ask" })
    expect(apply.decision).toBe("allow")
    expect(apply.requireCheckpoint).toBe(true)
    const flash = decide({ action: "keil.flash", projectRoot: root, globalMode: "full" })
    expect(flash).toMatchObject({ decision: "ask", source: "project-rule", matchedRule: "keil.*" })
    // 项目规则文件 mode=ask 覆盖全局 auto；全局 auto 仅在没有项目 mode 时生效。
    const write = decide({ action: "project.write", projectRoot: root, globalMode: "auto" })
    expect(write.decision).toBe("ask")
    expect(write.source).toBe("project-mode")
    const globalAuto = decide({ action: "project.write", globalMode: "auto" })
    expect(globalAuto.decision).toBe("allow")
    expect(globalAuto.source).toBe("mode")
  })

  it("ensureAllowed 无确认处理器时默认拒绝；确认回调决定结果；审计字段齐全", async () => {
    const noHandler = await ensureAllowed({ action: "keil.flash", globalMode: "ask" })
    expect(noHandler.allowed).toBe(false)
    expect(noHandler.decision.decision).toBe("deny")

    setConfirmHandler(() => true)
    const yes = await ensureAllowed({ action: "keil.flash", globalMode: "ask" }, { target: "APP" })
    expect(yes.allowed).toBe(true)
    expect(yes.confirmed).toBe(true)

    setConfirmHandler(() => false)
    const no = await ensureAllowed({ action: "keil.flash", globalMode: "ask" })
    expect(no.allowed).toBe(false)

    const audit = auditEntry(decide({ action: "project.build", globalMode: "ask" }), false)
    expect(audit).toMatchObject({ action: "project.build", risk: "project_write", decision: "ask", userChoice: false })
    expect(typeof audit.at).toBe("string")
  })
})
