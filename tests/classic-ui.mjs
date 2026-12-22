import fs from "node:fs"
import path from "node:path"
import { createHash } from "node:crypto"
import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"
import { startDesktop } from "./desktop.mjs"

// 在只读的 Simple_View 示例副本上对齐标题栏以下的客户区，旧版仅作视觉基准。
const [output, fixture, baseline] = process.argv.slice(2)
const report = path.resolve(output)
fs.mkdirSync(report, { recursive: true })
const profile = fs.mkdtempSync(path.join(report, "profile-"))
const sample = path.join(profile, "Simple_View")
const hash = (f) => createHash("sha256").update(fs.readFileSync(f)).digest("hex")
const inputs = [
  "Simple_View.uvprojx",
  "main.c",
  "Abstract.txt",
  "Simple_View.scvd",
  "RTE/Device/ARMCM3/ARMCM3_ac6.sct",
  "RTE/Device/ARMCM3/startup_ARMCM3.c",
  "RTE/Device/ARMCM3/system_ARMCM3.c",
  "RTE/_CM3_Simulator/RTE_Components.h"
]
const hashes = {}
for (const f of inputs) {
  const src = path.resolve(fixture, f),
    to = path.join(sample, f)
  if (!fs.existsSync(src) && f.startsWith("RTE/_")) continue
  fs.mkdirSync(path.dirname(to), { recursive: true })
  fs.copyFileSync(src, to, fs.constants.COPYFILE_EXCL)
  hashes[f] = hash(src)
  assert.equal(hash(to), hashes[f])
}
const db = new DatabaseSync(path.join(profile, "next.sqlite"))
db.exec("CREATE TABLE settings(k TEXT PRIMARY KEY,v TEXT NOT NULL)")
db.prepare("INSERT INTO settings VALUES(?,?)").run("tools", JSON.stringify({ uv4: "", codex: "", jlink: "" }))
db.close()
process.env.PATH = process.env.PATH.split(path.delimiter)
  .filter((x) => !/keil|segger/i.test(x))
  .join(path.delimiter)
const a = await startDesktop({
  profile,
  report,
  project: path.join(sample, inputs[0]),
  appRoot: baseline || process.cwd()
})
const p = a.page
const row = (f) => p.locator('.root-tree .item[title="' + f + '"]').first()
const tab = (f) => p.locator('.filebar .tabstrip button[title="' + f + '"]')
const inspect = async (tag) => {
  await p.mouse.move(1066, 428)
  await p.waitForTimeout(340)
  const data = await p.evaluate(() => {
    const rects = (s) =>
      Array.from(document.querySelectorAll(s), (e) => {
        const { x, y, width: w, height: h } = e.getBoundingClientRect()
        return [e.dataset.action || e.title || e.className, x, y, w, h]
      })
    return {
      viewport: [innerWidth, innerHeight],
      title: document.title,
      header: rects(
        ".menubar,.toolbar,.toolband,.toolbar > *, .toolbar [data-action],.toolbar select,.toolbar input"
      ),
      tree: rects(".root-tree .treeitem,.root-tree .pm,.root-tree .item"),
      editor: rects(
        ".filebar,.tabstrip .selected,.editor-host,.monaco-editor .view-line:first-child,.monaco-editor .margin,.tree,footer"
      )
    }
  })
  fs.writeFileSync(path.join(report, tag + ".json"), JSON.stringify(data, null, 2))
  await a.screenshot(tag)
  console.log(tag, JSON.stringify(data.editor), data.title.split("\\").at(-1))
  return data
}
try {
  await p.context().setOffline(true)
  await a.ready()
  if (!(await tab("main.c").count())) await row("main.c").dblclick()
  await tab("main.c").waitFor()
  assert.equal(await row("Abstract.txt").count(), 0, "非活动文档组应默认折叠")
  await row("Documentation").dblclick()
  await row("Abstract.txt").waitFor()
  const code = await inspect("source")
  await row("Abstract.txt").click()
  assert.equal(await tab("Abstract.txt").count(), 0)
  await p.locator('.filebar [title="关闭文档"]').click()
  await tab("main.c").waitFor({ state: "detached" })
  await row("Abstract.txt").dblclick()
  await p.locator(".view-line").filter({ hasText: "This simple example" }).first().waitFor()
  const doc = await inspect("document")
  if (!baseline) {
    const elem = (id) => p.locator(".toolbar [data-action=" + id + "]")
    const x = (d) => d.editor.find((e) => e[0] === "view-line")[1]
    assert.deepEqual(doc.viewport, [1920, 1080])
    assert.deepEqual(
      doc.header.filter((e) => e[0] === "toolband").map((e) => e.slice(1)),
      [
        [0, 23, 897, 28],
        [0, 51, 487, 28]
      ]
    )
    assert.deepEqual([x(code), x(doc)], [326, 285])
    assert.match(doc.title, /\[只读\]/)
    assert.equal(await p.locator(".editor-host .line-numbers").count(), 0)
    assert.equal(await p.locator(".root-tree .treeitem").count(), 8)
    assert.equal(await row("::CMSIS").innerText(), "CMSIS")
    assert.equal(await row("::CMSIS").locator("..").locator(".pm").count(), 0)
    assert.equal(await row("::Device").innerText(), "Device")
    await row("::Device").dblclick()
    await row("RTE/Device/ARMCM3/startup_ARMCM3.c").waitFor()
    assert.equal(await p.locator(".root-tree .treeitem").count(), 11)
    await a.screenshot("device")
    await row("::Device").dblclick()
    console.log("PASS 双工具栏、源码与文本起点、组件分组和三个实际实例")
    for (const id of ["save", "saveAll", "comment", "translate"])
      assert(await elem(id).isDisabled(), id)
    await p.keyboard.press("Alt+e")
    for (const id of ["cut", "copy", "paste"]) {
      assert.equal(await elem(id).count(), 0, id)
      assert.equal(await p.locator("[data-command=" + id + "]").isEnabled(), id === "copy", id)
    }
    await p.keyboard.press("Escape")
    const first = p.locator(".view-line").first()
    const content = await first.textContent()
    await first.click({ position: { x: 20, y: 7 } })
    await p.keyboard.press("a")
    assert.equal(await first.textContent(), content)
    assert.equal(await tab("Abstract.txt").innerText(), "Abstract.txt")
    await p.keyboard.press("Escape")
    console.log("PASS 只读标题、保存与修改命令禁用、复制可用，输入未改动文本")
    await elem("clearBreaks").locator("+ .tool-more").click()
    await p.locator(".tool-choices").getByText("断点", { exact: true }).waitFor()
    await a.screenshot("break-menu")
    await p.keyboard.press("Escape")
    await p.locator(".tool-choices").waitFor({ state: "detached" })
    const project = elem("project")
    assert.equal(await project.getAttribute("aria-pressed"), "true")
    await project.click()
    await p.locator(".root-tree").waitFor({ state: "hidden" })
    assert.equal(await project.getAttribute("aria-pressed"), "false")
    await project.click()
    await row("main.c").waitFor()
    assert.equal(await project.getAttribute("aria-pressed"), "true")
    console.log("PASS 断点分栏与 Esc 退出、工程窗口隐藏、恢复和高亮状态")
    const field = p.getByLabel("查找", { exact: true })
    const history = p.getByLabel("查找历史", { exact: true })
    for (const term of ["Component", "example"]) {
      await field.fill(term)
      await field.press("Enter")
    }
    await history.selectOption("Component")
    assert.equal(await field.inputValue(), "Component")
    assert.equal(await history.locator("option").nth(1).textContent(), "Component")
    await row("main.c").dblclick()
    await p.locator(".editor-host .line-numbers").first().waitFor()
    await a.screenshot("tabs")
    const menu = p.locator(".file-list")
    const listButton = p.locator('[title="已打开的文档"]')
    await listButton.click()
    await menu.locator('[aria-checked="true"]:focus').waitFor()
    await p.keyboard.press("ArrowDown")
    assert.equal(await menu.locator(":focus").innerText(), "Abstract.txt")
    await p.keyboard.press("Enter")
    await p.locator('.tabstrip .selected[title="Abstract.txt"]').waitFor()
    await listButton.click()
    await p.keyboard.press("Escape")
    await menu.waitFor({ state: "detached" })
    await listButton.click()
    await first.click({ position: { x: 30, y: 5 } })
    await menu.waitFor({ state: "detached" })
    await tab("main.c").click()
    await p.locator('.tabstrip .selected[title="main.c"]').waitFor()
    console.log("PASS 文档列表键盘切换与 Esc、外部点击收起")
    await tab("Abstract.txt").click({ button: "middle" })
    await tab("Abstract.txt").waitFor({ state: "detached" })
    assert.equal(await p.locator(".tabstrip .selected").innerText(), "main.c")
    console.log("PASS 查找历史复用、切回 C 源码、标签中键关闭")
  }
  assert.deepEqual(a.errors, [])
  for (const [f, h] of Object.entries(hashes)) {
    assert.equal(hash(path.join(sample, f)), h)
    assert.equal(hash(path.join(fixture, f)), h)
  }
  fs.writeFileSync(path.join(report, "fixtures.json"), JSON.stringify(hashes, null, 2))
  console.log("PASS Simple_View 逐项校验，源文件和隔离副本内容未变")
} catch (e) {
  await a.describe()
  await a.screenshot("failure")
  throw e
} finally {
  await a.done()
}
