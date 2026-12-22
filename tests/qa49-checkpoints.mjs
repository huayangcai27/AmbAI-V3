import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"
import { buildSync } from "esbuild"
import { startDesktop, openTestFolder, returnAgentChat } from "./desktop.mjs"

// 仅在新建的测试资料目录内操作自造源码，预览和恢复走真实 IPC，模拟用户确认对话框。
fs.mkdirSync("out/test", { recursive: true })
const report = fs.mkdtempSync(path.resolve("out/test/qa49-review-"))
const profile = path.join(report, "profile")
const demo = path.join(profile, "examples", "DualTarget")
fs.mkdirSync(demo, { recursive: true })
for (const name of ["demo.sct", "Minimal.uvprojx"])
  fs.copyFileSync(path.resolve("samples/AC5", name), path.join(demo, name), fs.constants.COPYFILE_EXCL)
const source = path.join(demo, "main.c")
const other = path.join(demo, "peer.c")
const original = Buffer.concat([Buffer.from("// "), Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from("\r\nint n = 0;\r\n")])
fs.writeFileSync(source, original, { flag: "wx" })
fs.writeFileSync(other, "int m = 0;\n", { flag: "wx" })
const fixture = path.join(report, "fixtures.cjs")
buildSync({ entryPoints: ["src/main/checkpoints.ts"], bundle: true, platform: "node", format: "cjs", outfile: fixture })
const cp = createRequire(import.meta.url)(fixture)
const a = await startDesktop({ report, profile, mode: "agent", executablePath: process.argv[2] && path.resolve(process.argv[2]) })
const page = a.page
try {
  await a.ready()
  await page.locator("[data-agent-action=projects]").click()
  await openTestFolder(a)
  await returnAgentChat(page)
  if (await page.locator("[data-agent-action=composer-project]").isVisible()) {
    await page.locator("[data-agent-action=composer-project]").click()
    await page.locator('[data-agent-target][title="Minimal.uvprojx"]').first().click()
  }
  const bar = page.locator("[data-keil-bar=root]")
  await bar.waitFor()
  const project = await page.evaluate(() => window.ambai.call("open", { source: "restore" }, ""))
  assert.equal(fs.realpathSync.native(project.root), fs.realpathSync.native(demo))
  const taskId = "qa49-fixture", roundId = "review-1"
  cp.record(profile, demo, { taskId, roundId, identity: project, files: [{ file: "main.c" }, { file: "peer.c" }] })
  for (const [file, bytes] of [
    ["main.c", Buffer.from("// changed\r\nint n = 1;\r\n")],
    ["peer.c", Buffer.from("int m = 1;\n")]
  ]) {
    cp.beginWrite(profile, demo, taskId, roundId, file, bytes, project)
    fs.writeFileSync(path.join(demo, file), bytes)
    cp.commit(profile, demo, taskId, roundId, [{ file, afterDigest: cp.sha256Hex(bytes) }], project)
  }
  await bar.locator("[data-keil-action=toggle]").click()
  await bar.locator("[data-keil-panel=checkpoints]").click()
  const panel = page.locator("[data-page=checkpoints] [data-checkpoints=panel]")
  await panel.locator("[data-checkpoint-rollback=review-1]").click()
  const view = panel.locator("[data-review-round=review-1]")
  await view.locator(".cp-diff").waitFor()
  assert.match(await view.locator(".cp-diff").textContent(), /中文/)
  const submit = view.locator("button.cp-restore")
  assert.equal(await submit.isDisabled(), true)
  await view.locator('[data-file="main.c"] input').check()
  await view.locator('[data-file="peer.c"] button').click()
  await view.locator(".cp-diff b").filter({ hasText: "peer.c" }).waitFor()
  assert.equal(await submit.isEnabled(), true)
  await a.screenshot("preview")
  const dialog = await a.app.evaluateHandle(({ dialog }) => {
    const original = dialog.showMessageBox
    const seen = []
    dialog.showMessageBox = async (...args) => {
      const detail = args.at(-1)?.detail ?? ""
      if (!detail.includes("backup.restore")) return { response: 0 }
      seen.push(detail)
      return { response: seen.length === 2 && detail.includes("main.c") && !detail.includes("peer.c") ? 1 : 0 }
    }
    return () => { dialog.showMessageBox = original; return seen }
  })
  await submit.click()
  await panel.locator('[data-checkpoint-result="failed"]').getByText(/CANCELLED/).waitFor()
  assert.match(fs.readFileSync(source, "utf8"), /n = 1/)
  await panel.locator("[data-checkpoint-rollback=review-1]").click()
  await view.locator('[data-file="main.c"] input').check()
  await submit.click()
  await panel.locator('[data-checkpoint-result="ok"]').waitFor()
  const prompts = await dialog.evaluate(revert => revert())
  assert.equal(prompts.length, 2)
  assert.deepEqual(fs.readFileSync(source), original)
  assert.equal(fs.readFileSync(other, "utf8"), "int m = 1;\n")
  assert.equal(cp.list(profile, taskId, project)[0].status, "partial")
  assert.equal(cp.list(profile, taskId, project).at(-1).kind, "rollback-safety")
  assert.deepEqual(a.errors, [])
  console.log("PASS checkpoint preview, cancel, scoped consent, selective GBK/CRLF restore and safety snapshot", report)
} catch (e) {
  await a.screenshot("failed")
  await a.describe()
  throw e
} finally {
  await a.done()
}

