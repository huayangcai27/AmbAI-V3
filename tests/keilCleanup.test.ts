import fs from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { KEIL_TOOLS } from "../src/shared/toolGroups"

const root = path.resolve(__dirname, "..")
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8")
const exists = (rel: string) => fs.existsSync(path.join(root, rel))

function walk(dir: string, out: string[] = []) {
  for (const item of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, item.name)
    if (item.isDirectory()) walk(rel, out)
    else out.push(rel)
  }
  return out
}

describe("阶段 5 清理收口（纸面验收）", () => {
  it("旧驱动/IDE 主进程模块与 Renode/GCC 模板已移出源码树", () => {
    for (const rel of [
      "src/main/debug.ts",
      "src/main/debugAccess.ts",
      "src/main/jlink.ts",
      "src/main/flash.ts",
      "src/main/readback.ts",
      "src/main/keilImages.ts",
      "src/main/managed.ts",
      "src/main/keilOptions.ts",
      "src/main/language.ts",
      "src/shared/debugPlan.ts",
      "services/platforms/at32f423cct7.repl",
      "services/platforms/devices.py",
      "services/platforms/uart.py",
      "services/platforms/rs485.py",
      "services/model_input.py"
    ]) {
      expect(exists(rel), rel + " 应已移出").toBe(false)
    }
    const pkg = JSON.parse(read("package.json"))
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }
    expect(deps["monaco-editor"]).toBeUndefined()
    expect(deps["dockview-react"]).toBeUndefined()
  })

  it("src 与 services 无旧路径残留（历史 Docs 除外）", () => {
    const pattern =
      /jlink|JLink|renode|Renode|\bgdb\b|GDB|monaco|TargetPages|target-options|eraseMain|verifyImage|saveOptimization|parseProfile|clangd|compile_commands/i
    const hits: string[] = []
    for (const base of ["src", "services"]) {
      for (const rel of walk(base)) {
        if (!/\.(ts|tsx|js|mjs|css|html|py|json|cjs)$/i.test(rel)) continue
        const lines = read(rel).split(/\r?\n/)
        lines.forEach((line, index) => {
          if (pattern.test(line)) hits.push(`${rel}:${index + 1}: ${line.trim().slice(0, 100)}`)
        })
      }
    }
    expect(hits).toEqual([])
  })

  it("工具清单三方一致：schema.json ↔ 共享 KEIL_TOOLS（agentRoles 使用同一份）", () => {
    const schema = JSON.parse(read("services/keil_driver/schema.json"))
    const names = (schema.tools as { name: string }[]).map((t) => t.name).sort()
    expect(names).toEqual(KEIL_TOOLS.map((t) => t.name).sort())
    expect(names).toHaveLength(16)
    // A宝 的导航面板清单与界面 toolItems 对应，且不包含检查点回滚/写内存/写寄存器工具
    expect(read("src/main/agentRoles.ts")).toMatch(/NAV_TOOLS[\s\S]*"keilTree"[\s\S]*"checkpoints"/)
    expect(names).not.toEqual(expect.arrayContaining(["keil_checkpoint_rollback"]))
    expect(names).not.toEqual(expect.arrayContaining(["keil_write_memory"]))
    expect(names).not.toEqual(expect.arrayContaining(["keil_write_register"]))
  })

  it("worker.py 已移除仿真输入 op，保留的 op 仍可查", () => {
    const worker = read("services/worker.py")
    expect(worker).not.toMatch(/simulationInputs|model_input/)
    for (const op of [
      "inspect",
      "fingerprint",
      "inventory",
      "ports",
      "replay",
      "bench",
      "simulation",
      "find",
      "environment",
      "library",
      "svnTeam",
      "svd",
      "catalog",
      "hostCheck",
      "productReplay",
      "pointTable",
      "projectCreate",
      "schematic",
      "standard",
      "productDraft",
      "productStage",
      "migrationApply",
      "copyPreview",
      "copyCreate",
      "copyVerify"
    ]) {
      expect(worker, op).toContain(`"${op}"`)
    }
  })

  it("确认对话框统一由 permissions.ts 渲染（业务层无直接确认弹框）", () => {
    const permissions = read("src/main/permissions.ts")
    expect(permissions).toContain("export function setConfirmHandler")
    expect(permissions).toContain("export async function requestConfirm")
    const allowed = new Set(["src/main/main.ts"]) // main.ts 仅保留 confirmHandler 的 dialog 渲染与窗口关闭提示
    for (const rel of walk("src/main")) {
      if (!/\.ts$/.test(rel) || allowed.has(rel) || rel === "src/main/permissions.ts") continue
      expect(read(rel), rel).not.toMatch(/showMessageBox/)
    }
    // main.ts 中除 confirmHandler 与关闭窗口提示外不得新增业务确认框
    const main = read("src/main/main.ts")
    expect((main.match(/showMessageBox/g) || []).length).toBeLessThanOrEqual(2)
    expect(read("src/main/workspace.ts")).toContain("requestConfirm(")
  })

  it("契约测试与阶段文档齐备", () => {
    for (const file of [
      "tests/checkpoints.test.ts",
      "tests/permissions.test.ts",
      "tests/toolGroups.test.ts",
      "tests/keilDriver.test.ts",
      "tests/keilBuild.test.ts",
      "tests/keilTools.test.ts",
      "tests/keilDebug.test.ts",
      "tests/keil-ui.mjs",
      "tests/keilCleanup.test.ts",
      "Docs/KeilDriverRefactor/README.md",
      "Docs/KeilDriverRefactor/stage0.md",
      "Docs/KeilDriverRefactor/stage1.md",
      "Docs/KeilDriverRefactor/stage2.md",
      "Docs/KeilDriverRefactor/stage3.md",
      "Docs/KeilDriverRefactor/stage4.md"
    ]) {
      expect(exists(file), file).toBe(true)
    }
  })
})
