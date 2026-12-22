// 阶段 4 去 IDE 化纸面验收：单窗口启动、KeilBar 确认边界、只读工程树、构建日志、调试面板禁用逻辑、
// 权限档位/项目规则/检查点界面接入。纯静态检查 + 共享纯函数动态断言，可直接 `node tests/keil-ui.mjs`。
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8")
const exists = (rel) => fs.existsSync(path.join(root, rel))

function walk(dir, out = []) {
  for (const item of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, item.name)
    if (item.isDirectory()) walk(rel, out)
    else out.push(rel)
  }
  return out
}

let checks = 0
function check(name, fn) {
  fn()
  checks++
  console.log("PASS " + name)
}

// 1) 单窗口启动路径与旧 IDE 残留
check("单窗口启动：index.html → bootstrap → agent/App.tsx", () => {
  const html = read("src/ui/index.html")
  assert.match(html, /bootstrap/)
  const boot = read("src/ui/bootstrap.ts")
  assert.match(boot, /\.\/agent\/App/)
  assert.ok(!/monaco/i.test(boot))
  assert.ok(!/switchMode|toIDE|open-ide/.test(boot))
  const main = read("src/main/main.ts")
  assert.match(main, /new Surfaces\(\s*"agent"/)
  const surfaces = read("src/main/surfaces.ts")
  assert.match(surfaces, /this\.bind\("agent", main\.webContents\)/)
  assert.ok(!/windows\.detached|"ide"/.test(surfaces))
  assert.ok(!/switchMode|toIDE|open-ide/.test(read("src/shared/agent.ts")))
})

check("src 与 package.json 无 monaco/dockview 与旧 IDE 模块引用", () => {
  const pkg = JSON.parse(read("package.json"))
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }
  assert.equal(deps["monaco-editor"], undefined)
  assert.equal(deps["dockview-react"], undefined)
  const files = walk("src")
  const bad = []
  for (const rel of files) {
    if (!/\.(ts|tsx|css|html)$/.test(rel)) continue
    const text = read(rel)
    if (/from\s+["'][^"']*(monaco-editor|dockview-react|\.\/DebugPlan|\.\.\/DebugPlan)/.test(text)) bad.push(rel)
    if (/\b(switchMode|toIDE|open-ide)\b/.test(text)) bad.push(rel)
  }
  assert.deepEqual(bad, [])
  for (const removed of [
    "src/ui/Workspace.tsx",
    "src/ui/Editor.tsx",
    "src/ui/TargetPages.tsx",
    "src/ui/Panels.tsx",
    "src/ui/Inspect.tsx",
    "src/ui/quickDebug.ts",
    "src/ui/commands.tsx"
  ]) {
    assert.equal(exists(removed), false, removed + " 应已移出")
  }
  // 已移除模块的残留 import 不得回流
  for (const rel of files) {
    if (!/\.(ts|tsx)$/.test(rel)) continue
    const text = read(rel)
    assert.ok(
      !/from\s+["'][^"']*(\.\/Workspace|\.\/Editor|\.\/TargetPages|\.\/Panels|\.\/Inspect|\.\/quickDebug|\.\/commands)["']/.test(text),
      rel + " 仍引用已移除 IDE 模块"
    )
  }
})

// 2) 面板与入口
check("toolItems 含 Keil 工程树/构建日志/任务检查点/调试会话入口", () => {
  const items = read("src/ui/agent/toolItems.ts")
  for (const id of ["keilTree", "build", "checkpoints", "debug", "device"]) {
    assert.match(items, new RegExp(`id: "${id}"`), id)
  }
  const tools = read("src/ui/agent/Tools.tsx")
  for (const comp of ["<KeilTree", "<BuildLog", "<Checkpoints", "<DebugSessionPanel", "<Device"]) {
    assert.ok(tools.includes(comp), comp)
  }
  const app = read("src/ui/agent/App.tsx")
  assert.match(app, /<KeilBar\s*\/>/)
  assert.ok(!/在 IDE 打开当前工程|进入 IDE/.test(app))
})

check("KeilBar 只经统一 IPC 调 Keil 动作并展示 risk/权限档位/封套结果", () => {
  const bar = read("src/ui/agent/KeilBar.tsx")
  for (const op of ['invoke("keilStatus"', 'invoke("keilBuild"', 'invoke("keilFlash"', 'invoke("keilDebugControl"', 'invoke("permissionRules"']) {
    assert.ok(bar.includes(op), op)
  }
  assert.match(bar, /data-risk="project_write"/)
  assert.match(bar, /data-risk="hardware_write"/)
  assert.match(bar, /data-risk="debug_control"/)
  assert.match(bar, /debugControlDisabled\(guardStatus, "enter"\)/)
  assert.match(bar, /debugControlDisabled\(guardStatus, "exit"\)/)
  assert.match(bar, /权限档位/)
  assert.match(bar, /next_actions/)
  assert.ok(!/ipcRenderer|shell\.|child_process|exec\(/.test(bar))
  // 主进程确认边界：KeilBar 调用的动作在 workspace.ts 中经 ensureAllowed；main.ts 注册 confirm 处理器
  const ws = read("src/main/workspace.ts")
  const section = ws.slice(ws.indexOf('case "keilBuild"'), ws.indexOf('case "keilDebugSnapshot"'))
  assert.ok(section.includes("ensureAllowed("), "keilBuild 需经 ensureAllowed")
  assert.ok(section.slice(section.indexOf('case "keilFlash"')).includes("hardwareAccess("), "烧录须独立授权")
  assert.match(section, /action: "project\.build"/)
  assert.match(section, /action: "keil\.flash"/)
  const debugSection = ws.slice(ws.indexOf('case "keilDebugControl"'), ws.indexOf('case "keilPlanRun"'))
  assert.ok(debugSection.includes("hardwareAccess("), "keilDebugControl 需经独立硬件授权")
  assert.ok(read("src/main/hardwareGrant.ts").includes("await ensureAllowed("), "硬件确认须复用统一权限判定")
  assert.ok(read("src/main/main.ts").includes("setConfirmHandler(async"))
})

check("KeilTree 只读：仅调 keilProjectTree，无保存/写 uvprojx/配置 IPC", () => {
  const tree = read("src/ui/agent/KeilTree.tsx")
  const calls = [...tree.matchAll(/invoke\("([^"]+)"/g)].map((m) => m[1])
  assert.deepEqual(calls, ["keilProjectTree"])
  assert.ok(!/save|configure|keilOptimize|writeFile|uvprojx.*write/i.test(tree.replace(/uvprojx/g, "")))
  assert.match(tree, /只读/)
  // 主进程 keilProjectTree 只读解析，不经写入口
  const ws = read("src/main/workspace.ts")
  const section = ws.slice(ws.indexOf('case "keilProjectTree"'), ws.indexOf('case "keilReadBuildLog"'))
  assert.ok(section.includes("projectTree("))
  assert.ok(!/save|write|configure/.test(section))
})

check("BuildLog 使用 keilReadBuildLog 与构建记录，展示诊断/日志与封套结果", () => {
  const log = read("src/ui/agent/BuildLog.tsx")
  assert.ok(log.includes('invoke("keilReadBuildLog"'))
  assert.match(log, /records/)
  assert.match(log, /issues/)
  assert.match(log, /next_actions/)
  assert.match(log, /data-build-log-result/)
  const calls = [...log.matchAll(/invoke\("([^"]+)"/g)].map((m) => m[1])
  assert.deepEqual(calls, ["keilReadBuildLog"])
})

// 3) 调试面板禁用逻辑（共享纯函数动态断言 + 面板静态边界）
const { debugControlDisabled } = await import("../src/shared/keilDebug.ts")
check("调试面板禁用逻辑与状态机守卫一致，且无写内存/写寄存器/任意命令输入", () => {
  assert.equal(debugControlDisabled(undefined, "enter"), true)
  assert.equal(debugControlDisabled({ state: "ready", substate: null }, "enter"), false)
  assert.equal(debugControlDisabled({ state: "building" }, "exit"), true)
  assert.equal(debugControlDisabled({ state: "debugging", substate: "running" }, "pause"), false)
  assert.equal(debugControlDisabled({ state: "debugging", substate: "running" }, "step"), true)
  assert.equal(debugControlDisabled({ state: "debugging", substate: "paused" }, "step"), false)
  assert.equal(debugControlDisabled({ state: "debugging", substate: "paused" }, "run"), false)
  assert.equal(debugControlDisabled({ state: "debugging", substate: "paused" }, "set_breakpoint"), false)
  assert.equal(debugControlDisabled({ state: "debugging", substate: "paused" }, "read_memory"), false)
  assert.equal(debugControlDisabled({ state: "ready" }, "read_memory"), true)
  const panel = read("src/ui/agent/DebugSessionPanel.tsx")
  for (const forbidden of ["writeMemory", "writeRegister", "setRegister", "write_memory", "write_register", "monitorCommand", "sendCommand", "execCommand"]) {
    assert.ok(!panel.includes(forbidden), forbidden)
  }
  assert.match(panel, /debugControlDisabled\(status, command\)/)
  assert.ok(!/textarea/i.test(panel))
  // 面板调用的 IPC 仅限快照只读、控制与刷新
  const calls = [...panel.matchAll(/invoke\(\s*\n?\s*"([^"]+)"/g)].map((m) => m[1])
  assert.deepEqual([...new Set(calls)].sort(), ["keilDebugControl", "keilDebugSnapshot"])
})

// 4) 权限档位、项目规则与检查点界面
check("权限档位/项目规则界面接入统一权限模型并即时可见", () => {
  const prefs = read("src/ui/agent/SettingsControls.tsx")
  assert.ok(prefs.includes('invoke("permissionMode"'))
  assert.match(prefs, /data-permission-mode=\{m\}/)
  assert.match(prefs, /MODE_HINTS/)
  assert.match(prefs, /ambai:permissions/)
  const rules = read("src/ui/agent/ProjectRules.tsx")
  assert.ok(rules.includes('invoke("permissionRules"'))
  assert.ok(rules.includes('invoke("permissionRulesSave"'))
  assert.match(rules, /\.ambai\/permissions\.json/)
  assert.match(rules, /ambai:permissions/)
  const ws = read("src/main/workspace.ts")
  const save = ws.slice(ws.indexOf('case "permissionRulesSave"'), ws.indexOf('case "read"'))
  assert.ok(save.includes("ensureAllowed("))
  assert.match(save, /savePermissionRules\(/)
  assert.ok(ws.includes('case "permissionMode"'))
  const main = read("src/main/main.ts")
  assert.ok(main.includes('"permissionRulesSave"'))
})

check("检查点可从界面回滚：面板 + 代码变更卡片，均经主进程确认", () => {
  const panel = read("src/ui/agent/Checkpoints.tsx")
  assert.ok(panel.includes('invoke("checkpoints"'))
  assert.ok(panel.includes('invoke("checkpointRollback"'))
  assert.match(panel, /data-risk="project_admin"/)
  assert.match(panel, /disabled=\{!!busy\}/)
  assert.match(panel, /next_actions/)
  const task = read("src/ui/agent/TaskPanels.tsx")
  assert.ok(task.includes('invoke("checkpointRollback"'))
  assert.match(task, /回滚到本轮之前/)
  assert.match(task, /data-risk="project_admin"/)
  const ws = read("src/main/workspace.ts")
  const rollback = ws.slice(ws.indexOf('case "checkpointRollback"'), ws.indexOf('case "ports"'))
  assert.ok(rollback.includes("ensureAllowed("))
  assert.match(rollback, /backup\.restore/)
  assert.match(rollback, /irreversible: true/)
  // 模型工具清单不允许直接回滚
  const schema = JSON.parse(read("services/keil_driver/schema.json"))
  const names = (schema.tools || schema.methods || []).map((x) => x.name || x.method || "")
  assert.ok(!names.some((n) => /rollback|checkpoint/i.test(String(n))))
  assert.ok(!/checkpointRollback/.test(read("src/main/keilTools.ts")))
})

// 5) 去 IDE 化的设置/快捷键兼容
check("旧 IDE 快捷键/设置页已移除且旧偏好可平滑读取", () => {
  const personal = read("src/ui/agent/personal.ts")
  assert.ok(!/\["ide","IDE 与编辑器"/.test(personal))
  assert.ok(!/ide:\["进入 IDE"/.test(personal))
  assert.match(personal, /keyIds as string\[\]\)\.includes\(k\)/)
  const controls = read("src/ui/agent/SettingsControls.tsx")
  assert.ok(!/IDEChoice/.test(controls))
  assert.ok(!/page==="ide"/.test(controls))
})

console.log(`PASS 全部 ${checks} 项阶段 4 界面验收检查通过`)
