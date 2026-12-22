import fs from "node:fs"
import assert from "node:assert/strict"
import path from "node:path"
import { startDesktop, startAgentTool, openAgentPage, returnAgentChat } from "./desktop.mjs"
const dir = path.resolve(process.argv[2] || "out/test/simulation")
const profile = path.join(dir, "profile-" + Date.now())
const a = await startDesktop({ profile, report: dir, mode: "agent" })
const p = a.page
const panel = p.locator(".agent-tool-content")
const button = (name) => panel.getByRole("button", { name, exact: true }).first()
const open = async (first = false) => {
  if (first) await startAgentTool(a, "projectSimulation")
  else await button("模拟串口…").click()
  await p.locator('[data-page="projectSimulation"]').waitFor()
  await panel.locator('.bench-form[aria-busy="false"]').waitFor()
  assert.equal(await panel.getByLabel("串口", { exact: true }).count(), 0)
}
const chooseTarget = async (backend, count) => {
  await returnAgentChat(p)
  await p.locator("[data-agent-action=composer-project]").click()
  const target = p.locator("[data-agent-target=" + backend + "]")
  await target.click()
  await target.waitFor({ state: "hidden" })
  await p.locator('[data-tool-panel="tests"]').waitFor({ state: "hidden" })
  await openAgentPage(p, "tests")
  await p.getByLabel("项目目标", { exact: true }).locator("option:checked").filter({ hasText: backend }).waitFor({ state: "attached" })
  await p.waitForFunction(
    (n) => document.querySelector('.tests-pane [aria-label="测试历史"]')?.querySelectorAll('option:not([value=""])').length === n,
    count
  )
}
const accept = async () => button("开始模拟").click()
const waitText = async (text) => p.locator(".tests-pane .notice").filter({ hasText: text }).waitFor()
const history = () => p.getByLabel("测试历史")
const field = (name) => panel.getByLabel(name, { exact: true })
const checks = []
const pass = (name) => {
  checks.push(name)
  console.log("PASS", name)
}
const readReports = () =>
  fs
    .readdirSync(path.join(profile, "projects"), { recursive: true })
    .filter((name) => name.includes("reports") && name.endsWith(".json"))
    .map((name) => JSON.parse(fs.readFileSync(path.join(profile, "projects", name), "utf8")))
    .sort((x, y) => x.time.localeCompare(y.time))
try {
  await a.ready()
  await a.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => {
      throw Error("不允许连接任何设备")
    }
  })
  await open(true)
  await field("预期值 2").fill("1230")
  await field("容差 2").fill("4")
  await field("次数 2").fill("100")
  assert.equal(await button("开始模拟").isDisabled(), true)
  await field("次数 2").fill("1")
  await field("模拟条件").selectOption("crc")
  await p.getByLabel("第几次请求注入").fill("2")
  await button("保存计划").click()
  await p.locator(".bench-bottom .good").filter({ hasText: "计划已保存" }).waitFor()
  await a.screenshot("simulation-plan")
  await accept()
  await waitText("失败")
  let reports = readReports()
  const first = reports[0]
  assert.equal(first.cases.length, 2)
  assert.equal(first.notRun, 1)
  assert.equal(first.cases[0].simulatedMs, first.parameters.injection.delayMs)
  await p.locator(".case-table th").filter({ hasText: "模拟等待" }).waitFor()
  assert.deepEqual(first.skipped, [{ step: 3, attempt: 1, address: 0x501c, reason: "前序用例失败" }])
  await waitText("未执行 1 项")
  await p.locator(".skipped tbody").filter({ hasText: "0x501C" }).waitFor()
  assert.match(first.cases[1].issue, /CRC/)
  assert.equal(first.cases[0].value, 0)
  assert.ok(first.cases[0].rx && first.cases[0].startedAt && first.cases[0].receivedAt)
  await p.locator(".case-table summary").last().click()
  await a.screenshot("simulation-fault")
  pass("fault at request 2, first failure stops, timestamped frames")
  await assert.rejects(
    p.evaluate(
      (old) =>
        window.ambai.call(
          "simulation",
          {
            ...old.parameters,
            retestOf: old.id,
            injection: { ...old.parameters.injection, delayMs: 47 }
          },
          old.generation
        ),
      first
    ),
    /重测必须使用/
  )
  assert.equal(readReports().length, 1)
  await button("移除故障重测").click()
  await waitText("通过")
  await waitText("上次")
  await p.locator(".case-table th").filter({ hasText: "上次结果" }).waitFor()
  await a.screenshot("simulation-compare")
  reports = readReports()
  assert.equal(reports[1].retestOf, first.id)
  assert.deepEqual(reports[0], first)
  assert.equal(reports[1].cases[1].value, 1234)
  assert.ok(
    reports[1].passed && reports[1].binding === "model" && !reports[1].buildId && !reports[1].firmwareHash
  )
  pass("tolerance, linked retest and unchanged initial report")
  await open()
  await field("测试计划").selectOption({ index: 1 })
  assert.equal(await field("模拟条件").inputValue(), "crc")
  await field("模拟条件").selectOption("normal")
  await field("次数 1").fill("16")
  await p.getByLabel("响应延时（毫秒）").fill("180")
  await accept()
  await p.locator(".case-table tbody tr").nth(1).waitFor()
  await p.locator(".tests-pane [role=status] span").filter({ hasText: "等待响应" }).waitFor()
  await button("停止").click()
  await waitText("已取消")
  const cancelled = readReports()[2]
  assert.ok(cancelled.status === "cancelled" && cancelled.cases.length >= 2 && cancelled.notRun > 0)
  assert.equal(cancelled.cases.length + cancelled.notRun, 18)
  assert.equal(cancelled.cases.at(-1).interrupted, true)
  assert.equal(cancelled.cases.at(-1).tx, "01 03 50 1A 00 01 B4 CD")
  assert.equal(cancelled.cases.at(-1).rx, "")
  assert.equal(cancelled.skipped[0].attempt, cancelled.cases.at(-1).attempt + 1)
  assert.equal(cancelled.skipped.length, cancelled.notRun)
  assert.equal(cancelled.skipped.at(-1).step, 3)
  await a.screenshot("simulation-cancel")
  pass("cancel, preserve completed cases and count remaining")
  await button("按原计划重测").click()
  await waitText("已执行 18 / 18")
  assert.equal(readReports()[3].retestOf, cancelled.id)
  assert.equal(readReports()[3].planHash, cancelled.planHash)
  pass("release and repeat original plan after cancellation")
  await open()
  await field("仅观察 1").check()
  await accept()
  await waitText("仅观察")
  assert.equal(readReports()[4].passed, false)
  assert.equal(await history().locator("option").count(), 5)
  assert.ok(readReports().every((r) => r.type === "simulation" && r.parameters.port === "SIM-RTU"))
  pass("observation only never claims acceptance")
  await chooseTarget("AC6", 0)
  await open()
  assert.equal(await field("测试计划").locator("option").count(), 1)
  await button("返回测试").click()
  await chooseTarget("GCC", 5)
  await open()
  await field("测试计划").locator("option").nth(1).waitFor({ state: "attached" })
  assert.equal(await field("测试计划").locator("option").count(), 2)
  pass("plans and results scoped by target")
  assert.deepEqual(a.errors, [])
  fs.writeFileSync(
    path.join(dir, "acceptance.json"),
    JSON.stringify({ checks, hardware: false, serial: false, results: readReports() }, null, 2)
  )
} catch (e) {
  console.error(e)
  await a.describe()
  await a.screenshot("problem").catch(() => {})
  throw e
} finally {
  await a.done()
}
