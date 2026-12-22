import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createHash } from "node:crypto"
import { modePage, startDesktop, openAgentPage, returnAgentChat } from "./desktop.mjs"
const [dir, file] = process.argv.slice(2)
const base = fs.realpathSync.native(path.join(dir, ".."))
const project = fs.realpathSync.native(file)
const fixture = path.join(base, "AMB300M")
assert.ok(project.startsWith(path.join(fixture, "App工程", "project") + path.sep))
const [, manifest] = JSON.parse(fs.readFileSync(path.join(base, "before.json"), "utf8"))
function sourceIntact() {
  for (const [f, hash] of Object.entries(manifest)) {
    assert.equal(
      createHash("sha256")
        .update(fs.readFileSync(path.join(fixture, f)))
        .digest("hex"),
      hash,
      f
    )
  }
}
sourceIntact()
const a = await startDesktop({
  profile: path.join(dir, "profile-" + Date.now()),
  report: dir,
  project
})
const ide = a.page
let p = ide
const results = []
const pass = (item, value = true) => {
  console.log("PASS", item, value)
  results.push({ item, value })
}
const button = (name) => p.getByRole("button", { name, exact: true }).first()
const wait = (sel, label, timeout = 28000) =>
  p.locator(sel).filter({ hasText: label }).first().waitFor({ timeout })
const key = (k) => p.keyboard.press(k)
const screenshot = name => p.screenshot({ path: path.join(dir, name + ".png"), animations: "disabled" })
const transfer = async (tool, expected) => {
  const source = await ide.evaluate(() => window.ambai.call("open", { source: "restore" }, ""))
  assert.equal(source.active, expected)
  assert.equal(fs.realpathSync.native(source.root), fs.realpathSync.native(fixture))
  await ide.evaluate(({ token, tool }) =>
    window.ambai.call("switchMode", {mode: "agent", project: true, tool}, token),
    { token: source.token, tool })
  p = await modePage(a, "agent")
  await p.locator("[data-tool-panel=" + tool + "]").waitFor({timeout:30000})
  assert.equal(await p.getByLabel("项目目标").inputValue(), expected)
}
const resumeIDE = async () => {
  await returnAgentChat(p)
  await p.locator("[data-agent-action=ide]").click()
  p = ide
}
const runReplay = async expected => {
  await transfer("replay", expected)
  await p.locator("[data-tool-panel=replay]").getByRole("button", {name: "软件回归", exact:true}).click()
  await wait(".tests-pane .notice", "已执行 9 / 9")
}
const versions = async () => {
  await openAgentPage(p,"versions")
  await p.locator("[data-tool-panel=versions] .svn-body").waitFor()
}
const focus = () =>
  p
    .locator(".editor-host .view-lines")
    .first()
    .click({ position: { x: 12, y: 7 } })
try {
  const start = await a.ready()
  const active = await p.getByLabel("选择目标").inputValue()
  assert.match(active, /AC5.*App工程/)
  pass("AC5 APP reference open", start)
  await focus()
  await key("Control+End")
  await key("Home")
  await p.mouse.move(1124, 771)
  await a.screenshot("amb300m")
  await p.locator("[data-action=packs]").click()
  await wait(".svd", "1022 个寄存器")
  await p.getByLabel("搜索寄存器").fill("GPIOB")
  await wait(".svd-grid", "0x40020400")
  await p.getByLabel("搜索寄存器").fill("USART1")
  await wait(".svd-grid", "0x40011000")
  await a.screenshot("peripherals")
  await p.keyboard.press("Escape")
  pass("AT32F423 DFP 2.0.9 · derived GPIOB and USART1")
  await p.locator("[data-action=rebuild]").click()
  await p.mouse.move(1008, 164)
  await wait("footer", "构建完成", 90000)
  pass("UV4 rebuild")
  await focus()
  await key("F7")
  await p
    .waitForFunction(() => /Building|构建/.test(document.querySelector("footer").innerText), null, {
      timeout: 4000
    })
    .catch(() => {})
  await wait("footer", "构建完成", 90000)
  pass("F7 incremental", await p.locator("footer").innerText())
  await a.screenshot("uv4")
  await runReplay(active)
  await wait(".notice", "BSP")
  const reports = fs
    .readdirSync(path.join(a.data, "projects"), { recursive: true })
    .filter((f) => f.includes("reports") && f.endsWith(".json"))
  assert.equal(reports.length, 1)
  const report = JSON.parse(fs.readFileSync(path.join(a.data, "projects", reports[0]), "utf8"))
  assert.ok(report.hostCheck.case.ok)
  assert.ok(report.buildId && report.firmwareHash)
  pass("regression with compiled CalCrc16", report.hostCheck.case.actual)
  await screenshot("amb-tests")
  await versions()
  await wait(".svn-body", "纳入文件")
  const local = p.getByLabel("本地版本说明")
  await local.fill("APP 工程副本 · 离线构建验证")
  await button("保存本地版本").click()
  await wait(".svn-foot", "本地 r1 已保存", 60000)
  await button("服务器 SVN").click()
  await p.getByLabel("服务器 SVN 地址").fill("https://svn.invalid/svn/Demo/Releases")
  await button("保存地址").click()
  await wait(".svn-foot", "未联网")
  await p.getByLabel("发布版本").fill("V1.0.0")
  await p.getByLabel("归档说明").fill("仅离线预览，未上传")
  await p.getByLabel("附加已核验的构建产物").check()
  await button("预览归档").click()
  await wait(".svn-release", /文件及 SHA-256/, 60000)
  const receipt = await p.locator(".svn-release").innerText()
  assert.match(receipt, /[1-9]\d* 个构建产物/)
  const details = await p.locator(".svn-release pre").textContent()
  assert.ok(details.includes(report.firmwareHash))
  assert.ok(await button("确认归档到服务器…").isDisabled())
  pass(
    "offline preview bound to AXF and software replay",
    receipt.split("\n").filter((i) => i.includes("个构建产物"))[0]
  )
  await screenshot("amb-release")
  // 同一工作目录切换工具链。内容相同仍按新目标记录 r2，不能把 r1 的 AXF 带到 GCC 发布。
  const gcc = "GCC|CMakePresets.json|app|app"
  await resumeIDE()
  await p.getByLabel("选择目标").selectOption(gcc)
  await p.waitForFunction(id => {
    const selector = document.querySelector('[aria-label="选择目标"]')
    return selector?.value === id && !selector.disabled
  }, gcc)
  await transfer("versions", gcc)
  await wait(".svn-body", "当前目标与记录不同")
  await local.fill("相同 APP 源码 · 改用 GCC 目标")
  await button("保存本地版本").click()
  await wait(".svn-foot", "本地 r2 已保存", 60000)
  await resumeIDE()
  await p.locator("[data-action=rebuild]").click()
  await wait("footer", "构建完成", 90000)
  await runReplay(gcc)
  const currentReports = fs
    .readdirSync(path.join(a.data, "projects"), { recursive: true })
    .filter((f) => f.includes("reports") && f.endsWith(".json"))
  assert.equal(currentReports.length, 2)
  const latest = JSON.parse(
    fs.readFileSync(
      path.join(
        a.data,
        "projects",
        currentReports.find((f) => f !== reports[0])
      ),
      "utf8"
    )
  )
  assert.equal(latest.target, gcc)
  assert.ok(latest.passed && latest.hostCheck.case.ok && latest.firmwareHash && latest.buildId)
  assert.notEqual(latest.buildId, report.buildId)
  fs.writeFileSync(path.join(dir, "firmware-gcc-replay.json"), JSON.stringify(latest, null, 2))
  await versions()
  await wait(".svn-body", "工作目录与所选版本一致")
  await button("服务器 SVN").click()
  await wait(".svn-release", "归档本地 r2")
  await p.getByLabel("发布版本").fill("V1.0.0-GCC")
  await p.getByLabel("归档说明").fill("同一源码切换 GCC，离线预览")
  await p.getByLabel("附加已核验的构建产物").check()
  await button("预览归档").click()
  await wait(".svn-release", "文件及 SHA-256", 60000)
  const gccList = await p.locator(".svn-release pre").textContent()
  assert.ok(gccList.includes(latest.firmwareHash) && !gccList.includes(report.firmwareHash))
  assert.match(gccList, /\.hex\b/i)
  assert.doesNotMatch(gccList, /\.axf\b/i)
  assert.ok(await button("确认归档到服务器…").isDisabled())
  await screenshot("amb-gcc-release")
  pass(
    "r2 GCC · ELF + HEX with 9 checks, r1 AXF excluded from offline preview",
    (await p.locator(".svn-release").innerText()).split("\n").find((i) => i.includes("个构建产物"))
  )
  assert.deepEqual(a.errors, [])
  sourceIntact()
  pass("all fixture sources unchanged", Object.keys(manifest).length)
  fs.writeFileSync(
    path.join(dir, "firmware-ui-report.json"),
    JSON.stringify({ results, hardware: false, network: false, time: new Date().toISOString() }, null, 2)
  )
  fs.copyFileSync(path.join(a.data, "projects", reports[0]), path.join(dir, "firmware-replay.json"))
} catch (e) {
  await screenshot("error")
  console.error(
    (await p.locator(".console,.warningbar,[role=dialog],.notice,footer,.svn-foot").allInnerTexts())
      .join(" ")
      .slice(-850)
  )
  throw e
} finally {
  await a.done()
}
