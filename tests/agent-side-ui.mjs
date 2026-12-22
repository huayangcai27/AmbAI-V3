// 通过真实桌面交互和主进程 API 验证侧边对话。仅替换模型，不写入任务或对话记录。
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as pause } from "node:timers/promises"
import { desktopSize, openTestFolder, openAgentPage, returnAgentChat, startDesktop } from "./desktop.mjs"
import { buildFakeCli, fakeRequest, writeFakeReply } from "./agentCli-fixture.mjs"

const dir = path.resolve(process.argv[2] || "out/test/agent-side-ui")
fs.mkdirSync(dir, { recursive: true })
const profile = fs.mkdtempSync(path.join(dir, "profile-"))
const exe = buildFakeCli(profile)
process.env.CODEX_HOME = path.join(profile, "codex-home")
fs.mkdirSync(process.env.CODEX_HOME)
const db = new DatabaseSync(path.join(profile, "next.sqlite"))
db.exec("CREATE TABLE settings(k TEXT PRIMARY KEY, v TEXT NOT NULL)")
db.prepare("INSERT INTO settings VALUES(?,?)").run("tools", JSON.stringify({ codex: exe }))
db.close()

const desktop = await startDesktop({ mode: "agent", language: "en", profile, report: dir })
const page = desktop.page
const call = (op, args = {}, token = "") =>
  page.evaluate(([op, args, token]) => window.ambai.call(op, args, token), [op, args, token])
const task = (id) => call("agentTask", { id })
const history = (id, token) => call("agentSide", { id, action: "get" }, token)
const main = page.locator('textarea[aria-label="输入任务"]')
const attachment = page.locator('.ac-chip[title="采样记录.log"]')
const side = (name) => page.locator("[data-side-chat=" + name + "]")
const rail = (name) => page.locator("[data-rail=" + name + "]")
const panel = (name) => page.locator("[data-tool-panel=" + name + "]")
const state = (name) => page.locator(".ac-result[data-status=" + name + "]").waitFor()
const held = { delay: 120000 } // 保持请求未完成，实际进度依赖请求落盘和界面状态，结束时主动停止。

async function request(n, marker) {
  const end = Date.now() + 15000
  while (!fakeRequest(exe, n) && Date.now() < end) await pause(60)
  const record = fakeRequest(exe, n)
  assert.ok(record?.input.includes(marker), "第 " + n + " 次请求应包含 " + marker)
  assert.equal(record.args[record.args.indexOf("--sandbox") + 1], "read-only")
  assert.ok(record.args.includes("--ephemeral"))
  assert.equal(record.inheritedThread, false)
  return record.input
}
async function submit(text) {
  await main.fill(text)
  await page.locator(".ac-compose .ac-send:enabled").waitFor()
  await main.press("Enter")
  await page.waitForFunction(() => document.querySelector('textarea[aria-label="输入任务"]')?.value === "")
}
async function select(id) {
  const selector = '[data-agent-task="' + id + '"]'
  await page.locator(selector).click()
  await page.locator(selector + '[aria-current="true"]').waitFor()
}
async function openPanel(name) {
  await rail(name).click()
  await panel(name).waitFor()
}
async function ask(n, text, answer, options) {
  writeFakeReply(exe, n, answer, options)
  await side("input").fill(text)
  await side("send").click()
  const sent = await request(n, text)
  if (!options) await panel("sideChat").getByText(answer, { exact: true }).waitFor()
  return sent
}

try {
  await desktop.ready()
  await main.waitFor()
  const host = await call("host")
  assert.equal(path.resolve(host.data), profile)
  assert.equal(path.resolve(host.tools.codex), exe, "未隔离模型，禁止继续发送")
  assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight]), desktopSize)
  assert.deepEqual((await call("agentIndex")).tasks, [])

  const first = "采样周期和上报周期有什么区别？"
  const queued = "再说明缓存深度的影响。"
  const draft = "请按每秒采样十次举例。"
  const question = "上报变慢会影响采样吗？"
  const reply = "如果采样和上报独立调度，降低上报频率不会改变采样周期，但要留意缓存容量。"
  writeFakeReply(exe, 1, { action: "answer", answer: "待停止的回答", plan: "", tool: "" }, held)
  await submit(first)
  await request(1, first)
  await state("running")
  const plain = (await call("agentIndex")).tasks[0].id
  await submit(queued)
  await page.locator(".ac-queue > summary").waitFor()
  await main.fill(draft)
  await page.locator('input[aria-label="选择附件"]').setInputFiles({
    name: "采样记录.log", mimeType: "text/plain", buffer: Buffer.from("尚未提交的采样数据")
  })
  await attachment.waitFor()
  const running = await task(plain)
  assert.equal(running.status, "running")
  assert.equal(running.queue.length, 1)

  await openPanel("sideChat")
  const sent = await ask(2, question, reply)
  assert.ok(!fakeRequest(exe, 2).args.includes("--output-schema"))
  assert.ok(sent.includes(first))
  for (const marker of [queued, draft, "采样记录.log", "尚未提交的采样数据"]) assert.ok(!sent.includes(marker))
  assert.equal(await main.inputValue(), draft)
  await attachment.waitFor()
  await side("quote").click()
  // 引用会在下一帧将焦点还给主输入框，等它完成再发下一次侧边追问。
  await page.waitForFunction(() => document.activeElement === document.querySelector('textarea[aria-label="输入任务"]'))
  const quoted = draft + "\n\n【侧边对话引用】\n> " + reply + "\n\n"
  assert.equal(await main.inputValue(), quoted)
  await attachment.waitFor()
  assert.deepEqual(await task(plain), running)
  assert.equal(fakeRequest(exe, 3), undefined)
  console.log("PASS 主任务执行中独立追问，附件与排队内容隔离，引用仅追加草稿")

  const follow = await ask(3, "如何估算缓存容量？", "不应出现的侧边回答", held)
  assert.ok(follow.includes(question) && follow.includes(reply))
  await page.keyboard.press("Control+Alt+b")
  await panel("sideChat").waitFor({ state: "hidden" })
  await page.keyboard.press("Control+Alt+b")
  await side("stop").click()
  await side("stop").waitFor({ state: "hidden" })
  const stopped = await history(plain)
  assert.ok(!stopped.pending)
  assert.deepEqual(stopped.messages.map((m) => m.text), [question, reply])
  assert.deepEqual(await task(plain), running)
  assert.equal(await main.inputValue(), quoted)
  await attachment.waitFor()
  await page.getByRole("button", { name: "停止当前任务", exact: true }).click()
  await state("stopped")
  console.log("PASS 关闭后重开仍可停止追问，主任务及其队列保持不变")

  await page.locator("[data-agent-action=projects]").click()
  await openTestFolder(desktop)
  const project = await call("open", { source: "restore" })
  assert.equal(path.resolve(project.root), path.join(profile, "examples", "DualTarget"))
  const source = path.join(project.root, "main.c")
  const before = fs.readFileSync(source)
  assert.equal(await main.inputValue(), "")
  assert.equal(await attachment.count(), 0)
  await assert.rejects(history(plain, project.token), /另一个工程或目标/)

  const prompt = "目录迁移后，如何确认编译结果没有变化？"
  const advice = "用相同的编译器和目标分别重建两份副本。先核对参编文件、头文件搜索路径和链接顺序，再比较生成的固件内容。"
  writeFakeReply(exe, 4, { action: "answer", answer: advice, plan: "", tool: "" })
  await submit(prompt)
  await request(4, prompt)
  await state("done")
  const projectId = (await call("agentIndex")).tasks.find((t) => t.id !== plain).id
  const finished = await task(projectId)
  assert.deepEqual(await page.locator("[data-rail]").evaluateAll((items) => items.map((item) => item.dataset.rail)),
    ["summary", "sideChat", "changes", "verification"])
  await openPanel("summary")
  await panel("summary").getByText(prompt, { exact: true }).first().waitFor()
  assert.equal(await page.locator(".aw-panel-head select").count(), 0)
  const width = () => page.locator(".aw-tools").evaluate((el) => el.clientWidth)
  const initialWidth = await width()
  const grip = await page.locator(".aw-grip").boundingBox()
  assert.ok(grip)
  await page.mouse.move(grip.x + 2, grip.y + 100)
  await page.mouse.down()
  await page.mouse.move(grip.x - 110, grip.y + 100, { steps: 4 })
  await page.mouse.up()
  const resized = await width()
  assert.ok(resized > initialWidth + 90)
  await page.locator('.aw-panel-head [title="最大化"]').click()
  assert.ok(await width() > resized + 300)
  await page.locator('.aw-panel-head [title="还原"]').click()
  await page.locator('.aw-panel-head [title="最大化"]').waitFor()
  assert.equal(await width(), resized)
  await page.mouse.move(1, 1)
  await desktop.screenshot("summary")
  await openPanel("changes")
  await openPanel("verification")
  const toggle = page.locator("[data-agent-action=toggle-panel]")
  await toggle.click()
  await panel("verification").waitFor({ state: "hidden" })
  await toggle.click()
  await panel("verification").waitFor()
  await openAgentPage(page, "versions")
  await page.locator("[data-tool-panel=versions]").waitFor()
  assert.equal(await page.locator("[data-rail]").count(), 0)
  await returnAgentChat(page)
  await panel("verification").waitFor()
  assert.deepEqual(await task(projectId), finished)

  await openPanel("sideChat")
  await panel("sideChat").getByText("围绕当前任务追问").waitFor()
  assert.equal(await side("input").inputValue(), "")
  const explanation = "构建时间和路径可能写入文件。先对照链接映射表定位差异，再核查实际烧录区域，不能只看文件大小。"
  const scoped = await ask(5, "文件大小相同，为什么内容还会有差异？", explanation)
  assert.ok(scoped.includes(advice))
  for (const marker of [first, reply, draft, "#define PERIOD"]) assert.ok(!scoped.includes(marker))
  await page.mouse.move(1, 1)
  await desktop.screenshot("side-chat")
  assert.deepEqual(await task(projectId), finished)
  console.log("PASS 隔离工程中的任务摘要、最大化与还原、代码变更、验证和侧边问答")

  await select(plain)
  await openPanel("sideChat")
  await panel("sideChat").getByText(reply, { exact: true }).waitFor()
  assert.equal(await panel("sideChat").getByText(explanation).count(), 0)
  assert.equal(await main.inputValue(), quoted)
  await attachment.waitFor()
  await select(projectId)
  await openPanel("sideChat")
  await panel("sideChat").getByText(explanation, { exact: true }).waitFor()
  await side("clear").click()
  await page.getByRole("button", { name: "清空", exact: true }).click()
  await panel("sideChat").getByText("围绕当前任务追问").waitFor()
  const restored = await call("open", { source: "restore" })
  assert.deepEqual((await history(projectId, restored.token)).messages, [])
  assert.deepEqual(await task(projectId), finished)
  await select(plain)
  assert.deepEqual((await history(plain)).messages, stopped.messages)
  assert.deepEqual(fs.readFileSync(source), before)
  assert.equal(fakeRequest(exe, 6), undefined)
  assert.deepEqual(desktop.errors, [])
  console.log("PASS 切换任务恢复草稿和各自的对话，清空只影响当前侧聊，工程源码未改变")
} catch (error) {
  await desktop.describe()
  await desktop.screenshot("error")
  throw error
} finally {
  await desktop.done()
}
