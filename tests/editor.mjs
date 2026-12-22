import assert from "node:assert/strict"
import path from "node:path"
import fs from "node:fs"
import { startDesktop } from "./desktop.mjs"
const report = path.resolve(process.argv[2] || "out/test/editor")
const profile = path.join(report, "profile-" + Date.now())
const data = { time: new Date().toISOString(), steps: [], realHardware: false }
const pass = (s) => {
  data.steps.push(s)
  console.log("PASS", s)
}
const a = await startDesktop({ report, profile }),
  { page: p } = a
const key = (k) => p.keyboard.press(k)
const wait = (s, t, timeout = 15000) => p.locator(s).filter({ hasText: t }).first().waitFor({ timeout })
const at = (n) => wait("footer", "行 " + n + "　")
const click = (label) => p.getByRole("button", { name: label, exact: true }).first().click()
const editor = async () => {
  // Monaco 的 .view-lines 随内容滚动。在可见编辑区取焦，避免点击到工具栏。
  await p
    .locator(".editor-host")
    .first()
    .click({ position: { x: 96, y: 12 } })
  await p.waitForFunction(() => !!document.activeElement?.closest(".editor-host"))
}
const main = path.join(profile, "examples/DualTarget/main.c")
try {
  await a.ready()
  await key("F7")
  await wait("footer", "构建完成")
  await editor()
  await key("Control+Home")
  for (let i = 0; i < 25; i++) await key("ArrowDown")
  for (let i = 0; i < 10; i++) await key("ArrowRight")
  await at(26)
  await key("F12")
  await at(15)
  await key("Control+Shift+F12")
  await wait(".pane table", "update")
  await a.screenshot("references")
  await key("Control+-")
  await at(26)
  pass("F12, references, backwards")
  await key("Control+Home")
  await p.keyboard.insertText("#error DEMO_FAILURE\n")
  await key("F7")
  await wait("footer", "构建失败")
  await wait(".console .jump", "DEMO_FAILURE")
  await a.screenshot("negative-build")
  await key("F4")
  await at(1)
  await p.locator(".console .jump").first().dblclick()
  await at(1)
  await key("Control+F5")
  assert.equal(await p.getByRole("button", { name: "核对探针…" }).isDisabled(), true)
  await key("Escape")
  pass("invalid source, F4, diagnostic double-click and blocked debug")
  await editor()
  await key("Control+Home")
  await key("Shift+ArrowDown")
  await key("Delete")
  await key("F7")
  await wait("footer", "构建完成")
  assert.deepEqual(fs.readFileSync(main), fs.readFileSync("samples/DualTarget/main.c"))
  pass("fix + rebuild, source bytes match")
  await editor()
  await key("Control+Home")
  await p.keyboard.insertText("/* 草稿 */\n")
  fs.appendFileSync(main, "\n/* disk */\n")
  await key("Control+s")
  await wait("[role=dialog]", "本地草稿")
  await wait(".compare", "草稿")
  await a.screenshot("conflict")
  assert.ok(!fs.readFileSync(main, "utf8").includes("草稿"))
  await click("放弃草稿并读取磁盘")
  await wait(".filebar", "main.c")
  assert.ok(!(await p.locator(".filebar").textContent()).includes("*"))
  pass("external conflict, draft and disk preserved until explicit choice")
  await key("Control+Shift+f")
  await p.locator("[role=dialog] input").first().fill("Reset_Handler")
  await click("查找")
  await wait(".resultlist", "main.c")
  await key("Escape")
  pass("project search")
  assert.deepEqual(a.errors, [])
  data.passed = true
} catch (e) {
  console.log("footer", await p.locator("footer").innerText())
  console.log(
    "error",
    (await p.locator(".warningbar,[role=dialog],.console").allTextContents()).join(" ").slice(-820)
  )
  await a.screenshot("problem")
  throw e
} finally {
  await a.done()
  fs.writeFileSync(path.join(report, "report.json"), JSON.stringify(data, null, 2))
}
