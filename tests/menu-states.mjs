import fs from "node:fs"
import path from "node:path"
import assert from "node:assert/strict"
import { startDesktop } from "./desktop.mjs"

const report = path.resolve(process.argv[2] || "out/test/menu-states")
fs.mkdirSync(report, { recursive: true })
const profile = fs.mkdtempSync(path.join(report, "profile-"))
const a = await startDesktop({ report, profile }),
  p = a.page
const key = (k) => p.keyboard.press(k)
const button = (name) => p.getByRole("button", { name, exact: true }).first()
const status = (text) => p.locator("footer").filter({ hasText: text }).waitFor({ timeout: 20000 })
const checks = [],
  states = {}
const pass = (s) => {
  checks.push(s)
  console.log("PASS", s)
}
async function scan(state) {
  const groups = []
  for (const menu of await p.locator(".menubar .menu>button").all()) {
    const name = await menu.getAttribute("aria-label")
    await menu.click()
    const box = p.locator(".menubar [role=menu]")
    await box.waitFor()
    assert.equal(await box.locator("hr:first-child, hr:last-child, hr + hr").count(), 0, name)
    const entries = await box.locator("button").evaluateAll((bs) =>
      bs.map((b) => ({
        id: b.dataset.command,
        label: b.querySelector("span")?.innerText,
        key: b.querySelector("kbd")?.innerText,
        enabled: !b.disabled,
        reason: b.disabled ? b.title : ""
      }))
    )
    for (const c of entries) {
      assert(c.id && c.label)
      if (!c.enabled) assert(/[\u4e00-\u9fa5]/.test(c.reason), state + " " + c.label)
      if (c.id !== "language" && !/^(document|recent)\d+$/.test(c.id)) assert(/[\u4e00-\u9fa5]/.test(c.label), state + " " + c.label)
    }
    groups.push({ name, entries })
    if (name === (state === "无工程" ? "工程" : "调试"))
      await a.screenshot({ 无工程: "empty", 编辑: "edit", 暂停: "paused-menu", 运行: "running-menu" }[state])
    await key("Escape")
    await box.waitFor({ state: "hidden" })
  }
  assert.deepEqual(groups.map((g) => g.name), ["文件", "编辑", "视图", "工程", "烧录", "调试", "外设", "工具", "窗口", "帮助"])
  const commands = groups.flatMap((g) => g.entries)
  const toolbar = await p.locator(".toolbar button[data-action]").evaluateAll((buttons) =>
    buttons.map((b) => ({ id: b.dataset.action, title: b.title, label: b.getAttribute("aria-label") }))
  )
  const migrated = ["ai", "assets", "blueprint", "tests", "trace", "replay", "simulation", "bench", "verify", "reports", "backups", "svnlocal", "svnserver"]
  assert.deepEqual([...commands, ...toolbar].filter((c) => migrated.includes(c.id)), [])
  for (const [id, key] of [["cut", "Ctrl+X"], ["copy", "Ctrl+C"], ["paste", "Ctrl+V"]]) {
    assert(!toolbar.some((b) => b.id === id))
    assert.deepEqual(groups.find((g) => g.name === "编辑").entries.filter((c) => c.id === id).map((c) => c.key), [key])
  }
  assert.equal(await p.locator(".menubar [data-action=agent]").getAttribute("aria-keyshortcuts"), "Ctrl+J")
  assert(await p.locator(".menubar [data-action=detach]").isEnabled())
  for (const b of toolbar) assert(b.label && b.title.includes(b.label), b.id)
  assert(toolbar.some((b) => b.id === "save" && b.title.includes("Ctrl+S")))
  assert(toolbar.some((b) => b.title.includes("外设寄存器")))
  assert(!commands.some((c) => ["packs", "svd"].includes(c.id)))
  if (state === "编辑" || state === "无工程") {
    for (const c of commands) if (!["flash", "debug"].includes(c.id)) assert(!toolbar.some((b) => b.id === c.id), c.id)
    assert(!commands.some((c) => ["appearance", "selectTarget"].includes(c.id)))
  }
  for (const id of ["run", "into", "registers", "memory"]) assert(commands.some((c) => c.id === id), id)
  const enabled = async (id, value) => {
    const cmd = commands.find((c) => c.id === id)
    assert(cmd || toolbar.some((b) => b.id === id), state + " " + id)
    if (cmd) assert.equal(cmd.enabled, value, state + " " + id + " " + cmd.reason)
    for (const b of await p.locator('.toolbar button[data-action="' + id + '"]').all())
      assert.equal(await b.isEnabled(), value, state + " toolbar " + id)
  }
  const editing = state === "编辑",
    empty = state === "无工程",
    paused = state === "暂停",
    running = state === "运行"
  for (const id of ["save", "build", "cut", "replace", "paste", "flash", "new", "translate"])
    await enabled(id, editing)
  for (const id of ["newProject", "openproject"]) await enabled(id, editing || empty)
  for (const id of ["copy", "debug", "options"]) await enabled(id, !empty)
  for (const id of ["into", "over", "out", "cursor", "run", "source"]) await enabled(id, paused)
  for (const id of ["break", "bookmark"]) await enabled(id, !empty && (id === "bookmark" || !running))
  await enabled("pause", running)
  await enabled("reset", false)
  states[state] = groups
  pass(state + " · " + commands.length + " 个入口，菜单、工具栏和禁用原因")
}
// Monaco 的 view-lines 覆盖逻辑文档，暂停滚动后它的原点可能在可见区域外。
const source = p.locator(".editor-host").first()
const focus = () => source.click({ position: { x: 155, y: 37 } })
async function context(paused) {
  await source.click({ button: "right", position: { x: 157, y: 37 } })
  const popup = p.locator(".monaco-menu").first()
  await popup.waitFor()
  const labels = await popup.innerText()
  assert.equal(labels.includes("运行到光标处"), paused, labels)
  assert.equal(labels.includes("查看当前指令反汇编"), paused, labels)
  if (paused) await a.screenshot("context-paused")
  await key("Escape")
}
try {
  await a.ready()
  await key("Alt+p")
  await p.locator("[data-command=closeProject]").click()
  await p.locator(".empty-source").getByText("打开双工具链示例").waitFor()
  await scan("无工程")
  await p.locator(".empty-source").getByText("打开双工具链示例").click()
  await a.ready()
  await scan("编辑")
  await p.locator("[data-action=packs]").click()
  await p.getByRole("dialog").filter({ hasText: "外设寄存器" }).waitFor()
  await key("Escape")
  await context(false)
  await focus()
  const panes = async () =>
    p.evaluate(() => {
      const el = document.activeElement
      if (el.closest(".editor-host")) return "编辑器"
      if (el.closest(".tree")) return "工程"
      if (el.closest(".console")) return "输出"
      return el.tagName + "." + el.className
    })
  const sequence = [await panes()]
  for (let i = 0; i < 3; i++) {
    await key("F6")
    sequence.push(await panes())
  }
  assert.equal(sequence[0], "编辑器", JSON.stringify(sequence))
  assert.equal(sequence[3], sequence[0], JSON.stringify(sequence))
  assert(sequence.includes("工程") && sequence.includes("输出"), JSON.stringify(sequence))
  await key("Shift+F6")
  assert.equal(await panes(), sequence[2])
  pass("F6 和 Shift+F6 切换实际键盘焦点，" + sequence.join(" → "))
  await focus()
  await key("F7")
  await status("构建完成")
  await key("Control+F5")
  await p.getByLabel("调试器", { exact: true }).selectOption("renode")
  await button("启动 Renode").click()
  await status("Renode · 已暂停")
  await scan("暂停")
  await context(true)
  await p.locator("[data-action=watch]").click()
  const field = p.getByLabel("监视表达式", { exact: true })
  await field.fill("count++")
  await key("Enter")
  await p.locator(".warningbar").filter({ hasText: "未添加到监视" }).waitFor()
  assert.equal(await p.locator(".watches tbody tr").count(), 0)
  await button("关闭提示").click()
  await p.waitForFunction(
    () => {
      const host = document.querySelector(".editor-host").getBoundingClientRect()
      return [...document.querySelectorAll(".editor-host .view-line")].some((el) => {
        const box = el.getBoundingClientRect()
        return /count|main/.test(el.textContent) && box.top >= host.top && box.bottom <= host.bottom
      })
    },
    null,
    { timeout: 4000 }
  )
  pass("暂停右键有运行至光标和当前指令，拒绝写入型监视表达式")
  await focus()
  await key("F5")
  await status("Renode · 运行中")
  await scan("运行")
  await context(false)
  await p.locator("button[data-action=pause]").click()
  await status("Renode · 已暂停")
  await key("Control+F5")
  await p.locator("button[data-action=build]").waitFor()
  await status("已退出调试")
  assert(!(await p.locator(".registers").isVisible()))
  assert.deepEqual(a.errors, [])
  pass("运行时仅暂停可中断，退出后回到编辑工具栏及布局")
  fs.writeFileSync(
    path.join(report, "acceptance.json"),
    JSON.stringify({ time: new Date().toISOString(), checks, states }, null, 2)
  )
} catch (e) {
  await a.describe().catch(() => {})
  await a.screenshot("error").catch(() => {})
  throw e
} finally {
  await a.done()
}
