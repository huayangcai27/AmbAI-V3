// 只验证 Windows 枚举和确认前的表单状态，不选择串口，不向任何设备发送请求。
import path from "node:path"
import fs from "node:fs"
import assert from "node:assert/strict"
import { startDesktop, startAgentTool } from "./desktop.mjs"

const dir = path.resolve(process.argv[2] || "out/test/instrument")
const profile = path.join(dir, "profile-" + Date.now())
const a = await startDesktop({ report: dir, profile, mode: "agent" })
const p = a.page
try {
  await a.ready()
  await a.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => {
      throw Error("unexpected request to connect")
    }
  })
  await startAgentTool(a, "bench")
  const setup = p.locator('[data-tool-panel="bench"] .bench-form[aria-busy="false"]')
  await setup.getByText("实物通道 · 仅在核对后连接").waitFor()
  const select = setup.getByLabel("串口", { exact: true }).first()
  await select.waitFor()
  const expected = Number(process.argv[3])
  if (Number.isSafeInteger(expected)) {
    await p.waitForFunction(
      (n) => document.querySelector('[data-tool-panel="bench"] [aria-label="串口"]')?.options.length === n + 1,
      expected
    )
  }
  const ports = (await select.locator("option").count()) - 1
  assert.equal(await select.inputValue(), "")
  assert.ok(await setup.getByRole("button", { name: "核对设备…" }).isDisabled())
  assert.equal(await p.locator(".tool-error").count(), 0)
  await a.screenshot("instrument")
  await setup.getByRole("button", { name: "返回测试", exact: true }).click()
  await setup.waitFor({ state: "detached" })
  await p.locator('[data-tool-panel="tests"] .tests-pane').waitFor()
  assert.deepEqual(a.errors, [])
  const report = {
    time: new Date().toISOString(),
    ports,
    portSelected: false,
    deviceAccess: false,
    passed: true
  }
  fs.writeFileSync(path.join(dir, "instrument-report.json"), JSON.stringify(report, null, 2))
  console.log("PASS", ports, "ports listed, none selected, connection disabled, form dismissed")
} catch (e) {
  await a.screenshot("instrument-error")
  throw e
} finally {
  await a.done()
}
