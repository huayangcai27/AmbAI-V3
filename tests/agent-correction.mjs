// 模拟 Ctrl+Enter 已入库、原步骤还没退出的宕机窗口，仅使用独立数据库和本机假 CLI。
import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as pause } from "node:timers/promises"
import { desktopSize, startDesktop } from "./desktop.mjs"
import { buildFakeCli, fakeRequest, writeFakeReply } from "./agentCli-fixture.mjs"

const dir = path.resolve(process.argv[2] || "out/test/agent-correction")
fs.mkdirSync(dir, { recursive: true })
const copyCode = process.argv[3]
if (copyCode) {
  assert.ok(["4545", "4660"].includes(copyCode))
  assert.ok(fs.existsSync(path.join(dir, copyCode + ".json")))
}
const profile = fs.mkdtempSync(path.join(dir, "profile-"))
const copyRoot = copyCode && path.join(profile, copyCode)
if (copyRoot) {
  const source = path.join(dir, copyCode)
  assert.equal(fs.realpathSync(source), source)
  fs.cpSync(source, copyRoot, {recursive: true, filter: file => !path.relative(source, file).split(path.sep).includes("build")})
}
const exe = buildFakeCli(profile)
const database = path.join(profile, "next.sqlite")
process.env.CODEX_HOME = path.join(profile, "codex-home")
fs.mkdirSync(process.env.CODEX_HOME)
const settings = new DatabaseSync(database)
settings.exec("CREATE TABLE settings(k TEXT PRIMARY KEY, v TEXT NOT NULL)")
settings.prepare("INSERT INTO settings VALUES(?,?)").run("tools", JSON.stringify({ codex: exe }))
settings.close()

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex")
const options = { isolated: false, review: false, model: "", effort: "" }
const draft = (text, correct = false) => ({
  text,
  correct,
  options,
  selections: [],
  attachments: [],
  refs: []
})
let app
const call = (op, args = {}, token = "") =>
  app.page.evaluate(([k, v, t]) => window.ambai.call(k, v, t), [op, args, token])
async function launch() {
  app = await startDesktop({ mode: "agent", language: "en", profile, report: copyRoot ? profile : dir, fixture: !copyRoot })
  await app.ready()
  const host = await call("host")
  assert.equal(path.resolve(host.data), profile)
  assert.equal(path.resolve(host.tools.codex), exe, "测试必须使用专用的假 CLI")
  assert.equal((await call("surface")).role, "agent")
  assert.equal(await app.page.locator(".ac-thread").count(), 0)
  assert.deepEqual(await app.page.evaluate(() => [innerWidth, innerHeight]), desktopSize)
}
async function close() {
  const closing = app
  app = undefined
  await closing.done()
  assert.deepEqual(closing.errors, [])
}

// 直接构造持久层交接瞬间的状态，避免依赖 CLI 收到中止信号后的进程退出速度。
function makeCase(p, name, change) {
  const current = draft(name + " · 原请求，修改 main.c，移除开头的临时注释")
  const pending = [
    draft(name + " · 立即纠正，先停手，只读核对现状", true),
    draft(name + " · 普通排队问题一"),
    draft(name + " · 普通排队问题二")
  ]
  const time = new Date().toISOString()
  const summary = {
    id: randomUUID(),
    title: name,
    entry: p.entry,
    target: p.active,
    updated: time,
    status: "running",
    queued: pending.length
  }
  const record = {
    ...summary,
    current,
    pending,
    options,
    change,
    permissionVersion: 0,
    project: { uid: p.uid, root: p.root, entry: p.entry, active: p.active },
    messages: [
      { role: "用户", time, text: current.text },
      { role: "系统", time, text: "收到立即纠正。当前步骤退出后优先处理，原队列随后继续。" }
    ]
  }
  return { summary, record }
}

function seed(p, bytes) {
  const file = "main.c"
  const after = bytes.toString("utf8")
  // 示例原件始终不动。只在内存里还原测试设定的改动前文本。
  const before = "/* 模拟上一步移除的注释 */\n" + after
  const digest = sha(before),
    expected = sha(bytes)
  const change = {
    id: randomUUID(),
    project: sha(p.uid + "\0" + p.root.toLowerCase()),
    target: p.active,
    phase: "applied",
    source: sha(JSON.stringify([[file, digest]])),
    candidate: sha(JSON.stringify([[file, expected]])),
    changes: [{ file, before, after, digest, expected, result: expected }]
  }
  const cases = [makeCase(p, "尚未写入"), makeCase(p, "已写入一份源码", change)]
  const db = new DatabaseSync(database)
  try {
    const read = db.prepare("SELECT v FROM settings WHERE k = ?")
    assert.equal(JSON.parse(read.get("tools").v).codex, exe)
    const index = JSON.parse(read.get("agent/index").v)
    assert.ok(index.projects.some((item) => item.entry === p.entry))
    assert.deepEqual(index.tasks, [])
    db.exec("BEGIN IMMEDIATE")
    const put = db.prepare("INSERT OR REPLACE INTO settings VALUES(?,?)")
    for (const { summary, record } of cases) {
      index.tasks.push(summary)
      put.run("agent/task/" + record.id, JSON.stringify(record))
    }
    put.run("agent/index", JSON.stringify(index))
    db.exec("COMMIT")
  } finally {
    db.close()
  }
  return cases
}

function assertIdle(n) {
  assert.equal(fakeRequest(exe, n), undefined, "不应提前发起第 " + n + " 次请求")
  assert.ok(!fs.existsSync(path.join(path.dirname(exe), n + ".claim")), "检测到提前启动的假 CLI")
}
async function checkRequest(n, expected, writable = false) {
  const deadline = Date.now() + 15000
  while (!fakeRequest(exe, n) && Date.now() < deadline) await pause(60)
  const sent = fakeRequest(exe, n)
  assert.ok(sent, "未收到第 " + n + " 次请求")
  assert.ok(sent.args.includes("--ephemeral"))
  assert.equal(sent.args[sent.args.indexOf("--sandbox") + 1], "read-only")
  // 此前的指令可保留在 history 里，但不得作为 request 再次执行。
  const last = JSON.parse(sent.input.trim().split("\n").at(-1))
  const data = last.prompt ? JSON.parse(last.prompt.trim().split("\n").at(-1)) : last
  assert.equal(data.request, expected, "应先执行纠正，再按原顺序处理队列")
  if (writable) assert.ok(data.files.some(file => /(^|[\\/])main\.c$/i.test(file)))
  else assert.deepEqual(data.files, [])
  return data
}

async function open(id, status) {
  const selector = '[data-agent-task="' + id + '"]'
  await app.page.locator(selector).click()
  await app.page.locator(selector + '[aria-current="true"]').waitFor()
  await app.page.locator('.ac-result[data-status="' + status + '"]').waitFor()
}
async function previous() {
  const item = app.page.locator(".ac-previous-changes").filter({ hasText: "main.c" }).first()
  await item.waitFor({ state: "visible" })
}

async function resume(record, n) {
  await open(record.id, "interrupted")
  const restored = await call("agentTask", { id: record.id })
  assert.equal(restored.status, "interrupted")
  if (record.change) {
    assert.ok(restored.messages.some((m) => m.text.includes("main.c") && m.text.includes("与候选一致")))
    await app.screenshot("before-continue")
  }
  assertIdle(n)
  await app.page.locator(".ac-buttons").getByRole("button", { name: "继续", exact: true }).click()
  for (const item of record.pending) await checkRequest(n++, item.text)
  await app.page.locator('.ac-result[data-status="done"]').waitFor()
  const done = await call("agentTask", { id: record.id })
  assert.equal(done.status, "done")
  assert.deepEqual(done.queue, [])
  assert.deepEqual(
    done.messages.filter((m) => m.role === "用户").map((m) => m.text),
    [record.current.text, ...record.pending.map((d) => d.text)]
  )
  if (record.change) {
    await previous()
    await app.screenshot("preserved-changes")
  }
  assertIdle(n)
  console.log("PASS", record.title, "· 纠正优先，未重放原请求，普通队列按顺序完成")
  return n
}

// 服务正在执行、普通队列已满。带附件的纠正仍要中断原请求，失败后不得放行旧写入。
async function liveQueue(n) {
  if (copyRoot) await app.app.evaluate(({dialog}, folder) => {
    const restore = dialog.showOpenDialog
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = restore
      return {canceled: false, filePaths: [folder]}
    }
  }, copyRoot)
  const p = await call("open", { source: copyRoot ? "folder" : "restore" })
  assert.equal(path.resolve(p.root), copyRoot || path.join(profile, "examples", "DualTarget"))
  const local = (op, args) => call(op, args, p.token)
  await local("knowledge", {
    action: "grant",
    directory: copyRoot ? "App/user" : ".",
    directories: [copyRoot ? "App/user" : "."],
    kinds: ["code"],
    writes: true
  })
  const attachments = await local("agentAttachments", {
    files: [{ name: "纠正.txt", data: new Uint8Array(Buffer.from("保留现状 4f9a")) }]
  })
  const first = draft("分析当前工程，先讨论")
  const old = draft("请修改 main.c 中的周期为 300U")
  const fix = { ...draft("先别动 IAP，只读核对附件", true), attachments }
  const ok = { action: "answer", answer: "已收到", plan: "", tool: "" }
  writeFakeReply(exe, n, ok, { delay: 24000 })
  writeFakeReply(exe, n + 1, ok, { error: "本机模拟纠正请求失败" })
  writeFakeReply(exe, n + 2, ok)
  writeFakeReply(exe, n + 3, { action: "change", answer: "准备修改", plan: "待重新审阅的周期调整", tool: "" })
  const { id } = await local("agentSend", first)
  await checkRequest(n++, first.text)
  const status = async (expected) => {
    const end = Date.now() + 15000
    let t
    while (Date.now() < end) {
      t = await call("agentTask", { id })
      if (t.status === expected) return t
      await pause(65)
    }
    throw Error("等待队列状态 " + expected + " 超时，最后状态 " + t.status)
  }
  await local("agentSend", { ...old, id })
  for (let i = 1; i < 40; i++) await local("agentSend", { ...draft("普通消息 " + i), id })
  await assert.rejects(local("agentSend", { ...draft("第 41 条普通消息"), id }), /排队消息过多/)
  await local("agentSend", { ...fix, id })
  const request = await checkRequest(n++, fix.text)
  assert.ok(request.material.includes("保留现状 4f9a"))
  const stopped = await status("interrupted")
  assert.equal(stopped.queue.length, 40)
  assertIdle(n)
  await local("agentAction", { id, action: "continue" })
  await checkRequest(n++, fix.text)
  await checkRequest(n++, old.text, true)
  const waiting = await status("waiting")
  assert.equal(waiting.currentOptions.review, true)
  assert.equal(waiting.options.review, false)
  assert.equal(waiting.queue.length, 39)
  assertIdle(n)
  await local("agentAction", { id, action: "stop" })
  assert.equal((await status("stopped")).queue.length, 0)
  console.log("PASS 满队列仍能带附件纠正，失败暂停，继续后旧写入先审方案，停止清空队列")
  return n
}
try {
  await launch()
  if (copyRoot) {
    assertIdle(await liveQueue(1))
    assert.deepEqual(app.errors, [])
    console.log("PASS isolated queue", copyCode)
    await close()
  } else await sampleRecovery()
} catch (e) {
  if (app) {
    await app.describe().catch(() => {})
    await app.screenshot("agent-correction-error").catch(() => {})
  }
  throw e
} finally {
  await app?.done()
}

async function sampleRecovery() {
  const p = await call("open", { source: "sample" })
  assert.ok(p.active)
  assert.equal(path.resolve(p.root), path.join(profile, "examples", "DualTarget"))
  const source = path.join(p.root, "main.c")
  const bytes = fs.readFileSync(source)
  await close()
  const cases = seed(p, bytes)
  const total = cases.reduce((n, item) => n + item.record.pending.length, 0)
  for (let n = 1; n <= total; n++)
    writeFakeReply(exe, n, { action: "answer", answer: "本地模拟回答 " + n, plan: "", tool: "" })

  await launch()
  assert.deepEqual(
    (await call("agentIndex")).tasks.map((t) => t.status),
    ["interrupted", "interrupted"]
  )
  let next = 1
  for (const { record } of cases) next = await resume(record, next)
  assert.equal(next, total + 1)
  await close()

  // 再启动一次，检查完成后的历史改动也已持久化。
  await launch()
  await open(cases[1].record.id, "done")
  await previous()
  assertIdle(next)
  next = await liveQueue(next)
  assertIdle(next)
  assert.deepEqual(fs.readFileSync(source), bytes)
  assert.deepEqual(app.errors, [])
  console.log("PASS 历史改动在后续队列和再次重启后仍可见，示例文件逐字节未变")
  fs.writeFileSync(
    path.join(dir, "agent-correction-report.json"),
    JSON.stringify(
      {
        time: new Date().toISOString(),
        cases: cases.map((item) => item.summary.title),
        requests: next - 1,
        externalModel: false,
        hardware: false,
        pass: true
      },
      null,
      2
    )
  )
}
