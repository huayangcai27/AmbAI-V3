import { desktopSize, openAgentPage, returnAgentChat, startDesktop, startAgentTool } from "./desktop.mjs"
import fs from "node:fs"
import assert from "node:assert/strict"
import path from "node:path"
const dir = path.resolve("out/test/agent-layout")
fs.mkdirSync(dir, { recursive: true })
const profile = fs.mkdtempSync(path.join(dir, "layout-"))
const a = await startDesktop({ mode: "agent", profile, report: dir, language: "en" })
const p = a.page
async function verify(label) {
  const report = await p.evaluate(() => {
    const { innerWidth: w, innerHeight: h } = window
    const visible = (el) => !!el.getClientRects().length
    const check = []
    for (const el of document.querySelectorAll(
      ".aw-toolbar button,.aw-aside>button,.ac-compose button,.ac-compose textarea,.cp-tabs button,.cp-sub button,.cp-hero select,.aw-bar>div>button"
    )) {
      if (!visible(el)) continue
      const r = el.getBoundingClientRect()
      const label = el.title || el.getAttribute("aria-label") || el.textContent
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      if (r.x < -1 || r.y < -1 || r.right > w + 1 || r.bottom > h + 1 || (!el.disabled && !el.contains(hit)))
        check.push([label, Math.round(r.left), Math.round(r.top), hit?.className])
    }
    for (const el of document.querySelectorAll(".aw-canvas,.ac-compose,.ac-card,main[data-page],.cp-tabs,.cp-sub")) {
      if (visible(el) && el.scrollWidth > el.clientWidth + 3)
        check.push(["overflow", el.className, el.scrollWidth, el.clientWidth])
    }
    return { w, h, check }
  })
  assert.deepEqual([report.w, report.h], desktopSize)
  if (report.check.length) {
    console.log(label, JSON.stringify(report))
    await a.screenshot(label + "-error")
  }
  return report.check.length
}
let errors = 0
try {
  await a.ready()
  await p
    .locator(".aw-local small")
    .filter({ hasText: /^登录$/ })
    .waitFor()
  await a.screenshot("agent-1920")
  await p.keyboard.press("Alt+t")
  await p.locator("[data-agent-tool=resourceCenter]").waitFor()
  assert.deepEqual(await p.locator(".aw-menu [data-agent-tool]").evaluateAll((items) =>
    items.map((item) => item.dataset.agentTool)), ["resourceCenter", "utilities"])
  await p.keyboard.press("ArrowRight")
  await p.getByRole("menuitem", { name: "使用说明" }).waitFor()
  await p.keyboard.press("Escape")
  const fixture = path.join(profile, "examples", "DualTarget")
  const docs = path.join(fixture, "Docs")
  assert.equal(fs.realpathSync.native(fixture), fixture)
  fs.mkdirSync(docs, { recursive: true })
  for (const name of ["采样板.SchDoc", "寄存器表.xlsx"]) fs.writeFileSync(path.join(docs, name), "")
  await startAgentTool(a, "knowledge")
  await p.locator("[data-tool-panel=knowledge]").getByText("深度分析", { exact: true }).first().waitFor()
  errors += await verify("tools-1920")
  await a.screenshot("tools-1920")
  await returnAgentChat(p)
  const text = p.locator(".ac-compose textarea")
  errors += await verify("input-1920")
  await a.screenshot("input-1920")
  await text.fill("@main")
  await text.press("Enter")
  await p.locator(".ac-chip").filter({ hasText: "main.c" }).waitFor()
  await text.fill("/knowledge")
  await text.press("Enter")
  await p.locator("[data-page=knowledge] [data-tool-panel=knowledge]").waitFor()
  await p.locator("[data-page-link=knowledge][aria-current=true]").waitFor()
  await returnAgentChat(p)
  await p.locator(".ac-chip").filter({ hasText: "main.c" }).waitFor()
  await text.fill("")
  await p.locator(".ac-compose [aria-label=模型]").click()
  const welcome = p.locator("[data-account=welcome]")
  await welcome.waitFor()
  await a.screenshot("model-1920")
  await p.keyboard.press("Escape")
  await welcome.waitFor({ state: "hidden" })
  await p.locator(".ac-chip").filter({ hasText: "main.c" }).waitFor()
  await text.fill("核对一下采样周期")
  await p.locator(".ac-compose [aria-label=执行方式]").click()
  await p.locator(".ac-menu").waitFor()
  await p.keyboard.press("Control+,")
  await p.locator("[data-settings=paths]").waitFor()
  assert.equal(await p.locator("[data-settings=rules]").count(), 0)
  assert.equal(await p.locator(":popover-open").count(), 0)
  await returnAgentChat(p)
  assert.equal(await text.inputValue(), "核对一下采样周期")
  await p.locator(".ac-chip").filter({ hasText: "main.c" }).waitFor()
  await openAgentPage(p, "rules")
  const rule = (id) => p.locator("[data-project-rules=" + id + "]")
  const file = path.join(fixture, ".ambai", "AGENTS.md")
  const draft = "只在副本上验证。保留原始文件编码。"
  await rule("edit").click()
  await rule("text").fill(draft)
  await returnAgentChat(p)
  await rule("panel").waitFor({ state: "hidden" })
  await openAgentPage(p, "rules")
  await rule("save").waitFor()
  assert.equal(await rule("text").inputValue(), draft)
  assert.equal(fs.existsSync(file), false)
  await rule("save").click()
  await rule("panel").getByText("已保存").waitFor()
  assert.equal(fs.readFileSync(file, "utf8"), draft)
  await a.screenshot("project-rules")
  await rule("edit").click()
  await rule("text").fill("当前草稿")
  fs.writeFileSync(file, "磁盘另有修改")
  await rule("save").click()
  await rule("panel").getByRole("alert").waitFor()
  assert.equal(await rule("text").inputValue(), "当前草稿")
  assert.equal(fs.readFileSync(file, "utf8"), "磁盘另有修改")
  await openAgentPage(p, "resources")
  const resource = (id) => p.locator("[data-resource=" + id + "]")
  const paths = p.locator("[data-resource-path]")
  await p.locator('[data-resource-path="main.c"]').waitFor()
  await a.screenshot("project-resources")
  const shown = await a.app.evaluateHandle(({ shell }) => {
    const paths = []
    shell.showItemInFolder = (file) => { paths.push(file) }
    return paths
  })
  for (const [category, name] of [["schematic", "采样板.SchDoc"], ["table", "寄存器表.xlsx"]]) {
    await resource("category").selectOption(category)
    assert.equal(await paths.count(), 1)
    assert.equal(await paths.getAttribute("data-resource-path"), "Docs/" + name)
    assert.ok(await resource("reveal").isEnabled())
    await resource("reveal").click()
    await p.evaluate(() => window.ambai.call("host", {}))
    assert.equal((await shown.jsonValue()).at(-1), path.join(docs, name))
  }
  await shown.dispose()
  await resource("category").selectOption("all")
  await resource("search").fill("AGENTS.md")
  assert.equal(await paths.count(), 0)
  await resource("search").fill("main.c")
  await paths.click()
  await resource("preview").waitFor()
  assert.match(await resource("preview").innerText(), /#define PERIOD 1000U/)
  await resource("back").click()
  errors += await verify("resources-1920")
  await returnAgentChat(p)
  assert.equal(await text.inputValue(), "核对一下采样周期")
  await p.locator(".ac-chip").filter({ hasText: "main.c" }).waitFor()
  console.log("PASS 设置返回保留主草稿和引用，工程规则手动保存与冲突保护，资料分类、隐私过滤与源码预览")
  assert.equal(errors, 0)
  assert.deepEqual(a.errors, [])
  console.log("PASS 1920x1080，工具菜单、项目管理、引用与对话返回")
} finally {
  await a.done()
}
