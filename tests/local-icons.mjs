import fs from "node:fs"
import path from "node:path"
import assert from "node:assert/strict"
import { startDesktop } from "./desktop.mjs"

const report = path.resolve(process.argv[2] || "out/test/local-icons")
fs.mkdirSync(report, { recursive: true })
const profile = fs.mkdtempSync(path.join(report, "icons-"))
const installed = path.resolve("runtime/icons/uv5")
const results = []
const pass = (s) => {
  results.push(s)
  console.log("PASS", s)
}
async function run(reopen) {
  const a = await startDesktop({ report, profile })
  const p = a.page
  const menu = async () => {
    await p.locator('[data-action="tools"]').click()
    await p.locator(".appearance").waitFor()
  }
  const style = p.getByLabel("工具栏与工程树图标")
  const apply = async () => {
    await p.getByRole("button", { name: "应用", exact: true }).click()
    await p.locator(".appearance").waitFor({ state: "detached" })
  }
  const rendered = async (native) => {
    const key = native ? 'img[data-uv-icon="save"]' : "svg"
    await p.locator('.toolbar [data-action="save"] ' + key).waitFor()
    const actual = await p.evaluate(async () => {
      const imgs = [...document.querySelectorAll("img[data-uv-icon]")]
      await Promise.all(imgs.map((img) => img.decode()))
      const tools = [...document.querySelectorAll(".toolbar button")].filter(
        (e) => !e.classList.contains("tool-more")
      )
      return {
        total: tools.length,
        tools: tools.map((b) => [b.dataset.action || "multiProject", b.querySelector("img")?.dataset.uvIcon]),
        images: imgs.map((img) => [img.dataset.uvIcon, img.naturalWidth, img.naturalHeight, img.src])
      }
    })
    if (!native) return assert.equal(actual.images.length, 0)
    assert.equal(actual.total, 38)
    for (const [cmd, id] of actual.tools) assert.equal(id, cmd)
    for (const [id, w, h, src] of actual.images) {
      assert.equal(w, 16, id)
      assert.ok([15, 16].includes(h), id)
      assert.equal(
        src,
        "data:image/png;base64," + fs.readFileSync(path.join(installed, id + ".png")).toString("base64"),
        id
      )
    }
  }
  try {
    await p.context().setOffline(true)
    await a.ready()
    if (reopen) {
      await rendered(false)
      await menu()
      assert.equal(await style.inputValue(), "vector")
      await style.selectOption("original")
      await rendered(true)
      await apply()
      await rendered(true)
      pass("重启后仍为所选矢量样式，再切换至 Keil 原图并应用")
    } else {
      await rendered(true)
      const host = await p.evaluate(() => window.ambai.call("host", {}))
      assert.equal(Object.keys(host.localIcons).length, 70)
      for (const [id, src] of Object.entries(host.localIcons))
        assert.equal(
          src,
          "data:image/png;base64," + fs.readFileSync(path.join(installed, id + ".png")).toString("base64")
        )
      await a.screenshot("editor")
      pass("70 个原图文件与主进程提供的内容一致，编辑模式 38 个工具按钮全部显示对应 PNG")
      await menu()
      assert.equal(await style.inputValue(), "auto")
      await style.selectOption("original")
      await a.screenshot("preference")
      await style.selectOption("vector")
      await rendered(false)
      await p.keyboard.press("Escape")
      await rendered(true)
      pass("矢量预览和取消，恢复原图")
      await menu()
      await p.locator(".appearance select").first().selectOption("dark")
      await rendered(false)
      await style.selectOption("original")
      await rendered(true)
      await a.screenshot("dark-original")
      await p.keyboard.press("Escape")
      await menu()
      await style.selectOption("vector")
      await apply()
      await rendered(false)
      pass("深色默认用矢量，显式选择可强制使用原图，保存偏好")
    }
    assert.deepEqual(a.errors, [])
  } catch (e) {
    await a.screenshot("failure")
    throw e
  } finally {
    await a.done()
  }
}
await run(false)
await run(true)
fs.writeFileSync(path.join(report, "report.json"), JSON.stringify({ results }, null, 2))
