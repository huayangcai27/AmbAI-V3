import path from "node:path"
import fs from "node:fs"
import assert from "node:assert/strict"
import { startDesktop, startAgentTool, modePage } from "./desktop.mjs"
const report = path.resolve(process.argv[2] || "out/test/svn-ui")
const profile = path.join(report, "profile-" + Date.now())
const data = { time: new Date().toISOString(), steps: [], serverContact: false }
async function verify(restart = false) {
  const a = await startDesktop({ report, profile, mode: "agent" })
  const p = a.page
  const button = (name) => p.locator(".svn").getByRole("button", { name, exact: true }).first()
  const status = (text) => p.locator(".svn-foot").filter({ hasText: text }).waitFor({ timeout: 13000 })
  const change = (text) =>
    p.locator(".svn-body .actionrow").filter({ hasText: text }).first().waitFor({ timeout: 12000 })
  const pass = (s) => {
    console.log("PASS", s)
    data.steps.push(s)
  }
  try {
    await a.ready()
    await startAgentTool(a, "versions")
    assert.ok(!/\bGit\b/i.test(await p.locator(".svn").innerText()))
    assert.equal(await p.locator(".svn > .actionrow button[aria-pressed]").count(), 2)
    const sample = path.join(profile, "examples", "DualTarget")
    const main = path.join(sample, "main.c")
    const initial = fs.readFileSync(path.resolve("samples/DualTarget/main.c"))
    const log = p.locator(".svn-log")
    if (restart) {
      await log.filter({ hasText: "r2" }).waitFor()
      assert.deepEqual(fs.readFileSync(main), initial)
      await button("服务器 SVN").click()
      assert.equal(await p.getByLabel("服务器 SVN 地址").inputValue(), "https://svn.invalid/svn/Embedded/Releases")
      pass("history, bytes and scoped URL survive restart")
      return
    }
    await change(/纳入文件/)
    await p.locator(".svn-body tbody tr").first().waitFor()
    await p.getByLabel("本地版本说明").fill("初始版本，双工具链示例")
    await button("保存本地版本").click()
    await status("本地 r1 已保存")
    assert.equal(fs.existsSync(path.join(sample, ".svn")), false)
    pass("r1, no nested metadata")
    const toIDE = () => p.locator(".aw-toolbar").getByRole("button", { name: "在 IDE 中打开" }).click()
    await toIDE()
    const ide = await modePage(a, "ide")
    ide.setDefaultTimeout(12000)
    const editor = ide.locator(".editor-host .view-lines").first()
    const tab = ide.locator(".filebar .selected")
    const toAgent = () => ide.locator('[data-action="agent"]').click()
    const edit = async (text) => {
      await editor.click({ position: { x: 12, y: 7 } })
      await ide.keyboard.press("Control+Home")
      await ide.keyboard.insertText(text)
      await tab.filter({ hasText: "main.c *" }).waitFor()
    }
    await editor.waitFor()
    assert.ok(!/\b(SVN|Git)\b/i.test(await ide.locator(".menubar").innerText()))
    await edit("/* 第二版 */\n")
    await ide.keyboard.press("Control+s")
    await tab.filter({ hasText: "main.c *" }).waitFor({ state: "detached" })
    await toAgent()
    await button("刷新").click()
    await change("1 项变更")
    pass("Agent refresh detects the file saved in IDE")
    await button("对比").click()
    await p.locator(".compare .monaco-diff-editor").waitFor()
    await p.locator(".compare").filter({ hasText: "第二版" }).waitFor()
    await a.screenshot("svn-diff")
    await p.keyboard.press("Escape")
    await p.getByLabel("本地版本说明").fill("新增中文注释")
    await button("保存本地版本").click()
    await status("本地 r2 已保存")
    const second = fs.readFileSync(main)
    assert.match(second.toString("utf8"), /第二版/)
    await toIDE()
    await edit("/* 未保存的草稿 */\n")
    await toAgent()
    await log.locator("button").filter({ hasText: "r1" }).click()
    await change("1 项变更")
    await button("全选差异").click()
    await a.screenshot("svn-local")
    pass("r2 and selected change")
    await a.app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => { throw Error("unexpected confirmation with an unsaved draft") }
    })
    await button("还原所选 1 → r1").click()
    await status("未保存")
    assert.deepEqual(fs.readFileSync(main), second)
    await toIDE()
    await editor.filter({ hasText: "未保存的草稿" }).waitFor()
    await ide.keyboard.press("Control+F4")
    await ide.getByRole("button", { name: "放弃修改", exact: true }).click()
    await tab.waitFor({ state: "detached" })
    await ide.locator('.tree .item[title="main.c"]').first().dblclick()
    await editor.filter({ hasText: "第二版" }).waitFor()
    await toAgent()
    pass("unsaved IDE draft prevents restore and survives switching")
    await a.app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async (_parent, opts) => {
        if (opts.title !== "本地 SVN" || !opts.message.includes("r1") || !opts.detail.includes("main.c"))
          throw Error("unexpected prompt")
        return { response: 1, checkboxChecked: false }
      }
    })
    await button("还原所选 1 → r1").click()
    await status("已还原 1 个文件至 r1。回滚前的版本为 r2")
    await log.filter({ hasText: "r2" }).waitFor()
    assert.deepEqual(fs.readFileSync(main), initial)
    await toIDE()
    await editor.filter({ hasNotText: "第二版" }).waitFor()
    await tab.filter({ hasText: "main.c" }).waitFor()
    assert.ok(!(await tab.innerText()).includes("*"))
    await toAgent()
    pass("approved single-file rollback synchronizes the clean IDE document")
    await button("服务器 SVN").click()
    await p.getByLabel("服务器 SVN 地址").fill("https://svn.invalid/svn/Embedded/Releases")
    await button("保存地址").click()
    await status("未联网")
    await p.getByLabel("发布版本").fill("V1.0.0")
    await p.getByLabel("归档说明").fill("本地演练，未连接服务器")
    await button("预览归档").click()
    await p.locator(".svn-release").filter({ hasText: "文件及 SHA-256" }).waitFor()
    assert.ok(await button("确认归档到服务器…").isDisabled())
    await a.screenshot("svn-server")
    pass("offline preview, publish gated")
    assert.deepEqual(a.errors, [])
  } catch (e) {
    console.log((await p.locator(".svn, .tool-error, [role=dialog]").allTextContents()).join(" ").slice(-950))
    await a.screenshot("svn-error")
    throw e
  } finally {
    await a.done()
  }
}
await verify()
await verify(true)
data.passed = true
fs.writeFileSync(path.join(report, "svn-ui-report.json"), JSON.stringify(data, null, 2))
