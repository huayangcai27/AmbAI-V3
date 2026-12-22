// 由 svn-server.integration.ts 启动，仅在该测试新建的本机临时仓库中演练归档。
import path from "node:path"
import fs from "node:fs"
import assert from "node:assert/strict"
import { startDesktop, startAgentTool } from "./desktop.mjs"

const [report, url] = process.argv.slice(2)
assert.match(url, /^svn:\/\/127\.0\.0\.1:\d{1,5}\/release$/)
const profile = fs.mkdtempSync(path.join(report, "desktop-"))
const a = await startDesktop({ report, profile, mode: "agent" })
const p = a.page
const button = (name) => p.locator(".svn").getByRole("button", { name, exact: true }).first()
const status = (text) => p.locator(".svn-foot").filter({ hasText: text }).waitFor({ timeout: 15000 })
const body = (text) => p.locator(".svn-release").filter({ hasText: text }).waitFor({ timeout: 18000 })
try {
  await a.ready()
  await a.app.evaluate(({ dialog }, url) => {
    dialog.showMessageBox = async (_parent, opts) => {
      if (
        opts.title !== "服务器 SVN · 最终归档" ||
        !opts.detail.startsWith(url + "/UI-1\n") ||
        !opts.detail.includes("本地 r1")
      )
        throw Error("unexpected archive prompt")
      return { response: 1, checkboxChecked: false }
    }
  }, url)
  await startAgentTool(a, "versions")
  await p.locator(".svn-body tbody tr").first().waitFor()
  await p.getByLabel("本地版本说明").fill("双工具链演示工程")
  await button("保存本地版本").click()
  await status("本地 r1 已保存")
  await button("服务器 SVN").click()
  await p.getByLabel("服务器 SVN 地址").fill(url)
  await button("保存地址").click()
  await status("未联网")
  await p.getByLabel("发布版本").fill("UI-1")
  await p.getByLabel("归档说明").fill("演示工程 · 本机临时仓库")
  await button("预览归档").click()
  await body("文件及 SHA-256")
  assert.ok(await button("确认归档到服务器…").isDisabled())
  await p.getByLabel("已核对版本、文件和归档说明").check()
  await button("确认归档到服务器…").click()
  await body("均已回读核对")
  await button("查询归档").click()
  await p.getByLabel("服务器版本").selectOption("UI-1")
  await button("核验归档").click()
  await body("本机原始提交回执一致")
  await a.screenshot("verified-archive")
  await p.getByLabel("服务器版本").selectOption("V1.0")
  assert.ok(!(await p.locator(".svn-release").innerText()).includes("本机原始提交回执一致"))
  await button("核验归档").click()
  await body("本机没有此版本的原始提交回执")
  assert.deepEqual(a.errors, [])
} catch (e) {
  console.error((await p.locator(".svn-foot,.tool-error").allInnerTexts()).join(" ").slice(-450))
  await a.screenshot("archive-error")
  throw e
} finally {
  await a.done()
}
