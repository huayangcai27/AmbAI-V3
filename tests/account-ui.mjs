import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { startDesktop, openTestFolder } from "./desktop.mjs"

const report = path.resolve("out/test/account-ui")
fs.mkdirSync(report, { recursive: true })
const profile = fs.mkdtempSync(path.join(report, "profile-"))
const a = await startDesktop({ mode: "agent", welcome: true, language: "en", report, profile })
const { page, app } = a
const button = (id) => page.locator('[data-account="' + id + '"]')
const settings = (id) => page.locator('[data-settings="' + id + '"]')
const section = (id) => page.locator('[data-settings-page="' + id + '"]')
const fill = (id, value) => page.locator('[name="' + id + '"]').fill(value)
const call = (op, args = {}, token = "") =>
  page.evaluate(([op, args, token]) => window.ambai.call(op, args, token), [op, args, token])
try {
  await a.ready()
  await app.evaluate(() => {
    const user = { id: 81, username: "demo", quota: 235000 }
    const mock = {
      "/api/status": {
        password_login_enabled: true,
        password_login_encryption_enabled: false,
        turnstile_check: false,
        quota_display_type: "USD",
        quota_per_unit: 500000
      },
      "/api/user/login": {
        user,
        session: { sid: "test-sid" },
        access_token: "fake-dashboard",
        access_expires_at: Math.floor(Date.now() / 1000) + 3600
      },
      "/api/user/self": user,
      "/api/token/": {
        total: 2,
        items: [
          {
            id: 31,
            user_id: 81,
            name: "Office",
            status: 1,
            expired_time: -1,
            unlimited_quota: true,
            remain_quota: 0
          },
          {id:32,user_id:81,name:"Office B",status:1,expired_time:-1,unlimited_quota:true,remain_quota:0}
        ]
      },
      "/api/token/31/key": { key: "fake-internal-secret" },
      "/v1/models": [{ id: "gpt-office" }, { id: "deepseek-flash" }],
      "/api/user/auth/logout": {}
    }
    globalThis.fetch = async (input) => {
      const url = new URL(input)
      if (url.origin !== "http://192.168.46.26:3000" || !(url.pathname in mock))
        throw Error("unexpected request")
      return Response.json(
        { success: true, data: mock[url.pathname] },
        { headers: { "Set-Cookie": "new_api_refresh=test-cookie; HttpOnly; Path=/api/user/auth" } }
      )
    }
    const { Readable } = process.getBuiltinModule("stream")
    const { EventEmitter } = process.getBuiltinModule("events")
    process.getBuiltinModule("https").get = (url, opts, cb) => {
      if (
        String(url) !== "https://models.example.com/v1/models" ||
        opts.headers.Authorization !== "Bearer fake-external-secret"
      )
        throw Error("unexpected external request")
      const req = new EventEmitter()
      setImmediate(() => {
        const res = Readable.from([Buffer.from(JSON.stringify({ data: [{ id: "deepseek-flash" }] }))])
        res.statusCode = 200
        cb(res)
      })
      return req
    }
  })
  await page.locator('[data-onboarding="next"]').click()
  await page.getByRole("button", {name:"跳过检查", exact:true}).click()
  await page.locator('[data-onboarding="login"]').click()
  await button("welcome").waitFor()
  await a.screenshot("login-welcome")
  for (const [step, name] of [
    ["login", "office"],
    ["external", "external"]
  ]) {
    await button(step).click()
    await button("form").waitFor()
    await a.screenshot("login-" + name)
    await button("back").click()
  }
  await button("skip").click()
  await page.locator('[data-onboarding="next"]').click()
  await page.locator('[data-onboarding="next"]').click()
  await page.getByRole("button",{name:"打开已有工程",exact:true}).click()
  await page.locator(".aw-projects").waitFor()
  await a.screenshot("project-picker")
  await openTestFolder(a)
  const project = await call("open", { source: "restore" })
  const knowledge = (args = { action: "inspect" }) => call("knowledge", args, project.token)
  const dirs = (await knowledge()).directories.filter((d) => d.counts.code).map((d) => d.directory)
  assert.ok(dirs.length)
  await knowledge({
    action: "grant",
    directory: dirs[0],
    directories: [dirs[0]],
    kinds: ["code"],
    writes: false
  })
  const field = page.getByLabel("输入任务", { exact: true })
  await field.fill("/mdk_guide get_status")
  await field.press("Enter")
  await page.locator('.ac-result[data-status="failed"],.ac-result[data-status="completed"]').first().waitFor()
  await field.fill("切换服务保留草稿")
  await page
    .getByLabel("选择附件", { exact: true })
    .setInputFiles([{ name: "附件.log", mimeType: "text/plain", buffer: Buffer.from("example") }])
  const attachment = page.getByRole("button", { name: "移除 附件.log", exact: true })
  await attachment.waitFor()
  const index = await call("agentIndex")
  assert.ok(index.tasks.length)
  const history = await call("agentTask", { id: index.tasks[0].id })
  const grants = (await knowledge()).grants
  assert.ok(grants.length)
  const catalog = () => call("agentCatalog", {}, project.token)
  const { enabled } = await catalog()
  async function verify(models) {
    await page.locator("dialog[data-account]").waitFor({ state: "hidden" })
    const c = await catalog()
    assert.deepEqual(
      c.models.map((m) => m.id),
      models
    )
    assert.doesNotMatch(
      JSON.stringify(c),
      /fake-dashboard|fake-internal-secret|fake-external-secret|test-password/
    )
    assert.deepEqual(c.enabled, enabled)
    assert.deepEqual(await call("agentIndex"), index)
    assert.deepEqual(await call("agentTask", { id: history.id }), history)
    assert.deepEqual((await knowledge()).grants, grants)
    assert.equal(await field.inputValue(), "切换服务保留草稿")
    await attachment.waitFor()
  }
  await verify([])
  await button("open").click()
  await button("manage").click()
  await button("login").click()
  await fill("username", "demo")
  await fill("password", "test-password")
  await button("submit").click()
  const office = ["gpt-office", "deepseek-flash"]
  await verify(office)
  const select = async (name, label) => {
    await page.locator(".ac-compose").getByRole("button", { name, exact: true }).click()
    const menu = page.getByRole("listbox", { name, exact: true })
    await menu.waitFor()
    if (name === "思考深度") {
      assert.deepEqual(await menu.getByRole("option").allTextContents(), ["默认思考深度", "关闭", "低", "高", "最高"])
      await a.screenshot("deepseek-" + label)
    }
    await menu.getByRole("option").filter({ hasText: label }).click()
  }
  await select("模型", "deepseek-flash")
  await select("思考深度", "最高")
  const depth = page.locator(".ac-compose").getByRole("button", { name: "思考深度", exact: true })
  assert.equal(await depth.textContent(), "最高")
  await select("模型", "服务默认模型")
  assert.equal(await depth.textContent(), "默认深度")
  await button("open").filter({ hasText: "demo" }).waitFor()
  await button("open").click()
  await button("menu-switch").waitFor()
  await a.screenshot("account-menu")
  await button("settings").click()
  await settings("account").click()
  await section("account").filter({ hasText: "demo" }).waitFor()
  // 单窗口设置覆盖在工作台上，输入框保留布局，但不能接收指针输入。
  assert.ok(await field.evaluate(el => {
    const r = el.getBoundingClientRect()
    return !el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
  }))
  await a.screenshot("account-settings")
  await page.keyboard.press("Control+f")
  assert.ok(await settings("search").evaluate((input) => input === document.activeElement))
  await settings("search").fill("快捷键")
  await settings("paths").waitFor({ state: "hidden" })
  await settings("keys").click()
  await section("keys").filter({ hasText: "Ctrl+Alt+B" }).waitFor()
  await settings("back").click()
  await verify(office)
  await page.keyboard.press("Control+Comma")
  await settings("account").click()
  await section("account").waitFor()
  await settings("paths").click()
  await section("paths").waitFor()
  await page.keyboard.press("Escape")
  await verify(office)

  // 退出与切换均须确认。取消时仍可用同一服务和原任务草稿。
  await button("open").click()
  await button("menu-switch").click()
  await button("cancel").click()
  await verify(office)
  await button("open").click()
  await button("menu-switch").click()
  await button("confirm-switch").click()
  await button("external").click()
  await fill("baseUrl", "https://models.example.com/v1")
  await fill("apiKey", "fake-external-secret")
  await button("submit").click()
  await verify(["deepseek-flash"])
  await select("思考深度", "关闭")
  assert.equal(await depth.textContent(), "关闭")
  assert.equal((await call("agentTask", { id: history.id })).options.effort, "none")
  await select("思考深度", "默认思考深度")
  await button("open").filter({ hasText: "models.example.com" }).waitFor()
  await a.screenshot("account-external-model")
  await page.keyboard.press("Control+Comma")
  await settings("account").click()
  await section("account").filter({ hasText: "models.example.com" }).waitFor()
  await settings("logout").click()
  await button("cancel").click()
  await settings("back").click()
  await verify(["deepseek-flash"])
  await button("open").click()
  await button("menu-logout").click()
  await button("confirm-logout").click()
  await verify([])
  assert.deepEqual(a.errors, [])
  console.log("PASS 1920×1080 · 账号菜单、设置搜索与快捷键、内外网切换和退出确认 · 授权、任务、草稿、附件与扩展保持一致")
} catch (e) {
  await a.describe()
  await a.screenshot("error")
  throw e
} finally {
  await a.done()
}
