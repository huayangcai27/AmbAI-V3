import fs from "node:fs"
import path from "node:path"
import net from "node:net"
import { createHash } from "node:crypto"
import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"
import { startDesktop, startAgentTool, modePage, openAgentPage, returnAgentChat } from "./desktop.mjs"

// 只在本脚本创建的隔离目录执行。模拟端口模块和命令行替身均不写入产品。
const dir = path.resolve(process.argv[2] || "out/test/gates-ui")
fs.mkdirSync(dir, { recursive: true })
const home = fs.mkdtempSync(path.join(dir, "fixture-"))
const base = path.join(home, "app"),
  profile = path.join(home, "profile")
const sha = (b) => createHash("sha256").update(b).digest("hex")
const copy = (name, to = path.join(base, name)) => {
  fs.mkdirSync(path.dirname(to), { recursive: true })
  fs.copyFileSync(name, to, fs.constants.COPYFILE_EXCL)
  assert.equal(sha(fs.readFileSync(name)), sha(fs.readFileSync(to)))
}
for (const file of ["package.json", "out/AmbAI.ico", "out/main.cjs", "out/preload.cjs"]) copy(file)
for (const d of ["out/ui", "services", "samples/DualTarget"]) {
  for (const file of fs.readdirSync(d, { recursive: true }))
    if (fs.statSync(path.join(d, file)).isFile()) copy(path.join(d, file))
}
const mock = path.join(base, "runtime/python/serial")
copy("tests/support/fake-serial.py", path.join(mock, "__init__.py"))
fs.mkdirSync(path.join(mock, "tools"))
fs.writeFileSync(path.join(mock, "tools/__init__.py"), "")
fs.writeFileSync(
  path.join(mock, "tools/list_ports.py"),
  "from types import SimpleNamespace\ndef comports(): return [SimpleNamespace(device='COM997',description='软件模拟端口')]\n"
)
const io = path.join(mock, "port.log")
const commands = path.join(home, "commands.txt")
const jlink = path.join(home, "stub/fixture.exe")
const launcher = path.join(process.env.AMBAI_RSP_DIR, "loopback.exe")
assert.equal(path.basename(launcher), "loopback.exe")
copy(launcher, jlink)
copy(launcher, path.join(home, "stub/JLink.exe"))
process.env.AMBAI_RSP_SCRIPT = path.resolve("tests/support/download-double.py")
process.env.AMBAI_GATES_DIR = home
fs.mkdirSync(profile)
const settings = new DatabaseSync(path.join(profile, "next.sqlite"))
settings.exec("CREATE TABLE settings(k TEXT PRIMARY KEY,v TEXT NOT NULL)")
settings.prepare("INSERT INTO settings VALUES(?,?)").run("tools", JSON.stringify({ jlink, renode: "" }))
settings.close()
const a = await startDesktop({ profile, appRoot: base, report: dir, mode: "agent" })
const agent = a.page
let p = agent
const button = (name) => (p === agent ? p.locator(".agent-tool-content") : p).getByRole("button", { name, exact: true }).first()
const press = (key) => p.keyboard.press(key)
const wait = (sel, text) => p.locator(sel).filter({ hasText: text }).first().waitFor({ timeout: 24000 })
const screenshot = (name) => p.screenshot({ path: path.join(dir, name + ".png"), animations: "disabled" })
const toIDE = async (project = false) => {
  if (p !== agent) return
  if (project) await agent.getByRole("button", { name: "在 IDE 中打开", exact: true }).click()
  else {
    await returnAgentChat(agent)
    await agent.locator("[data-agent-action=ide]").click()
  }
  p = await modePage(a, "ide")
  p.setDefaultTimeout(12000)
  await p.locator(".editor-host .view-line").first().waitFor()
}
const toTool = async (tool) => {
  if (p !== agent) {
    await p.locator('[data-action="agent"]').click()
    p = agent
  }
  await openAgentPage(p, tool)
  await p.locator("[data-tool-panel=" + tool + "]").waitFor()
}
const checked = async () => {
  const host = await p.evaluate(() => window.ambai.call("host", {}))
  assert.equal(host.tools.jlink, jlink)
  assert.equal(host.tools.renode, "")
  assert.equal(host.data, profile)
  assert.equal(await a.app.evaluate(({ app }) => app.getAppPath()), base)
}
const results = []
const pass = (label) => {
  results.push(label)
  console.log("PASS", label)
}
const config = async () => {
  await toIDE()
  await checked()
  await press("F8")
  await p.getByLabel("J-Link 序列号", { exact: true }).fill("876512349")
  await p.getByLabel("板卡型号或编号").fill("下载软件替身")
  await button("核对下载…").click()
}
const records = () =>
  fs
    .readdirSync(path.join(profile, "projects"), { recursive: true })
    .filter((f) => f.endsWith(".json") && f.includes("reports"))
    .map((f) => JSON.parse(fs.readFileSync(path.join(profile, "projects", f), "utf8")))
    .sort((x, y) => x.time.localeCompare(y.time))
const downloads = () => records().filter((v) => v.file.includes("download-"))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const waitForRecord = async (n) => {
  for (let i = 0; i < 80; i++) {
    if (downloads().length >= n) return
    await sleep(100)
  }
  throw Error("未保存下载记录")
}
const launchBench = async () => {
  await toTool("bench")
  await checked()
  await p.locator('.bench-form[aria-busy="false"]').waitFor()
  const s = p.getByLabel("串口", { exact: true })
  await s.locator("option").nth(1).waitFor({ state: "attached" })
  assert.equal(await s.locator("option").count(), 2)
  assert.match(await s.locator("option").nth(1).innerText(), /COM997.*软件模拟端口/)
  assert.equal(await s.inputValue(), "")
  assert.ok(await button("核对设备…").isDisabled())
  await s.selectOption("COM997")
  await p.getByLabel("仪表型号与编号").fill("仪表软件替身")
  await p.getByLabel("规程与版本").fill("隔离规程 v1")
  await p.getByLabel("次数 1", { exact: true }).fill("2")
  await button("核对设备…").click()
}
const key = sha("serial com997").slice(0, 32)
const holder = net.createServer((s) => s.end("PID " + process.pid + " · 测试持有者"))
const release = () => new Promise((resolve) => (holder.listening ? holder.close(resolve) : resolve()))
try {
  await a.ready()
  await checked()
  await a.app.evaluate(({ dialog }) => {
    globalThis.offline = { download: 0, bench: 0 }
    dialog.showMessageBox = async (_, v) => {
      const n = globalThis.offline
      if (v.defaultId !== 0) throw Error("默认项必须为取消")
      if (
        v.title === "下载程序" &&
        v.detail.includes("876512349") &&
        v.detail.includes("下载软件替身") &&
        v.detail.includes("demo.hex")
      )
        return { response: ++n.download === 1 ? 0 : 1 }
      if (
        v.title === "实物仪表测试" &&
        v.detail.includes("仪表软件替身") &&
        v.detail.includes("COM997") &&
        v.detail.includes("共 2 次请求")
      )
        return { response: ++n.bench === 1 ? 0 : 1 }
      throw Error("拒绝意外操作 " + v.title)
    }
  })
  await startAgentTool(a, "projectSimulation")
  await toIDE(true)
  await checked()
  await press("F7")
  await wait("footer", "构建完成")
  await toTool("projectSimulation")
  await button("开始模拟").click()
  await wait(".tests-pane .notice", "通过")
  await config()
  await wait(".warningbar", "软件回归")
  await button("关闭提示").click()
  assert.equal(downloads().at(-1).status, "blocked")
  assert.equal(fs.existsSync(commands), false)
  pass("simulation cannot substitute for software regression")
  await toTool("tests")
  await button("失败示例").click()
  await wait(".tests-pane .notice", "失败")
  await config()
  await wait(".warningbar", "软件回归")
  await button("关闭提示").click()
  assert.equal(downloads().at(-1).status, "blocked")
  assert.equal(fs.existsSync(commands), false)
  pass("failed software check blocks download")
  await toTool("tests")
  await button("软件回归").click()
  await wait(".tests-pane .notice", "通过")
  await config()
  await waitForRecord(3)
  assert.equal(downloads()[2].status, "cancelled")
  assert.ok(!fs.existsSync(commands))
  await config()
  await waitForRecord(4)
  assert.equal(downloads()[3].status, "completed")
  assert.equal(fs.readFileSync(commands, "utf8").trim(), "software-only " + downloads()[3].firmware.hash)
  fs.writeFileSync(path.join(home, "error"), "fault")
  await config()
  await waitForRecord(5)
  assert.equal(downloads()[4].status, "unconfirmed")
  await wait(".warningbar", "写入结果未知")
  await button("关闭提示").click()
  await press("Alt+a")
  await p.locator('[data-command="downloads"]').click()
  await wait(".download-item", "写入结果未知")
  await screenshot("downloads")
  await press("Escape")
  pass("fake command tool only: cancel, HEX identity, unknown write state and separate receipts")
  await launchBench()
  await wait(".tool-error", "已取消")
  await wait(".tests-pane .notice", "已执行 0 / 2")
  const declined = records().at(-1)
  assert.equal(declined.status, "cancelled")
  assert.equal(declined.type, "bench")
  assert.equal(declined.notRun, 2)
  assert.ok(declined.replayId)
  assert.equal(declined.skipped.length, 2)
  await button("关闭错误提示").click()
  assert.ok(!fs.existsSync(io))
  await new Promise((resolve, reject) =>
    holder.once("error", reject).listen({ path: "\\\\.\\pipe\\ambai-next-" + key, exclusive: true }, resolve)
  )
  await launchBench()
  await wait(".tests-pane .notice", "测试持有者")
  await button("关闭错误提示").click()
  assert.ok(!fs.existsSync(io))
  const blocked = records().at(-1)
  assert.equal(blocked.status, "blocked")
  assert.equal(blocked.skipped.length, 2)
  await screenshot("busy")
  await release()
  await button("按原计划重测").click()
  await wait(".tests-pane .notice", "已执行 2 / 2")
  const last = records().at(-1)
  assert.equal(last.binding, "unverified")
  assert.equal(last.retestOf, blocked.id)
  assert.equal(last.passed, true)
  assert.equal(last.firmwareHash, undefined)
  assert.deepEqual(fs.readFileSync(io, "ascii").trim().split(/\r?\n/), [
    "open",
    "0103501a0001b4cd",
    "0103501a0001b4cd",
    "close"
  ])
  pass("in-memory serial module only: no open before confirmation or while busy, release and repeat")
  const fault = path.join(mock, "interrupt-on-read")
  fs.writeFileSync(fault, "software only")
  await button("按原计划重测").click()
  await wait(".tests-pane .notice", "测试受阻")
  const stopped = records().at(-1)
  assert.equal(stopped.status, "blocked")
  assert.match(stopped.scope, /服务异常退出（退出码 74）/)
  assert.doesNotMatch(stopped.scope, /CHECK |pending/)
  assert.equal(stopped.cases.length, 1)
  assert.ok(stopped.cases[0].interrupted && !stopped.cases[0].ok)
  assert.equal(stopped.cases[0].tx, "01 03 50 1A 00 01 B4 CD")
  assert.equal(stopped.notRun, 1)
  assert.equal(stopped.skipped[0].attempt, 2)
  fs.renameSync(fault, path.join(mock, "fault-complete"))
  await button("按原计划重测").click()
  await wait(".tests-pane .notice", "已执行 2 / 2")
  assert.equal(records().at(-1).retestOf, stopped.id)
  assert.ok(records().at(-1).passed)
  assert.equal(
    fs
      .readFileSync(io, "ascii")
      .trim()
      .split(/\r?\n/)
      .filter((x) => x === "interrupted").length,
    1
  )
  pass("simulated worker crash while receiving, interrupted request retained, next skipped, release and retry")
  assert.deepEqual(a.errors, [])
  fs.writeFileSync(
    path.join(dir, "report.json"),
    JSON.stringify(
      {
        hardware: false,
        ports: false,
        network: false,
        results,
        downloads: downloads().map((d) => ({ status: d.status, build: d.buildId, sha256: d.firmware.hash })),
        commands: fs.readFileSync(commands, "utf8"),
        serialFixture: fs.readFileSync(io, "utf8")
      },
      null,
      2
    )
  )
} catch (e) {
  console.error(e)
  console.log(await p.locator("footer,.warningbar,.tool-error,.tests-pane .notice,.dialog-main .bad").allTextContents())
  await screenshot("problem").catch(() => {})
  throw e
} finally {
  await release()
  await a.done()
}
