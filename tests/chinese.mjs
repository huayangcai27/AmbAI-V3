import path from "node:path"
import fs from "node:fs"
import assert from "node:assert/strict"
import { startDesktop } from "./desktop.mjs"

const report = path.resolve(process.argv[2] || "out/test/chinese")
const a = await startDesktop({
  report,
  profile: path.join(report, "profile-" + Date.now()),
})
const p = a.page
const press = (key) => p.keyboard.press(key)
const info = { time: new Date().toISOString(), checks: [] }
function pass(check) {
  info.checks.push(check)
  console.log("PASS", check)
}
try {
  await a.ready()
  assert.deepEqual(
    await p.locator(".menubar .menu > button").evaluateAll((items) => items.map((b) => b.getAttribute("aria-keyshortcuts"))),
    [..."FEVPADRTWH"].map((letter) => "Alt+" + letter)
  )
  await press("Control+Alt+s")
  await press("Alt+w")
  await p.locator("[data-command=layout]").waitFor()
  assert.equal(await p.locator(".svn-body").count(), 0)
  await press("Escape")
  await press("Alt+v")
  const menu = p.getByRole("menu")
  await menu.waitFor()
  const viewLabels = await menu.locator("button span").allInnerTexts()
  assert.ok(
    !viewLabels.includes("工程窗口") && viewLabels.includes("构建输出") && viewLabels.includes("寄存器"),
    JSON.stringify(viewLabels)
  )
  assert.ok(viewLabels.every((label) => /[\u4e00-\u9fa5]/.test(label)))
  assert.ok(
    (await p.getByRole("button", { name: "视图", exact: true }).getAttribute("aria-expanded")) === "true"
  )
  await a.screenshot("view")
  assert(!viewLabels.includes("AI 助手"))
  pass("移除 IDE 的 SVN 和 AI 助手，Alt+W、Alt+V 仍打开窗口和视图菜单")
  await press("ArrowRight")
  await menu.locator("[data-command=newProject]").waitFor()
  assert.equal(await menu.locator("[data-command=options]").count(), 0)
  assert.match(await p.locator("[data-action=options]").getAttribute("title"), /Alt\+F7/)
  await press("ArrowDown")
  assert.equal(await menu.locator("button:focus").getAttribute("data-command"), "newProject")
  await press("ArrowUp")
  assert.equal(
    await menu.locator("button:focus").getAttribute("data-command"),
    await menu.locator("button:enabled").last().getAttribute("data-command")
  )
  await press("Escape")
  await menu.waitFor({ state: "hidden" })
  pass("键盘横向切换菜单和关闭")
  const lines = p.locator(".editor-host .view-lines").first()
  await lines.click({ button: "right", position: { x: 60, y: 39 } })
  const context = p.locator(".monaco-menu").first()
  await context.waitFor()
  info.context = await context.innerText()
  await a.screenshot("context")
  assert.match(info.context, /复制/)
  assert.match(info.context, /剪切/)
  assert.doesNotMatch(info.context, /命令面板\s+F1\b|更改所有匹配项\s+Ctrl\+F2|触发建议\s+Ctrl\+I\b/)
  pass("编辑器右键菜单")
  await press("Escape")
  await lines.click({ position: { x: 60, y: 39 } })
  await press("Control+a")
  await lines.click({ button: "right", position: { x: 60, y: 39 } })
  await context.getByText("将选区添加到 Agent", { exact: true }).waitFor()
  await press("Escape")
  await press("Control+Home")
  pass("选中代码后提供右键添加到 Agent 的入口")
  await press("Control+f")
  const find = p.locator(".editor-host .find-widget.visible").first()
  await find.waitFor()
  info.find = await find
    .locator("input,textarea")
    .evaluateAll((elements) => elements.map((e) => e.getAttribute("aria-label") || e.placeholder))
  await a.screenshot("find")
  assert.match(info.find.join(" "), /查找|搜索/)
  pass("编辑器查找框")
  await press("Escape")
  await press("F1")
  await p.getByRole("dialog").filter({ hasText: "键盘快捷键" }).waitFor()
  await p.getByRole("dialog").getByText("切换书签", { exact: true }).waitFor()
  const shortcuts = p.getByRole("dialog").locator("tr")
  assert.equal(await shortcuts.filter({ hasText: "切换到 Agent" }).locator("td").last().textContent(), "Ctrl+J")
  assert.equal(await shortcuts.filter({ hasText: /Ctrl\+Alt\+S|Ctrl\+Shift\+T\b|AI 助手|SVN/ }).count(), 0)
  await press("Escape")
  pass("F1 中文键盘快捷键和书签提示")
  assert.deepEqual(a.errors, [])
  fs.writeFileSync(path.join(report, "report.json"), JSON.stringify(info, null, 2))
} catch (e) {
  await a.screenshot("problem")
  await a.describe()
  throw e
} finally {
  await a.done()
}
