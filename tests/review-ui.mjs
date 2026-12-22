// 双模式端到端测试。模型由隔离目录内的假 CLI 代替，SVN、构建、回归和虚拟调试走生产入口。
import fs from "node:fs"
import path from "node:path"
import { createHash } from "node:crypto"
import { DatabaseSync } from "node:sqlite"
import assert from "node:assert/strict"
import { setTimeout as pause } from "node:timers/promises"
import { startDesktop, openTestFolder } from "./desktop.mjs"
import { buildFakeCli, fakeRequest, writeFakeReply } from "./agentCli-fixture.mjs"

const dir = path.resolve(process.argv[2] || "out/test/review")
fs.mkdirSync(dir, { recursive: true })
const profile = fs.mkdtempSync(path.join(dir, "profile-"))
const exe = buildFakeCli(profile)
process.env.CODEX_HOME = path.join(profile, "codex-home")
fs.mkdirSync(process.env.CODEX_HOME)
const db = new DatabaseSync(path.join(profile, "next.sqlite"))
db.exec("CREATE TABLE settings(k TEXT PRIMARY KEY,v TEXT NOT NULL)")
db.prepare("INSERT INTO settings VALUES(?,?)").run("tools", JSON.stringify({ codex: exe, jlink: "" }))
db.close()

const root = path.join(profile, "examples", "DualTarget")
const source = path.join(root, "main.c")
const original = fs.readFileSync("samples/DualTarget/main.c", "utf8")
const before = "#define PERIOD 1000U",
  after = "#define PERIOD 300U"
const modified = original.replace(before, after)
assert.notEqual(original, modified)
const hash = (content) => createHash("sha256").update(content).digest("hex")
function unchanged() {
  assert.equal(hash(fs.readFileSync(source)), hash(original), "尚未允许写入原件")
}
const plan = {
  action: "change",
  tool: "",
  answer: "修改计数周期。",
  plan: "将 main.c 中 PERIOD 从 1000U 改为 300U，保留初始值。检查构建、软件回归和启动。"
}
const patch = {
  summary: "实施角色独有标记 41f7",
  patches: [{ file: "main.c", old: before, replacement: after }]
}
const review = { approved: true, summary: "仅更新 PERIOD，初始化未变。" }
const results = []
const pass = (name) => {
  console.log("PASS", name)
  results.push(name)
}
let sequence = 0
function response(answer) {
  writeFakeReply(exe, ++sequence, answer)
  return sequence
}
function request(n, role) {
  const req = fakeRequest(exe, n)
  assert.ok(req?.input.includes("AmbAI · " + role), "缺少本地角色请求 " + n + " · " + role)
  assert.ok(req.args.includes("--ephemeral"))
  assert.equal(req.args[req.args.indexOf("--sandbox") + 1], "read-only")
  assert.equal(req.inheritedThread, false)
  return req.input
}
function noFurtherRequest() {
  assert.equal(fakeRequest(exe, sequence + 1), undefined)
}
const a = await startDesktop({ mode: "agent", report: dir, profile })
const page = a.page
const call = (op, value = {}, token = "") =>
  page.evaluate(([op, value, token]) => window.ambai.call(op, value, token), [op, value, token])
const field = page.getByRole("textbox", { name: "输入任务" })
const choose = async (name, value) => {
  await page.locator(".ac-compose").getByRole("button", { name, exact: true }).click()
  await page
    .getByRole("listbox", { name, exact: true })
    .getByRole("option")
    .filter({ hasText: value })
    .click()
}
const decision = (name) => page.locator(name==="按计划实施"?".pl-editor":".ac-buttons").getByRole("button", { name, exact: true }).click()
const task = (id) => call("agentTask", { id })
let project
const local = (op, args) => call(op, args, project.token)
const grant = async () => {
  const view = await local("knowledge", {
    action: "grant",
    directory: ".",
    directories: ["."],
    kinds: ["code"],
    writes: true
  })
  const permission = view.grants.find((g) => g.writes && g.directory === ".")
  assert.ok(permission)
  return permission.id
}
async function status(id, expected, timeout = 25000) {
  const end = Date.now() + timeout
  do {
    const t = await task(id)
    if (t.status === expected) {
      await page.locator('.ac-result[data-status="' + expected + '"]').waitFor()
      return t
    }
    if (t.status === "failed") throw Error(t.messages.at(-1)?.text)
    await pause(90)
  } while (Date.now() < end)
  throw Error("等待 " + expected + " 超时，任务状态 " + (await task(id)).status)
}
async function toPlan(label) {
  unchanged()
  await page.locator('[data-agent-action="new"]').click()
  await page.locator(".ac-thread").waitFor({ state: "detached" })
  await choose("执行方式", "先审方案")
  await choose("工作位置", "隔离副本")
  const text = "修改 main.c 中的计数周期为 300U，保留初始值。" + label
  const n = response(plan)
  await field.fill(text)
  await field.press("Enter")
  await page
    .locator('.ac-result:is([data-status="waiting"],[data-status="failed"],[data-status="done"])')
    .waitFor({ timeout: 18000 })
  const item = (await call("agentIndex")).tasks.find((t) => t.title === text)
  assert.ok(item)
  const t = await task(item.id)
  assert.equal(t.status, "waiting", t.messages.at(-1)?.text)
  assert.equal(t.target, project.active)
  assert.ok(t.options.review && t.options.isolated)
  assert.ok(t.messages.some((m) => m.role === "规划" && m.text.includes(plan.plan)))
  assert.deepEqual(t.changes, [])
  assert.equal(t.copy, undefined)
  assert.ok(request(n, "主助手").includes(before))
  noFurtherRequest()
  unchanged()
  return t.id
}
async function toCopy(label) {
  const id = await toPlan(label)
  const implementing = response(patch)
  const checking = response(review)
  await decision("按计划实施")
  const t = await status(id, "copy",160000)
  assert.ok(t.trial?.ticket,t.trial?.summary)
  assert.ok(request(implementing, "实施").includes(plan.plan))
  const independent = request(checking, "复核")
  assert.ok(
    independent.includes(before) && independent.includes(after) && !independent.includes(patch.summary)
  )
  assert.equal(path.dirname(fs.realpathSync.native(t.copy)), path.join(profile, "agent-copies"))
  assert.equal(fs.readFileSync(path.join(t.copy, "main.c"), "utf8"), modified)
  assert.deepEqual(t.changes, [{ file: "main.c", before: original, after: modified, written: false }])
  const diff = page.locator(".ac-diff")
  assert.ok((await diff.locator('[data-mark="-"]').innerText()).includes(before))
  assert.ok((await diff.locator('[data-mark="+"]').innerText()).includes(after))
  noFurtherRequest()
  unchanged()
  return t
}
async function blocked(id, button, reason) {
  await decision(button)
  const t = await status(id, "failed")
  assert.match(t.messages.at(-1).text, reason)
  assert.ok(t.changes.every((c) => !c.written))
  noFurtherRequest()
  unchanged()
}

try {
  await a.ready()
  const host = await call("host")
  assert.equal(path.resolve(host.data), profile)
  assert.equal(path.resolve(host.tools.codex), exe, "必须使用本轮临时假 CLI")
  assert.equal(host.tools.jlink, "")
  assert.equal(path.resolve(host.sample), root)
  assert.equal((await call("surface")).role, "agent")
  await page.locator('[data-agent-action="projects"]').click()
  await openTestFolder(a)
  project = await call("open", { source: "restore" })
  assert.equal(fs.realpathSync.native(project.root), root)
  assert.match(project.active, /^GCC\|/)
  const selected = project.targets.find((t) => t.id === project.active)
  assert.equal(selected.project, "CMakePresets.json")
  assert.deepEqual(selected.hooks, ["CMakeLists.txt / demo · CMake 配置与构建命令"])
  for (const file of project.files) {
    const from = path.resolve("samples/DualTarget", file)
    assert.equal(hash(fs.readFileSync(path.join(root, file))), hash(fs.readFileSync(from)))
  }
  let access = await grant()
  assert.equal((await local("svnStatus")).head, 0)
  pass("独立测试配置、假 CLI、示例原件逐个校验，初始无版本")

  const refused = await toPlan("验证拒绝方案")
  await a.screenshot("review-plan")
  await decision("拒绝方案")
  await status(refused, "stopped")
  noFurtherRequest()
  unchanged()
  pass("拒绝方案后不启动实施或复核，不改原件")

  const changed = await toPlan("验证方案过期")
  const note = path.join(root, "added.h")
  fs.writeFileSync(note, "/* added to disposable fixture after review */\n", { flag: "wx" })
  await blocked(changed, "按计划实施", /引用的资料已变化/)
  pass("待审期间授权材料变化，旧方案失效")

  // 测试只放行临时示例 GCC 的四次副本验证，以及两次会被清单拦截的应用。
  const checks=await a.app.evaluateHandle(({dialog},{root,base,summary})=>{
    const seen=[]
    dialog.showMessageBox=async (_win,o)=>{
      const [folder,detail,notice]=o.detail.split("\n\n")
      const copy=folder.startsWith(base) && /^[a-f0-9]{12}$/.test(folder.slice(base.length))
      if(o.title!=="验证工程" || o.type!=="question" || o.message!=="信任此目标的构建命令并运行软件验证？" ||
        o.defaultId!==0 || o.cancelId!==0 || o.buttons?.join("/")!=="暂不运行/信任此配置并验证" ||
        (!copy && folder!==root) || (copy?"副":"原")!=="副副原副原副"[seen.length] ||
        detail!==(copy?"仅验证隔离副本，不写回工程。\n":"确认后将写入工程并复验。\n")+summary ||
        notice!=="构建可能执行项目中的脚本。这次授权仅绑定已列出的目标和当前配置，不含连接实物。")
        throw Error("非预期验证请求，测试拒绝授权")
      seen.push(folder)
      return {response:1,checkboxChecked:false}
    }
    return seen
  },{root,base:path.join(profile,"agent-copies")+path.sep,summary:selected.label+" · GCC · "+selected.device+"\n自定义命令 "+selected.hooks[0]})
  const revoked = await toCopy("验证撤销授权")
  await local("knowledge", { action: "revoke", id: access })
  await blocked(revoked.id, "应用到原工程", /授权已变更|授权已变化/)
  access = await grant()
  assert.ok(access)
  pass("副本完成后撤销资料授权，禁止应用")

  const stale = await toCopy("验证副本摘要")
  fs.writeFileSync(path.join(stale.copy, "out-of-band.h"), "/* foreign edit */\n", { flag: "wx" })
  await blocked(stale.id, "应用到原工程", /副本已发生变化/)
  const staleOriginal = await toCopy("验证原件摘要")
  fs.appendFileSync(note, "/* another edit */\n")
  await blocked(staleOriginal.id, "应用到原工程", /工程或本地 SVN 恢复点已变化/)
  assert.ok(fs.readFileSync(note, "utf8").includes("another edit"))
  assert.equal((await local("svnStatus")).head, 1)
  assert.equal((await local("records")).builds.length, 0)
  pass("副本或原工程清单发生变化时仅保留恢复点，不写原件、不在原件构建")

  const accepted = await toCopy("验证隔离副本与版本保护")
  assert.equal((await checks.jsonValue()).length,6)
  await checks.dispose()
  await a.screenshot("review")
  const changesPanel = page.locator("[data-tool-panel=changes]")
  const checksPanel = page.locator("[data-tool-panel=verification]")
  await page.locator("[data-rail=changes]").click()
  await changesPanel.getByText("本轮候选 · 1", { exact: true }).waitFor()
  assert.match(await changesPanel.locator(".ac-diff").innerText(), /PERIOD 300U/)
  const filter = changesPanel.getByRole("searchbox")
  await filter.fill("abc-not-present")
  await changesPanel.getByText("没有匹配的变更文件。").waitFor()
  await filter.fill("main.c")
  await changesPanel.locator(".ac-diff").waitFor()
  await page.mouse.move(1, 1)
  await a.screenshot("candidate-panel")
  await page.locator("[data-rail=verification]").click()
  await checksPanel.getByText(/隔离副本 · /).first().waitFor()
  await page.locator("[data-rail=verification]").click()
  unchanged()
  await page.locator('[data-agent-action="projects"]').click()
  await page.locator('[data-agent-target="AC6"]').click()
  await page.locator(".aw-projects").waitFor({ state: "hidden" })
  const other = await call("open", { source: "restore" })
  assert.match(other.active, /^AC6\|/)
  assert.equal(await page.locator(".ac-thread").count(), 0)
  await assert.rejects(
    call("agentAction", { id: accepted.id, action: "apply" }, other.token),
    /另一个工程或目标/
  )
  assert.equal((await task(accepted.id)).status, "copy")
  await page.locator('[data-agent-task="' + accepted.id + '"]').click()
  await page.locator('.ac-result[data-status="copy"]').waitFor()
  project = await call("open", { source: "restore" })
  assert.equal(project.active, accepted.target)
  unchanged()
  pass("切换 AC6 后拒绝代替 GCC 批准，重开原任务仍可审核差异")

  // 仅在此测试实例批准一次、且限定当前隔离示例及 GCC 的验证。其它原生对话均拒绝。
  const detail = [
    root,
    "确认后将写入工程并复验。\n"+selected.label + " · GCC · " + selected.device + "\n自定义命令 " + selected.hooks[0],
    "构建可能执行项目中的脚本。这次授权仅绑定已列出的目标和当前配置，不含连接实物。"
  ].join("\n\n")
  const prompts = await a.app.evaluateHandle(({ dialog }, expected) => {
    const seen = []
    dialog.showMessageBox = async (_win, o) => {
      seen.push([o.title, o.detail])
      if (
        seen.length !== 1 ||
        o.type !== "question" ||
        o.title !== "验证工程" ||
        o.message !== "信任此目标的构建命令并运行软件验证？" ||
        o.detail !== expected ||
        o.buttons?.join("/") !== "暂不运行/信任此配置并验证" ||
        o.defaultId !== 0 ||
        o.cancelId !== 0
      )
        throw Error("未知或重复授权请求，已拒绝")
      return { response: 1, checkboxChecked: false }
    }
    return seen
  }, detail)
  await decision("应用到原工程")
  const done = await status(accepted.id, "done", 160000)
  assert.deepEqual(await prompts.jsonValue(), [["验证工程", detail]])
  await prompts.dispose()
  assert.ok(done.changes[0].written)
  assert.equal(fs.readFileSync(source, "utf8"), modified)
  assert.ok(done.messages.some((m) => m.role === "主助手" && m.text.includes("本地版本 r3")))
  assert.ok(
    done.messages.some((m) => m.role === "验证" && !m.evidence && m.text.includes("通用模型回放（未验证产品固件） 8 项通过"))
  )
  const { builds, reports } = await local("records")
  assert.equal(builds.length, 1)
  assert.ok(builds[0].passed)
  assert.equal(builds[0].target, project.active)
  assert.equal(reports.length, 1)
  assert.equal(reports[0].type, "replay")
  assert.equal(reports[0].buildId, builds[0].id)
  assert.equal(reports[0].firmwareHash, builds[0].outputs[0].hash)
  assert.equal(reports[0].source, builds[0].source)
  assert.ok(reports[0].passed && reports[0].cases.length === 8 && reports[0].cases.every((row) => row.ok))
  if (host.tools.renode && host.tools.gdb) {
    const [session] = await local("debugHistory")
    assert.equal(session?.mode, "renode")
    assert.equal(session.result, "exit")
    assert.equal(session.buildId, builds[0].id)
    assert.equal(session.replayId, reports[0].id)
  }
  pass("批准后写入并核对一次构建授权，GCC 构建和回归证据绑定同一固件")

  const latest = await local("svnStatus")
  assert.equal(latest.head, 3)
  assert.deepEqual(latest.changes, [])
  assert.ok(latest.repo.startsWith(profile + path.sep))
  assert.match(latest.snapshot.message, /^Agent 验证通过 /)
  assert.equal(latest.snapshot.files.find((f) => f.path === "main.c").hash, hash(modified))
  const baseline = await local("svnStatus", { rev: 2 })
  assert.match(baseline.snapshot.message, /^Agent 任务前现场 /)
  assert.equal(baseline.snapshot.message.split(" ").at(-1), latest.snapshot.message.split(" ").at(-1))
  assert.equal(baseline.snapshot.files.find((f) => f.path === "main.c").hash, hash(original))
  assert.deepEqual(
    baseline.changes.map((f) => f.path),
    ["main.c"]
  )
  const difference = await local("svnDiff", { rev: 2, file: "main.c", digest: baseline.digest })
  assert.equal(difference.original, original)
  assert.equal(difference.candidate, modified)
  const backups = fs
    .readdirSync(path.join(profile, "projects"), { recursive: true })
    .filter((f) => /[\\/]backups[\\/].+[\\/]main\.c$/.test(f))
  assert.equal(backups.length, 1)
  assert.equal(hash(fs.readFileSync(path.join(profile, "projects", backups[0]))), hash(original))
  pass("本地 SVN 初始版 r1、现场 r2、已验证完成版 r3、逐字差异与原件备份均可核查")
  await a.screenshot("verified")
  noFurtherRequest()
  await page.locator("[data-rail=changes]").click()
  await changesPanel.getByText("本轮已写入 · 1", { exact: true }).waitFor()
  assert.match(await changesPanel.locator(".ac-diff").innerText(), /PERIOD 300U/)
  await page.mouse.move(1, 1)
  await a.screenshot("changes-panel")
  await page.locator("[data-rail=verification]").click()
  await checksPanel.locator(".atp-result").filter({ hasText: "通用模型回放（未验证产品固件） 8 项通过" }).nth(1).waitFor()
  assert.equal(await checksPanel.locator(".atp-result").filter({ hasText: "通用模型回放（未验证产品固件） 8 项通过" }).count(),2)
  await page.mouse.move(1, 1)
  await a.screenshot("verification-panel")
  const follow = response({ action: "answer", answer: "已保留初始值。", plan: "", tool: "" })
  await field.fill("请说明本次核对的结论。")
  await field.press("Enter")
  await page.getByText("已保留初始值。", { exact: true }).first().waitFor()
  await status(accepted.id, "done")
  request(follow, "主助手")
  await checksPanel.getByText("本轮暂无验证结论。").waitFor()
  await checksPanel.locator("summary").filter({ hasText: "第 1 轮" }).click()
  await checksPanel.locator(".atp-result").filter({ hasText: "通用模型回放（未验证产品固件） 8 项通过" }).nth(1).waitFor()
  assert.equal(await checksPanel.locator(".atp-result").filter({ hasText: "通用模型回放（未验证产品固件） 8 项通过" }).count(),2)
  await page.locator("[data-rail=changes]").click()
  await changesPanel.getByText("本轮暂无文件变更。").waitFor()
  await changesPanel.locator("summary").filter({ hasText: "第 1 轮" }).click()
  assert.match(await changesPanel.locator(".ac-diff").innerText(), /PERIOD 300U/)
  assert.equal(fs.readFileSync(source, "utf8"), modified)
  assert.equal((await local("svnStatus")).head, 3)
  noFurtherRequest()
  pass("侧栏区分候选、写入和已验证结果，续聊保留历史差异与结论，不触发写入或重新验证")
  const linked=await local("agentArtifacts",{task:accepted.id})
  assert.ok(linked.some(r=>r.batch===builds[0].id && r.status==="当前构建通过" && !r.copy),JSON.stringify(linked))
  assert.ok(linked.some(r=>r.copy && r.batch!==builds[0].id && r.status==="当前构建通过"))
  assert.ok(linked.some(r=>!r.copy && r.kind==="软件回放" && r.status==="当前通用回放通过"))
  assert.ok(linked.every(r=>r.task===accepted.id))
  await assert.rejects(local("agentArtifacts",{file:"main.c"}))
  await page.locator("[data-rail=verification]").click()
  await checksPanel.locator(".aa-index article").first().waitFor()
  await page.locator("[data-agent-action=project-assistant]").click()
  await page.getByRole("button",{name:"产物与验证",exact:true}).click()
  await page.locator(".aa-index article").filter({hasText:"当前构建通过"}).first().getByText("返回原任务").click()
  await page.getByText("已保留初始值。", { exact:true }).first().waitFor()
  pass("产物按任务和批次区分原件、副本与回放，拒绝自选路径并返回来源对话")
  assert.deepEqual(a.errors, [])
  fs.writeFileSync(
    path.join(dir, "review-report.json"),
    JSON.stringify(
      {
        time: new Date().toISOString(),
        results,
        externalModel: false,
        hardware: false,
        pass: true,
        profile,
        build: builds[0].id,
        replay: reports[0].id,
        fakeRequests: sequence
      },
      null,
      2
    )
  )
} catch (error) {
  await a.describe().catch(() => {})
  await a.screenshot("review-error").catch(() => {})
  const index = await call("agentIndex").catch(() => undefined)
  if (index?.tasks?.length) console.error((await task(index.tasks[0].id)).messages.slice(-3))
  throw error
} finally {
  await a.done()
}
