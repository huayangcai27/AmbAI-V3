import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { startDesktop } from "./desktop.mjs"

// 恢复会话早于首个窗口就绪，必须先替换两个网络入口再加载主进程。
function boot(root) {
  require("electron").app.setAppPath(root)
  const { Readable } = require("node:stream")
  const { EventEmitter } = require("node:events")
  const user = { id: 81, username: "demo", quota: 235000 }
  const session = {
    user,
    session: { sid: "test-sid" },
    access_token: "fake-dashboard",
    access_expires_at: Math.floor(Date.now() / 1000) + 3600
  }
  const mock = {
    "/api/status": {
      password_login_enabled: true,
      password_login_encryption_enabled: false,
      turnstile_check: false,
      quota_display_type: "USD",
      quota_per_unit: 500000
    },
    "/api/user/login": session,
    "/api/user/auth/refresh": session,
    "/api/user/self": user,
    "/api/token/": {
      total: 1,
      items: [
        { id: 31, user_id: 81, name: "AmbAI", status: 1, expired_time: -1, unlimited_quota: true, remain_quota: 0 }
      ]
    },
    "/api/token/31/key": { key: "fake-internal-secret" },
    "/v1/models": [{ id: "gpt-office" }],
    "/api/user/auth/logout": {}
  }
  globalThis.loginRequests = []
  globalThis.offline = process.argv.includes("--mock-offline")
  let empty=false
  globalThis.createdTokens=0
  globalThis.fetch = async (input,init) => {
    const url = new URL(input)
    if(url.pathname==="/api/user/login") empty=true
    globalThis.loginRequests.push(url.pathname)
    if (url.origin !== "http://192.168.46.26:3000" || !Object.hasOwn(mock, url.pathname))
      throw Error("unexpected request")
    if(url.pathname==="/api/token/"){
      if(init.method==="POST"){
        globalThis.createdTokens++
        if(!empty||JSON.parse(init.body).name!=="AmbAI") throw Error("unexpected token creation")
        empty=false
        return Response.json({success:true})
      }
      if(empty)return Response.json({success:true,data:{total:0,items:[]}})
    }
    return Response.json(
      { success: true, data: mock[url.pathname] },
      { headers: { "Set-Cookie": "new_api_refresh=test-cookie; HttpOnly; Path=/api/user/auth" } }
    )
  }
  require("node:https").get = (url, opts, cb) => {
    if (
      String(url) !== "https://models.example.com/v1/models" ||
      opts.headers.Authorization !== "Bearer fake-external-secret"
    )
      throw Error("unexpected external request")
    globalThis.loginRequests.push("external")
    const req = new EventEmitter()
    setImmediate(() => {
      if (globalThis.offline) return req.emit("error", Error("offline"))
      const res = Readable.from([Buffer.from(JSON.stringify({ data: [{ id: "external-model" }] }))])
      res.statusCode = 200
      cb(res)
    })
    return req
  }
  require(require("node:path").join(root, "out/main.cjs"))
}

const report = path.resolve("out/test/account-restart")
fs.mkdirSync(report, { recursive: true })
const appRoot = fs.mkdtempSync(path.join(report, "wrapper-"))
const profile = path.join(appRoot, "profile")
const file = path.join(profile, "model-session.bin")
fs.writeFileSync(path.join(appRoot, "package.json"), JSON.stringify({ name: "ambai-test", main: "boot.cjs" }))
fs.writeFileSync(path.join(appRoot, "boot.cjs"), "(" + boot.toString() + ")(" + JSON.stringify(process.cwd()) + ")")
const secrets = /fake-dashboard|test-cookie|fake-internal-secret|fake-external-secret|test-password/

async function run(before, after, offline = false) {
  const a = await startDesktop({
    mode: "agent",
    fixture: false,
    welcome: true,
    report,
    profile,
    appRoot,
    extra: offline ? ["--mock-offline"] : []
  })
  const { page } = a
  const button = (id) => page.locator('[data-account="' + id + '"]')
  const fill = (id, value) => page.locator('[name="' + id + '"]').fill(value)
  const verify = async (model) => {
    const catalog = await page.evaluate(() => window.ambai.call("agentCatalog", {}, ""))
    assert.deepEqual(catalog.models.map((m) => m.id), model ? [model] : [])
    assert.equal(catalog.available, !!model)
    assert.doesNotMatch(JSON.stringify(catalog), secrets)
    assert.equal(fs.existsSync(file), !!model)
    if (model) {
      const blob = fs.readFileSync(file)
      assert.ok(blob.length > 0)
      assert.doesNotMatch(blob.toString(), secrets)
      assert.doesNotMatch(blob.toString("utf16le"), secrets)
    }
  }
  try {
    await a.ready()
    if (before) {
      await button("open").locator("small").filter({ hasNotText: /^登录$/ }).waitFor()
      assert.equal(await page.locator("dialog[data-account]").count(), 0)
    } else if (after) {
      const next = page.locator('[data-onboarding="next"]')
      await next.click()
      await page.getByRole("button", {name:"跳过检查", exact:true}).click()
      await page.locator('[data-onboarding="login"]').click()
      await button("welcome").waitFor()
    } else {
      assert.equal(await page.locator("dialog[open]").count(), 0)
      assert.equal(await page.evaluate(() => localStorage.getItem("next.localFirst")), "1")
    }
    if (offline) {
      const pending = await page.evaluate(() => window.ambai.call("agentCatalog", {}, ""))
      assert.equal(pending.retryLogin, true)
      assert.equal(pending.available, false)
      assert.deepEqual(pending.models, [])
      assert.ok(fs.existsSync(file))
      await button("open").click()
      await button("manage").click()
      await a.app.evaluate(() => { globalThis.offline = false })
      await button("retry").click()
      await button("done").click()
      await page.locator("dialog[data-account]").waitFor({ state: "hidden" })
    }
    await verify(before)
    const requests = await a.app.evaluate(() => globalThis.loginRequests)
    assert.equal(await a.app.evaluate(()=>globalThis.createdTokens),0)
    assert.ok(!requests.includes("/api/user/login"), "不得自动重发密码")
    if (!before) assert.deepEqual(requests, [])
    if (offline) assert.deepEqual(requests, ["external", "external"])
    if (before === after) return
    if (before) {
      await button("open").click()
      await button("manage").click()
    }
    if (after === "gpt-office") {
      await button("login").click()
      await fill("username", "demo")
      await fill("password", "test-password")
    } else if (after === "external-model") {
      await button("switch").click()
      await button("confirm-switch").click()
      await button("external").click()
      await fill("baseUrl", "https://models.example.com/v1")
      await fill("apiKey", "fake-external-secret")
    }
    await button(after ? "submit" : "logout").click()
    if (!after) await button("confirm-logout").click()
    await page.locator("dialog[data-account]").waitFor({ state: "hidden" })
    if (!before && after) {
      assert.equal(await a.app.evaluate(()=>globalThis.createdTokens),1)
      await page.locator('.ab-guide[data-step="4"]').waitFor()
      for (let i = 0; i < 3; i++) await page.locator('[data-onboarding="next"]').click()
    }
    await verify(after)
  } catch (error) {
    await a.screenshot("error-" + (before || "start"))
    throw error
  } finally {
    await a.done()
    assert.deepEqual(a.errors, [])
  }
}

await run(null, "gpt-office")
await run("gpt-office", "external-model")
await run("external-model", "external-model", true)
await run("external-model", null)
await run(null, null)
console.log("PASS 1920×1080 · 内网、外网重启恢复，外网断网重试，凭据无明文，退出后重启不恢复")
