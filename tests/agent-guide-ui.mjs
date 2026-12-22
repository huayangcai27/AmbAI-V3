// 严格校验内置离线说明。模型使用独立替身，既不启动配置中的服务，也不调用真实模型。
import { startDesktop, openTestFolder, openAgentPage, returnAgentChat } from "./desktop.mjs"
import { buildFakeCli, fakeRequest, writeFakeReply } from "./agentCli-fixture.mjs"
import { DatabaseSync } from "node:sqlite"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
const dir = path.resolve("out/test/agent-guide")
fs.mkdirSync(dir, { recursive: true })
const profile = fs.mkdtempSync(path.join(dir, "local-"))
const exe = buildFakeCli(profile)
const db = new DatabaseSync(path.join(profile, "next.sqlite"))
db.exec("CREATE TABLE settings(k TEXT PRIMARY KEY,v TEXT NOT NULL)")
db.prepare("INSERT INTO settings VALUES(?,?)").run("tools", JSON.stringify({ codex: exe }))
db.close()
const a = await startDesktop({ mode: "agent", language: "en", profile, report: dir })
const p = a.page
const ipc = (op, args = {}, token = "") =>
  p.evaluate(([op, args, token]) => window.ambai.call(op, args, token), [op, args, token])
try {
  await a.ready()
  assert.equal((await ipc("host")).tools.codex, exe)
  await p.locator("[data-agent-action=projects]").click()
  await openTestFolder(a)
  const project = await ipc("open", { source: "restore" })
  assert.equal(project.root, path.join(profile, "examples", "DualTarget"))
  const catalog = await ipc("agentCatalog", {}, project.token)
  const item = catalog.mcp.find((m) => m.id === "mdkdebug")
  if (!item || item.disabled) {
    console.log("SKIP 本机未配置受支持的 mdkdebug 离线说明，未执行外部服务。")
  } else {
    await openAgentPage(p, "extensions")
    const modal = p.getByRole("dialog", { name: /技能和 MCP/ })
    await modal.getByRole("button", { name: /^MCP/ }).click()
    await modal.getByRole("checkbox", { name: /mdkdebug/ }).check()
    await modal.locator(".ax-primary").click()
    await modal.waitFor({ state: "hidden" })
    await returnAgentChat(p)
    const field = p.locator("textarea[aria-label=输入任务]")
    await field.pressSequentially("/mdk")
    await p
      .locator(".ac-menu")
      .getByRole("option", { name: /mdk_guide/ })
      .click()
    assert.equal(await field.inputValue(), "/mdk_guide ")
    await field.pressSequentially("get_status")
    assert.equal(await field.inputValue(), "/mdk_guide get_status")
    await field.press("Enter")
    await p.locator(".ac-result[data-status=done]").waitFor()
    await p
      .locator(".ac-thread")
      .getByText(/本机离线说明/)
      .first()
      .waitFor()
    assert.equal(fakeRequest(exe, 1), undefined)
    const actions=p.locator(".ac-message-actions").first()
    if(await p.evaluate(()=>matchMedia("(hover:hover) and (pointer:fine) and (not (any-pointer:coarse))").matches)){
      await actions.locator("..").hover()
      const opacity=()=>actions.evaluate(el=>Number(getComputedStyle(el).opacity))
      await p.waitForTimeout(180)
      assert.equal(await opacity(),1)
      await p.mouse.move(2,2)
      await p.waitForTimeout(100)
      assert.equal(await opacity(),1)
      await p.waitForTimeout(400)
      assert.equal(await opacity(),0)
      await p.keyboard.press("Tab")
      await actions.locator("button").first().focus()
      await p.waitForTimeout(180)
      assert.equal(await opacity(),1)
      await field.focus()
    }
    await a.screenshot("offline-guide")
    writeFakeReply(exe, 1, { mode:"context", topic:0, corrects:0, title:"普通提问", answer:"" })
    writeFakeReply(exe, 2, "独立回合完成\n\n```c\nint value = 0;\n```")
    await field.fill("普通提问")
    await field.press("Enter")
    await p.locator(".ac-thread").getByText("独立回合完成", { exact: true }).waitFor()
    for(const n of [1,2]) assert.ok(!/mdk_guide|get_status|server\.py|本机离线说明/.test(fakeRequest(exe,n).input))
    const code=p.locator(".ac-code").last()
    await code.hover()
    await p.waitForTimeout(180)
    assert.equal(await code.locator(".ac-line button").evaluate(el=>getComputedStyle(el).opacity),"1")
    assert.deepEqual(a.errors, [])
    console.log("PASS 已按项目启用，只查静态声明，后续未带入工具资料")
  }
} catch (error) {
  await a.describe()
  await a.screenshot("guide-error")
  throw error
} finally {
  await a.done()
}
