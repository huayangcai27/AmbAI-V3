// 只在临时用户目录验证关闭选择，不访问真实账号、工程、硬件或用户的桌面实例。
import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as wait } from "node:timers/promises"
import fs from "node:fs"
import path from "node:path"
import { startDesktop, modePage } from "./desktop.mjs"
import { buildFakeCli, writeFakeReply, fakeRequest } from "./agentCli-fixture.mjs"
const dir = path.resolve("out/test/agent-close")
fs.mkdirSync(dir, { recursive: true })
const profile = fs.mkdtempSync(path.join(dir, "profile-"))
const cli = buildFakeCli(profile)
process.env.CODEX_HOME = path.join(profile, "empty-home")
fs.mkdirSync(process.env.CODEX_HOME)
const db = new DatabaseSync(path.join(profile, "next.sqlite"))
db.exec("CREATE TABLE settings(k TEXT PRIMARY KEY, v TEXT NOT NULL)")
db.prepare("INSERT INTO settings VALUES(?,?)").run("tools", JSON.stringify({ codex: cli }))
db.close()
const config = { mode: "agent", language: "en", profile, report: dir }
const call = (page, op, args = {}, token = "") =>
  page.evaluate(([op, args, t]) => window.ambai.call(op, args, t), [op, args, token])
const until = async (check, title) => {
  const end = Date.now() + 12000
  while (Date.now() < end) {
    if (await check()) return
    await wait(60)
  }
  throw Error("超时 " + title)
}
const first = await startDesktop(config)
try {
  await first.ready()
  const { page, app } = first
  const host = await call(page, "host")
  assert.equal(host.tools.codex, cli)
  assert.equal(path.resolve(host.data), profile)
  const field = page.locator(".ac-compose textarea")
  writeFakeReply(cli, 1, { action: "answer", answer: "仅测试", plan: "", tool: "" }, { delay: 48000 })
  await field.fill("关闭恢复测试")
  await field.press("Enter")
  await until(() => fakeRequest(cli, 1), "等待本机请求")
  await app.evaluate(({ dialog }) => {
    globalThis.closeSamples = []
    const choices = [2, 0, 1]
    dialog.showMessageBox = async (_parent, args) => {
      if (args.title !== "关闭 Agent" || args.buttons?.join("·") !== "后台继续·停止并关闭·取消")
        throw Error("出现非预期确认框")
      const response = choices.shift()
      globalThis.closeSamples.push(response)
      return { response }
    }
  })
  const close = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  const count = () => app.evaluate(() => globalThis.closeSamples.length)
  await close()
  await until(async () => (await count()) === 1, "取消")
  assert.equal((await call(page, "agentIndex")).tasks[0].status, "running")
  console.log("PASS 取消关窗保留任务")
  await close()
  await until(async () => (await count()) === 2, "后台")
  assert.equal((await call(page, "agentIndex")).tasks[0].status, "running")
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore())
  await call(page, "switchMode", { mode: "ide", detached: true })
  const ide = await modePage(first, "ide")
  await ide.locator(".filebar .selected").waitFor()
  await app.evaluate(({ BaseWindow, BrowserWindow }) => {
    const editor = BaseWindow.getAllWindows().find((w) => w !== BrowserWindow.getAllWindows()[0])
    editor.close()
  })
  await until(async () => !(await call(page, "surface")).detached, "关闭独立 IDE")
  assert.equal(await count(), 2)
  console.log("PASS 后台继续与独立 IDE 窗口合并")
  const closed = app.waitForEvent("close", { timeout: 18000 })
  await close()
  await closed
} finally {
  await first.done()
}
const restart = await startDesktop(config)
try {
  await restart.ready()
  const index = await call(restart.page, "agentIndex")
  assert.equal(index.tasks.length, 1)
  assert.equal(index.tasks[0].status, "stopped")
  assert.equal(fakeRequest(cli, 2), undefined)
  console.log("PASS 停止并关闭，重启未重试")
} finally {
  await restart.done()
}
const sample = path.join(profile, "examples", "DualTarget", "Demo.uvprojx")
const log = fs.readFileSync(sample)
const explicit = await startDesktop({ ...config, project: sample })
try {
  await explicit.ready()
  const page = explicit.page
  assert.equal((await call(page, "surface")).role, "ide")
  const p = await call(page, "open", { source: "restore" })
  assert.equal(p.entry, sample)
  assert.equal(p.targets.find((t) => t.id === p.active)?.backend, "AC6")
  await page.locator("[data-action=agent]").click()
  await (await modePage(explicit, "agent")).locator(".ac-compose textarea").waitFor()
  assert.deepEqual(fs.readFileSync(sample), log)
  console.log("PASS 明确工程文件以 IDE 打开，未改动工程文件")
} finally {
  await explicit.done()
}
