// 独立用户目录、独立数据库和本地假 CLI。绝不把测试输入交给已登录的模型。
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as pause } from "node:timers/promises"
import { startDesktop, openTestFolder, openAgentPage, returnAgentChat } from "./desktop.mjs"
import { buildFakeCli, writeFakeReply, fakeRequest } from "./agentCli-fixture.mjs"

const dir = path.resolve(process.argv[2] || "out/test/agent-ui")
fs.mkdirSync(dir, { recursive: true })
const profile = fs.mkdtempSync(path.join(dir, "profile-"))
const exe = buildFakeCli(profile)
const home = path.join(profile, "codex-home")
fs.mkdirSync(home)
process.env.CODEX_HOME = home
const skill = path.join(home, "skills", "dialog-check", "SKILL.md")
fs.mkdirSync(path.dirname(skill), { recursive: true })
fs.writeFileSync(
  skill,
  ["---", "name: dialog-check", "description: 本机技能测试", "---", "技能正文 bf14，仅本轮选择时可见。"].join(
    "\n"
  )
)
const localConfig = [
  "[mcp_servers.disabledfixture]",
  "enabled = false",
  'command = "unavailable-placeholder"',
  "[mcp_servers.disabledfixture.env]",
  'TEST = "PRIVATE_FIXTURE_72DC"'
].join("\n")
fs.writeFileSync(path.join(home, "config.toml"), localConfig)
fs.writeFileSync(
  path.join(home, "models_cache.json"),
  JSON.stringify({
    models: [
      { visibility: "list", slug: "test-dialog", supported_reasoning_levels: ["low", "high"] },
      { visibility: "hide", slug: "test-hidden", supported_reasoning_levels: ["low"] }
    ]
  })
)
const db = new DatabaseSync(path.join(profile, "next.sqlite"))
db.exec("CREATE TABLE settings(k TEXT PRIMARY KEY, v TEXT NOT NULL)")
db.prepare("INSERT INTO settings VALUES(?,?)").run("tools", JSON.stringify({ codex: exe }))
db.close()

const results = []
const pass = (name) => {
  results.push(name)
  console.log("PASS", name)
}
function answer(n, value, options = {}) {
  writeFakeReply(exe, n, { action: "answer", answer: value, plan: "", tool: "" }, options)
}
async function until(label, read, accept, timeout = 12000) {
  const deadline = Date.now() + timeout
  do {
    const value = await read()
    if (accept(value)) return value
    await pause(65)
  } while (Date.now() < deadline)
  throw Error("等待超时 · " + label)
}
async function request(n, marker) {
  const record = await until("第 " + n + " 轮假 CLI", () => fakeRequest(exe, n), Boolean)
  assert.ok(record.input.includes(marker), "第 " + n + " 轮应包含 " + marker)
  assert.ok(record.args.includes("--ephemeral"))
  assert.equal(record.args[record.args.indexOf("--sandbox") + 1], "read-only")
  assert.equal(record.inheritedThread, false)
  return record.input
}
let desktop, page
const field = () => page.locator('.agent-workbench textarea[aria-label="输入任务"]')
const call = (operation, args = {}, token = "") =>
  page.evaluate(([op, value, t]) => window.ambai.call(op, value, t), [operation, args, token])
const index = () => call("agentIndex")
const task = (id) => call("agentTask", { id })
const status = (id, state) =>
  until(
    id + " " + state,
    () => task(id),
    (t) => t.status === state
  )
const stateInView = (state) => page.locator('.ac-result[data-status="' + state + '"]').waitFor()
async function openTask(id) {
  const selector = '[data-agent-task="' + id + '"]'
  await page.locator(selector).click()
  await page.locator(selector + '[aria-current="true"]').waitFor()
}
const stop = () => page.getByRole("button", { name: "停止当前任务", exact: true }).click()
async function option(name, text) {
  await page.locator(".ac-compose").getByRole("button", { name, exact: true }).click()
  const menu = page.getByRole("listbox", { name, exact: true })
  await menu.waitFor()
  if (name === "模型") assert.equal(await menu.getByText("test-hidden").count(), 0)
  await menu.getByRole("option").filter({ hasText: text }).click()
}
async function submit(message, key = "Enter") {
  await field().fill(message)
  await field().press(key)
  await until(
    "输入发送",
    () => field().inputValue(),
    (v) => !v
  )
}
async function createTask(message) {
  const previous = (await index()).tasks.map((t) => t.id)
  await page.locator('[data-agent-action="new"]').click()
  await page.locator(".ac-thread").waitFor({ state: "detached" })
  await submit(message)
  const fresh = await until(
    "新任务",
    async () => (await index()).tasks.find((t) => !previous.includes(t.id)),
    Boolean
  )
  return fresh.id
}
async function launch() {
  desktop = await startDesktop({ mode: "agent", language: "en", profile, report: dir })
  page = desktop.page
  await desktop.ready()
  await field().waitFor()
  const host = await call("host")
  assert.equal(path.resolve(host.data), profile)
  assert.equal(path.resolve(host.tools.codex), exe, "未正确隔离，禁止向真实模型发出测试请求")
  assert.equal((await call("surface")).role, "agent")
  assert.equal(await page.locator("html").getAttribute("lang"), "zh-CN")
  assert.equal(await field().inputValue(), "")
  assert.equal(await page.locator(".ac-thread").count(), 0)
  assert.deepEqual(desktop.errors, [])
}

try {
  await launch()
  assert.deepEqual((await index()).tasks, [])
  await desktop.screenshot("new-task")
  pass("默认中文 Agent 与 IDE 语言独立，测试仅使用本机替身")

  // 只模拟页面收到的系统事件，保持用户剪贴板和桌面文件不变。
  await field().evaluate(async (el) => {
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = 6
    const drawing = canvas.getContext("2d")
    drawing.fillStyle = "#46996b"
    drawing.fillRect(0, 0, 6, 6)
    const png = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"))
    const clipboardData = new DataTransfer()
    clipboardData.items.add(new File([png], "截图.png", { type: "image/png" }))
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }))
  })
  const chip = page.locator('.ac-chip[title="截图.png"] img')
  await chip.waitFor()
  await chip.click()
  await page.locator('.ac-preview img[src^="data:image/"]').waitFor()
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "移除 截图.png", exact: true }).click()
  await field().evaluate((el) => {
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(new File(["拖入内容 724e"], "拖入.csv", { type: "text/csv" }))
    el.dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }))
  })
  await page.getByRole("button", { name: "移除 拖入.csv", exact: true }).click()
  assert.equal(fakeRequest(exe, 1), undefined)
  pass("模拟粘贴截图、预览和拖入 CSV，移除前后均未自动发送")

  // 选入两份附件，删除一份，仅保留的资料可进入模型上下文。
  await page.locator('input[aria-label="选择附件"]').setInputFiles([
    { name: "示例.log", mimeType: "text/plain", buffer: Buffer.from("保留内容 19bb") },
    { name: "删除.txt", mimeType: "text/plain", buffer: Buffer.from("不应发送 22cc") }
  ])
  await page.getByRole("button", { name: "移除 删除.txt", exact: true }).click()
  await field().fill("普通对话甲 65ab")
  await field().evaluate((el) => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }))
  })
  assert.equal(await field().inputValue(), "普通对话甲 65ab")
  await field().press("End")
  await field().press("Shift+Enter")
  assert.equal(await field().inputValue(), "普通对话甲 65ab\n")
  assert.equal(fakeRequest(exe, 1), undefined)
  await field().pressSequentially("Q1")
  writeFakeReply(exe, 1, "已读日志 4df0")
  await field().press("Enter")
  const firstPrompt = await request(1, "普通对话甲 65ab")
  assert.ok(firstPrompt.includes("保留内容 19bb"))
  assert.ok(!firstPrompt.includes("技能正文 bf14") && !firstPrompt.includes("PRIVATE_FIXTURE_72DC"))
  assert.ok(!firstPrompt.includes("不应发送 22cc") && !firstPrompt.includes("拖入内容 724e"))
  assert.ok(!fakeRequest(exe, 1).args.includes("--image"))
  assert.ok(!fakeRequest(exe, 1).args.includes("--output-schema"))
  assert.doesNotMatch(firstPrompt, /按指定 JSON 结构回答/)
  await stateInView("done")
  const first = (await index()).tasks[0].id
  const original = await task(first)
  assert.equal(original.entry, "")
  assert.deepEqual(original.options, { isolated: false, review: false, model: "", effort: "" })
  const attached = original.messages.find((m) => m.role === "用户").attachments
  assert.deepEqual(
    attached.map((a) => a.name),
    ["示例.log"]
  )
  await page.locator(".ac-thread").getByText("已读日志 4df0", { exact: true }).waitFor()
  pass("Shift+Enter 换行，Enter 发送，选入后移除的附件没有发送")

  await option("模型", "test-dialog")
  await option("思考深度", "高")
  await option("执行方式", "先审方案")
  await option("工作位置", "隔离副本")
  answer(2, "仅此会话的回答")
  await submit("上一个问题的结论呢？")
  const history = await request(2, "上一个问题的结论")
  assert.ok(history.includes("普通对话甲 65ab") && history.includes("已读日志 4df0"))
  const args = fakeRequest(exe, 2).args
  assert.equal(args[args.indexOf("--model") + 1], "test-dialog")
  assert.ok(args.includes('model_reasoning_effort="high"'))
  await stateInView("done")
  const choices = { model: "test-dialog", effort: "high", review: true, isolated: true }
  assert.deepEqual((await task(first)).options, choices)
  await desktop.screenshot("conversation")
  pass("续聊仅带自身历史，按任务配置模型、思考深度、执行方式及工作位置")

  // 首轮故意不结束。普通发送不得插队，纠正则应先打断并优先交接。
  answer(3, "不得落入会话的旧回答", { delay: 24000 })
  answer(4, "已收到纠正", { delay: 500 })
  answer(5, "排队内容完成")
  const pending = await createTask("独立任务乙 808d")
  const separate = await request(3, "独立任务乙 808d")
  assert.deepEqual((await task(pending)).options, original.options)
  assert.ok(!fakeRequest(exe, 3).args.includes("test-dialog"))
  assert.ok(
    !separate.includes("普通对话甲 65ab") &&
      !separate.includes("保留内容 19bb") &&
      !separate.includes("已读日志 4df0")
  )
  await stateInView("running")
  await submit("排队问题 49dd")
  await page.locator(".ac-queue > summary").waitFor()
  assert.equal((await task(pending)).queue.length, 1)
  assert.equal(fakeRequest(exe, 4), undefined)
  await submit("纠正指示 81ff", "Control+Enter")
  const correction = await request(4, "纠正指示 81ff")
  assert.ok(!correction.includes("排队问题 49dd"))
  await request(5, "排队问题 49dd")
  const corrected = await status(pending, "done")
  assert.equal(corrected.queue.length, 0)
  assert.ok(corrected.messages.some((m) => m.text === "排队内容完成"))
  assert.ok(!corrected.messages.some((m) => m.text === "不得落入会话的旧回答"))
  await stateInView("done")
  pass("新任务无旧上下文，运行中普通发送排队，Ctrl+Enter 优先纠正后继续队列")

  await page.getByRole("button", { name: "引用上下文", exact: true }).click()
  await page.getByRole("option", { name: "引用其他任务" }).click()
  const reference = page.getByRole("dialog", { name: "引用其他任务" })
  await reference.getByRole("combobox").selectOption(first)
  const excerpt = reference.getByLabel("引用内容")
  await until(
    "引用内容",
    () => excerpt.inputValue(),
    (text) => text.includes("普通对话甲 65ab")
  )
  await excerpt.fill("仅引用这一句 1ebd")
  await reference.getByRole("button", { name: "添加到输入框" }).click()
  assert.equal(await field().inputValue(), "仅引用这一句 1ebd")
  assert.equal(fakeRequest(exe, 6), undefined)
  pass("手动引用其他任务时可编辑摘录，确认后仅填入草稿")

  answer(6, "第一条任务的延迟回答", { delay: 24000 })
  answer(7, "第二条任务的延迟回答", { delay: 24000 })
  const left = await createTask("并行任务甲 357d")
  assert.ok(!(await request(6, "并行任务甲 357d")).includes("仅引用这一句 1ebd"))
  const right = await createTask("并行任务乙 4bb3")
  await request(7, "并行任务乙 4bb3")
  await stop()
  await status(right, "stopped")
  assert.equal((await task(left)).status, "running")
  await openTask(left)
  await stateInView("running")
  await stop()
  await status(left, "stopped")
  pass("两个任务并行，停止只影响当前任务")

  answer(8, "", { error: "隔离测试模拟服务错误" })
  const failed = await createTask("故障场景 d3fe")
  await request(8, "故障场景 d3fe")
  const failure = await status(failed, "failed")
  await stateInView("failed")
  assert.ok(failure.messages.some((m) => m.role === "系统" && m.text.length > 0))
  assert.ok(!failure.messages.some((m) => m.role === "主助手" && !m.evidence))
  pass("命令失败明确可见，无伪造回答或自动重试")

  answer(9, "中断前未完成的回答", { delay: 9000 })
  const crashed = await createTask("重启后请等待继续 3aa5")
  await request(9, "重启后请等待继续 3aa5")
  await stateInView("running")
  assert.deepEqual(desktop.errors, [])
  // 仅退出本测试专属的 Electron 实例，不走普通确认关闭流程。
  const closed = desktop.app.waitForEvent("close")
  await desktop.app.evaluate(({ app }) => {
    setTimeout(() => app.exit(0), 20)
  })
  await closed
  desktop = undefined
  await launch()
  const recovered = await status(crashed, "interrupted")
  assert.ok(recovered.messages.some((m) => m.text.includes("3aa5")))
  await openTask(crashed)
  await stateInView("interrupted")
  assert.equal(fakeRequest(exe, 10), undefined)
  await desktop.screenshot("interrupted")
  answer(10, "已按要求继续")
  await page.locator(".ac-buttons").getByRole("button", { name: "继续", exact: true }).click()
  await request(10, "3aa5")
  const resumed = await status(crashed, "done")
  assert.ok(resumed.messages.some((m) => m.text === "已按要求继续"))
  assert.ok(!resumed.messages.some((m) => m.text === "中断前未完成的回答"))
  pass("异常退出保留历史，重启默认新任务，中断任务仅在点击继续后执行")

  const source = await task(first)
  assert.deepEqual(source.options, choices)
  await page.keyboard.press("Control+k")
  const search = page.getByLabel("搜索项目和历史任务")
  await search.fill("普通对话甲")
  assert.equal(await page.locator("[data-agent-task]").count(), 1)
  await openTask(first)
  await search.fill("")
  await search.press("Escape")
  await page.locator('[data-agent-action="transfer"]').click()
  const preview = page.getByRole("dialog", { name: "将对话转入项目" })
  const summary = preview.getByLabel("摘要（可留空）")
  assert.ok((await summary.inputValue()).includes("普通对话甲 65ab"))
  await summary.fill("只带这一段摘要 1afe")
  const file = preview.getByRole("checkbox", { name: /示例\.log/ })
  assert.ok(!(await file.isChecked()))
  await file.check()
  await desktop.screenshot("transfer")
  await preview.getByRole("button", { name: "选择项目并转入" }).click()
  await openTestFolder(desktop)
  await stateInView("idle")
  const demo = await call("open", { source: "restore" })
  assert.ok(demo.active && demo.root.startsWith(profile))
  const transfer = await task((await index()).tasks.find((t) => t.entry === demo.entry).id)
  assert.notEqual(transfer.id, first)
  assert.equal(transfer.parent, first)
  assert.equal(transfer.entry, demo.entry)
  assert.equal(transfer.target, demo.active)
  assert.ok(!transfer.title.includes("普通对话甲 65ab"))
  const linkedReference = await call("agentReference", { id: transfer.id }, demo.token)
  assert.ok(!linkedReference.includes("普通对话甲 65ab"))
  assert.ok(transfer.messages.some((m) => m.text.includes("只带这一段摘要 1afe")))
  assert.ok(!JSON.stringify(transfer.messages).includes("普通对话甲 65ab"))
  assert.deepEqual(
    transfer.messages.flatMap((m) => m.attachments || []).map((a) => a.id),
    [attached[0].id]
  )
  assert.deepEqual((await task(first)).messages, source.messages)
  assert.equal(fakeRequest(exe, 11), undefined)
  pass("普通对话关联到示例工程，仅复制选定摘要和附件，保留源会话且不自动发送")

  await assert.rejects(
    call(
      "agentTransfer",
      {
        id: pending,
        summary: "不得使用另一任务的附件",
        attachments: [attached[0].id]
      },
      demo.token
    ),
    /附件不属于原对话/
  )
  await assert.rejects(call("agentReference", { id: first }, demo.token), /当前项目/)
  const follow = {
    id: transfer.id,
    options: transfer.options,
    attachments: [],
    refs: [],
    selections: [],
    text: "依据转入资料回答 b32e",
    correct: false
  }
  await assert.rejects(call("agentSend", { ...follow, id: first }, demo.token), /另一个工程或目标/)
  await assert.rejects(
    call(
      "agentSend",
      {
        ...follow,
        selections: [
          { file: path.join(demo.root, "main.c"), text: "未授权草稿 9527", start: 1, end: 1, dirty: true }
        ]
      },
      demo.token
    ),
    /授权/
  )
  assert.equal(fakeRequest(exe, 11), undefined)
  answer(11, "已读取所选摘要与附件")
  await submit(follow.text)
  const entered = await request(11, "依据转入资料回答 b32e")
  assert.ok(entered.includes("只带这一段摘要 1afe") && entered.includes("保留内容 19bb"))
  for (const omitted of ["普通对话甲 65ab", "未授权草稿 9527", "已读日志 4df0", "#define PERIOD"])
    assert.ok(!entered.includes(omitted))
  await status(transfer.id, "done")
  pass("跨任务附件、跨工程续聊与未授权选区均被拦截，转入后仅发送用户选定材料")

  const catalog = await call("agentCatalog", {}, demo.token)
  assert.deepEqual(catalog.enabled, { skills: [], mcp: [] })
  assert.equal(catalog.skills.length, 1)
  assert.equal(catalog.skills[0].name, "dialog-check")
  assert.ok(!JSON.stringify(catalog).includes("PRIVATE_FIXTURE_72DC"))
  assert.ok(!JSON.stringify(catalog).includes("技能正文 bf14"))
  await assert.rejects(
    call(
      "agentExtensions",
      {
        skills: [],
        mcp: ["disabledfixture"]
      },
      demo.token
    ),
    /不可用|未核验|未授权|禁用/
  )
  await openAgentPage(page, "extensions")
  const services = page.getByRole("dialog", { name: "技能和 MCP" })
  await services.getByRole("button", { name: /^MCP/ }).click()
  assert.ok(await services.getByRole("checkbox", { name: /disabledfixture/ }).isDisabled())
  await services.getByRole("button", { name: /^技能/ }).click()
  await services.getByRole("checkbox", { name: /dialog-check/ }).check()
  await services.getByRole("button", { name: "保存项目设置" }).click()
  await services.waitFor({ state: "hidden" })
  await returnAgentChat(page)
  const enabled = (await call("agentCatalog", {}, demo.token)).enabled
  assert.deepEqual(enabled, { skills: [catalog.skills[0].id], mcp: [] })
  await field().pressSequentially("/dialog-check")
  await page
    .locator(".ac-menu")
    .getByRole("option", { name: /dialog-check/ })
    .click()
  await page.locator(".ac-chip").filter({ hasText: "dialog-check" }).waitFor()
  answer(12, "技能本轮有效")
  await submit("仅本轮启用技能检查 4079")
  const instructed = await request(12, "仅本轮启用技能检查 4079")
  assert.ok(instructed.includes("技能正文 bf14") && !instructed.includes("PRIVATE_FIXTURE_72DC"))
  assert.equal(fs.readFileSync(path.join(home, "config.toml"), "utf8"), localConfig)
  await status(transfer.id, "done")
  await stateInView("done")
  pass("本机技能需按项目启用和逐次选用，禁用的 MCP 不可调用，配置与私有字段未外泄")

  const before = fs.readFileSync(path.join(demo.root, "main.c"))
  await openAgentPage(page, "permissions")
  const permission = page.locator('.kn-panel[data-view="permissions"]')
  await permission.getByRole("checkbox", { name: /源码和头文件/ }).check()
  assert.ok(!(await permission.getByRole("checkbox", { name: /允许任务修改/ }).isChecked()))
  await permission.getByRole("button", { name: "确认授权" }).click()
  const revoke = permission.getByRole("button", { name: "撤销", exact: true })
  await revoke.waitFor()
  await returnAgentChat(page)
  await field().pressSequentially("@main.c")
  await page
    .locator(".ac-menu")
    .getByRole("option", { name: /main\.c/ })
    .click()
  await page.locator(".ac-chip").filter({ hasText: "main.c" }).waitFor()
  answer(13, "撤销后不能落入会话的旧结果", { delay: 24000 })
  await submit("只读解释 main.c 63b5")
  const authorized = await request(13, "只读解释 main.c 63b5")
  assert.ok(authorized.includes("#define PERIOD 1000U"))
  assert.ok(!authorized.includes("技能正文 bf14"))
  await stateInView("running")
  await submit("撤销授权时取消这条排队内容 66c9")
  await page.locator(".ac-queue > summary").waitFor()
  await openAgentPage(page, "permissions")
  await revoke.waitFor()
  await desktop.screenshot("authorization")
  await revoke.click()
  await revoke.waitFor({ state: "hidden" })
  const revoked = await status(transfer.id, "stopped")
  assert.equal(revoked.queue.length, 0)
  assert.ok(!revoked.messages.some((m) => m.text === "撤销后不能落入会话的旧结果"))
  assert.equal(fakeRequest(exe, 14), undefined)
  await returnAgentChat(page)
  await stateInView("stopped")
  answer(14, "未再获得原先的源码")
  await submit("撤销后重新询问 87b8")
  const later = await request(14, "撤销后重新询问 87b8")
  for (const omitted of [
    "#define PERIOD",
    "只读解释 main.c 63b5",
    "撤销授权时取消这条排队内容 66c9",
    "技能正文 bf14"
  ])
    assert.ok(!later.includes(omitted))
  await status(transfer.id, "done")
  assert.deepEqual(fs.readFileSync(path.join(demo.root, "main.c")), before)
  pass("源码只读授权后按 @ 引用，撤销时中断当前轮并清空队列，后续请求未携带旧资料")

  assert.deepEqual(desktop.errors, [])
  fs.writeFileSync(
    path.join(dir, "agent-ui-report.json"),
    JSON.stringify(
      {
        time: new Date().toISOString(),
        results,
        pass: true,
        externalModel: false,
        hardware: false
      },
      null,
      2
    )
  )
} catch (error) {
  if (desktop) {
    await desktop.describe().catch(() => {})
    await desktop.screenshot("agent-error").catch(() => {})
    console.error((await index().catch(() => ({ tasks: [] }))).tasks.map((t) => [t.title, t.status]))
  }
  throw error
} finally {
  await desktop?.done()
}
