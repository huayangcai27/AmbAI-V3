import assert from "node:assert/strict"
import path from "node:path"
import fs from "node:fs"
import { startDesktop, openTestFolder, modePage, openAgentPage, returnAgentChat } from "./desktop.mjs"
const dir = path.resolve(process.argv[2] || "out/test/trace-ui")
const profile = path.join(dir, "profile-" + Date.now())
const csv = path.resolve(process.argv[3] || "out/test/trace/trace.csv")
const a = await startDesktop({ profile, report: dir, mode: "agent" })
const agent = a.page
let p = agent
const key = (s) => p.keyboard.press(s)
const button = (name) => p.getByRole("button", { name, exact: true }).first()
const wait = (s, t) => p.locator(s).filter({ hasText: t }).first().waitFor({ timeout: 22000 })
const results = []
const pass = (t) => {
  results.push(t)
  console.log("PASS", t)
}
const menu = async (name, item) => {
  await p
    .locator(".menubar .menu > button")
    .filter({ hasText: new RegExp("^" + name + "$") })
    .click()
  await p.locator("[role=menu] button").filter({ hasText: item }).first().click()
}
// 从 IDE 主动交接当前目标。只在项目测试页点击回归，禁用任何设备确认。
const regression = async (backend) => {
  const ide = p
  await key("Control+F5")
  await p.getByLabel("调试器").selectOption("jlink")
  await button("前往 Agent 回归").click()
  p = agent
  await p.locator('[data-page="replay"]').waitFor()
  await p.getByLabel("项目目标", { exact: true }).locator("option:checked").filter({ hasText: backend }).waitFor({ state: "attached" })
  await p.locator(".tests-pane").getByRole("button", { name: "软件回归", exact: true }).click()
  await wait(".tests-pane .notice", "已执行 8 / 8")
  await wait(".tests-pane .notice", "通过")
  await returnAgentChat(p)
  await p.locator("[data-agent-action=ide]").click()
  p = ide
}
const screenshot = (name) => p.screenshot({ path: path.join(dir, name + ".png"), animations: "disabled" })
try {
  await a.ready()
  await a.app.evaluate(
    ({ dialog }, [sample, file, missing]) => {
      const inputs = [sample, file]
      dialog.showOpenDialog = async (_w, o) => {
        if (o.title === "选择接收报文" && inputs.length) return { canceled: false, filePaths: [inputs.shift()] }
        if (o.title === "选择 renode") return { canceled: false, filePaths: [missing] }
        throw Error(o.title)
      }
      dialog.showMessageBox = async () => { throw Error("不可连接设备") }
    },
    [path.resolve("samples/Trace/RTU03.csv"), csv, path.join(profile, "not-installed", "renode.exe")]
  )
  await openAgentPage(p, "trace")
  assert.equal(await p.locator(".aw-folder.selected").count(), 0)
  await wait(".pt-panes", "未加载项目协议")
  await button("打开报文 CSV…").click()
  await wait(".pt-latest", "8 / 12 帧有效")
  const graph = p.locator(".pt-latest canvas").first()
  await graph.waitFor()
  assert.ok((await graph.boundingBox()).height > 160)
  await screenshot("trace")
  pass("sample · 8 valid responses, chart visible")
  await button("打开报文 CSV…").click()
  await wait(".pt-latest", "160000 / 240000 帧有效")
  await wait(".pt-latest", "1602 个点")
  await graph.waitFor()
  await screenshot("trace-240k")
  pass("240k rows · 1602 bounded plot points")
  await returnAgentChat(agent)
  await openAgentPage(agent, "settings")
  const renode = p.locator('.tool-paths tr[data-tool="renode"]')
  await renode.getByRole("button", { name: "选择", exact: true }).click()
  await wait(".tool-paths", "not-installed")
  await agent.locator("[data-settings=back]").click()
  await agent.locator("[data-agent-action=projects]").click()
  await openTestFolder(a, agent)
  await agent.locator("[data-agent-action=ide-menu]").click()
  await agent.locator("[data-agent-action=open-ide]").click()
  p = await modePage(a, "ide")
  p.setDefaultTimeout(12000)
  await p.locator(".editor-host .view-line").first().waitFor()
  await key("F7")
  await p.mouse.move(322, 232)
  await wait("footer", "构建完成")
  await menu("调试", "Renode 虚拟仿真")
  await button("启动 Renode").click()
  await wait(".warningbar", "未找到 Renode")
  await screenshot("renode-missing")
  await button("关闭提示").click()
  pass("missing Renode clearly blocked after GCC build, no device fallback")
  await regression("GCC")
  const targets = p.getByLabel("选择目标")
  const ac6 = (await targets.locator("option").evaluateAll((nodes) => nodes.map((n) => n.value))).find((s) =>
    s.startsWith("AC6|")
  )
  await targets.selectOption(ac6)
  await p.locator('.targettool select[title$="AC6"]:enabled').waitFor()
  await p.locator(".filebar .selected").filter({ hasText: "main.c" }).waitFor()
  await key("F7")
  await p.mouse.move(322, 232)
  await wait("footer", "构建完成")
  await regression("AC6")
  await key("Control+F5")
  await p.getByLabel("调试器").selectOption("jlink")
  assert.ok(await button("核对探针…").isDisabled())
  await key("Escape")
  pass("AC6 and replay unaffected, J-Link selection available and gated")
  assert.deepEqual(a.errors, [])
  fs.writeFileSync(
    path.join(dir, "trace-ui-report.json"),
    JSON.stringify({ time: new Date().toISOString(), results, pass: true, hardware: false }, null, 2)
  )
} catch (e) {
  await screenshot("error")
  console.log(
    (await p.locator(".warningbar,.tool-error,.dialog-main,footer,.notice,.pt-latest,[role=alert]").allInnerTexts()).join(" ").slice(-870)
  )
  throw e
} finally {
  await a.done()
}
