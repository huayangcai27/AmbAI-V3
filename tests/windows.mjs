import path from "node:path"
import fs from "node:fs"
import { strict as assert } from "node:assert"
import { startDesktop } from "./desktop.mjs"
const report = path.resolve(process.argv[2] || "out/test/windows")
const profile = path.join(report, "profile-" + Date.now())
const r = { time: new Date().toISOString(), steps: [] }
const ok = (x) => {
  console.log("PASS", x)
  r.steps.push(x)
}
async function check(stage) {
  const a = await startDesktop({ report, profile }),
    { page: p } = a
  const btn = (n) => p.getByRole("button", { name: n, exact: true }).first().click()
  try {
    await a.ready()
    const main = path.join(profile, "examples/DualTarget/main.c")
    if (stage === 1) {
      await p
        .locator(".editor-host .view-lines")
        .first()
        .click({ position: { x: 2, y: 6 } })
      await p.keyboard.press("Control+Home")
      await p.keyboard.insertText("/* 未保存草稿 */\n")
      await p.locator(".filebar").filter({ hasText: "*" }).waitFor()
      await p.locator("[data-action=tools]").click()
      await p.getByLabel("背景 HEX").fill("#FAF7EF")
      await btn("应用")
      await p.locator("button[title='自动隐藏']").first().click()
      await p.locator(".edge-tabs").waitFor()
      await p.waitForFunction(
        () =>
          localStorage.getItem("next.layout.v1.work") &&
          !localStorage.getItem("next.layout.v1.work").includes('"project"')
      )
      assert.ok(!fs.readFileSync(main, "utf8").includes("未保存草稿"))
      ok("draft stays off disk, custom HEX, persisted auto hide")
      return
    }
    if (stage === 2) {
      await p.locator(".editor-host .view-lines").filter({ hasText: "未保存草稿" }).waitFor()
      assert.ok(!fs.readFileSync(main, "utf8").includes("未保存草稿"))
      assert.equal(
        (await p.evaluate(() => document.documentElement.style.getPropertyValue("--bg"))).toUpperCase(),
        "#FAF7EF"
      )
      await p.locator(".edge-tabs button").click()
      await p.locator(".root-tree").waitFor()
      ok("restart recovery after window destruction, appearance and layout")
      await p.locator("[title='窗口选项']").first().click()
      const popup = a.app.waitForEvent("window", { timeout: 8000 })
      await btn("移至新窗口")
      const second = await popup
      second.on("console", (m) => console.log("child", m.type(), m.text().slice(0, 180)))
      console.log("child URL", second.url())
      console.log(
        "windows",
        await a.app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().map((w) => [
            w.getTitle(),
            w.webContents.getURL(),
            w.webContents.isLoading()
          ])
        )
      )
      await second.locator(".root-tree").waitFor({ timeout: 6500 })
      assert.equal(await second.evaluate(() => typeof window.require), "undefined")
      await second.screenshot({ path: path.join(report, "popout.png") })
      await second.close()
      await p.locator(".root-tree").waitFor()
      ok("pop out to native child and dock on close")
      await p.locator("button[title='关闭文档']").click()
      await btn("放弃修改")
      await p.locator(".filebar .selected").waitFor({ state: "detached" })
      ok("explicit discard")
      return
    }
    assert.equal(await p.locator(".filebar .selected").innerText(), "main.c")
    assert.equal(await p.getByText("未保存草稿", { exact: false }).count(), 0)
    ok("discarded draft not resurrected")
  } catch (e) {
    console.log(
      "state at failure",
      await a.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((w) => [
          w.getTitle(),
          w.webContents.getURL(),
          w.webContents.isLoading()
        ])
      )
    )
    console.log(
      "state",
      (await p.locator(".warningbar,footer,[role=dialog]").allTextContents()).join(" ").slice(-500)
    )
    await a.screenshot("problem" + stage)
    throw e
  } finally {
    await a.done()
  }
}
for (let i = 1; i <= 3; i++) await check(i)
r.passed = true
fs.writeFileSync(path.join(report, "report.json"), JSON.stringify(r, null, 2))
