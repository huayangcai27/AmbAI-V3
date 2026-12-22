import assert from "node:assert/strict"
import path from "node:path"
import fs from "node:fs"
import { _electron } from "playwright"
import { createRequire } from "node:module"
export const desktopSize = [1920, 1080]
export async function openTestFolder(a, page = a.page) {
  const picker = page.locator(".aw-projects")
  await picker.waitFor()
  assert.equal(await picker.getByText("内置示例", { exact: true }).count(), 0)
  const folder = path.join(a.data, "examples", "DualTarget")
  assert.ok(fs.statSync(folder).isDirectory())
  const restore = await a.app.evaluateHandle(({ dialog }, folder) => {
    const original = dialog.showOpenDialog
    dialog.showOpenDialog = async (...args) => {
      if (!args.at(-1)?.properties?.includes("openDirectory")) return original.apply(dialog, args)
      dialog.showOpenDialog = original
      return { canceled: false, filePaths: [folder] }
    }
    return () => { dialog.showOpenDialog = original }
  }, folder)
  try {
    if (await picker.locator(".pm-open").getAttribute("aria-expanded") !== "true")
      await picker.locator(".pm-open").click()
    await picker.getByRole("button", { name: "打开文件夹", exact: true }).click()
    await picker.waitFor({ state: "hidden" })
  } finally {
    await restore.evaluate((reset) => reset())
    await restore.dispose()
  }
}
const sections = {
  config: ["platform", "blueprint", "checks", "plan"],
  versions: ["copies", "delivery", "backups"],
  tests: ["reports", "replay", "projectSimulation", "bench", "device", "toolRecords"],
  knowledge: ["rules", "resources", "permissions", "extensions", "materials"]
}
// 走真实项目行与两级导航，在已有项目页内切换子页时不重新选择工程。
export async function openAgentPage(page, id) {
  const action = (name) => page.locator("[data-agent-action=" + name + "]")
  const link = (name) => page.locator("[data-page-link=" + name + "]")
  const view = (name) => page.locator("[data-page=" + name + "]")
  if (id === "settings") {
    await page.keyboard.press("Control+,")
    await page.locator("[data-settings=paths]").click()
    await page.locator("[data-tool-panel=settings]").waitFor()
    return
  }
  if (["utilities", "trace", "simulation", "toolHistory"].includes(id)) {
    await action("utilities").click()
    await view("utilities").waitFor()
    const tab = { trace: "报文分析", simulation: "模拟串口", toolHistory: "工具历史" }[id]
    if (tab) {
      await page.getByRole("navigation", { name: "通用工具" }).getByRole("button", { name: tab }).click()
      await page.locator("[data-public-tools=" + (id === "toolHistory" ? "history" : id) + "]").waitFor()
    }
    return
  }
  if (id === "resourceCenter" || id === "wizard") {
    await action("resourceCenter").click()
    if (id === "wizard") {
      const chips = page.locator("[data-resource-group=chips]")
      if (await chips.getAttribute("aria-expanded") !== "true") await chips.click()
      await view("resourceCenter").getByRole("button", { name: "新建工程", exact: true }).click()
    }
  } else {
    if (!(await link("standard").isVisible())) {
      const manage = page.locator(".ws-manage")
      if (await manage.isVisible()) await manage.click()
      else await page.locator(".pm-project.selected > .aw-row").dblclick()
      await view("standard").waitFor()
    }
    const group = Object.keys(sections).find((key) => sections[key].includes(id))
    if (group && !(await link(id).isVisible())) await link(group).click()
    if (!(await view(id).isVisible())) await link(id).click()
  }
  if (id === "extensions") await page.getByRole("dialog", { name: /技能和 MCP/ }).waitFor()
  else await view(id).waitFor()
}
export async function returnAgentChat(page) {
  const settings = page.locator("[data-settings=back]")
  const back = page.locator("[data-agent-action=return-chat]")
  if (await settings.isVisible()) {
    await settings.click()
    await settings.waitFor({ state: "hidden" })
  }
  if (await back.isVisible()) await back.click()
  await back.waitFor({ state: "hidden" })
  await page.locator(".aw-talk").waitFor({ state: "attached" })
}
export async function startAgentTool(a, tool) {
  const page = a.page
  await page.locator("[data-agent-action=projects]").click()
  await openTestFolder(a)
  await openAgentPage(page, tool)
}
export async function modePage(a, role) {
  const end = Date.now() + 16000
  while (Date.now() < end) {
    for (const page of a.app.context().pages()) {
      if ((await page.evaluate(() => document.documentElement.dataset.mode).catch(() => null)) === role)
        return page
    }
    await new Promise((resolve) => setTimeout(resolve, 60))
  }
  throw Error("页面未就绪 " + role)
}
export async function startDesktop({
  profile,
  executablePath,
  mode = "ide",
  appRoot = process.cwd(),
  project,
  scale = 1,
  display = desktopSize,
  language = "zh-CN",
  report,
  welcome = false,
  fixture = true,
  offlineProbe = false,
  extra = []
} = {}) {
  const dir = path.resolve(report || "out/test")
  const data = path.resolve(profile || path.join(dir, "profile"))
  fs.mkdirSync(dir, { recursive: true })
  // F8 会直接下载。离线用例显式禁用自动发现的硬件工具，只允许全新测试配置。
  if (offlineProbe) {
    fs.mkdirSync(data, { recursive: true })
    const file = path.join(data, "next.sqlite")
    assert(!fs.existsSync(file))
    const { DatabaseSync } = await import("node:sqlite")
    const db = new DatabaseSync(file)
    db.exec("CREATE TABLE settings(k TEXT PRIMARY KEY,v TEXT NOT NULL)")
    db.prepare("INSERT INTO settings VALUES(?,?)").run("tools", JSON.stringify({ jlink: "" }))
    db.close()
  }
  const local = path.resolve("runtime/electron.exe")
  const env = { ...process.env, AMBAI_NEXT_TEST_HOME: data }
  delete env.ELECTRON_RUN_AS_NODE
  const errors = []
  const start = performance.now()
  const app = await _electron.launch({
    executablePath: executablePath || (fs.existsSync(local) ? local : createRequire(import.meta.url)("electron")),
    args: [
      "--force-device-scale-factor=" + scale,
      "--disable-background-timer-throttling",
      ...(welcome ? [] : ["--skip-account-welcome"]),
      ...(fixture ? ["--test-dual-target"] : []),
      ...(language === "zh-CN" ? ["--ui-zh"] : []),
      ...extra,
      ...(executablePath ? [] : [appRoot]),
      ...(mode === "ide" ? ["--ide"] : []),
      ...(project ? ["--project", project] : [])
    ],
    cwd: process.cwd(),
    env,
    timeout: 22000
  })
  app.process().stderr.on("data", (d) => {
    const m = String(d)
    if (!/DevTools listening|Debugger attached/.test(m))
      fs.appendFileSync(path.join(dir, "main.stderr.log"), m)
  })
  const page = await app.firstWindow({ timeout: 14000 })
  app.context().on("page", (next) => {
    if (next === page) return
    next.on("pageerror", (e) => {
      errors.push(e.message)
      console.error("PAGEERROR", String(e.stack || e).slice(0, 350))
    })
  })
  page.on("pageerror", (e) => {
    errors.push(e.message)
    console.error("PAGEERROR", String(e.stack || e).slice(0, 350))
  })
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") console.log("render", m.text().slice(0, 320))
  })
  page.setDefaultTimeout(9000)
  await app.evaluate(({ BrowserWindow }, size) => {
    const w = BrowserWindow.getAllWindows()[0]
    if (size) w.setContentSize(...size)
    w.showInactive()
  }, display)
  const screenshot = async (name) => {
    const out = path.join(dir, name + ".png")
    await page.screenshot({ path: out, animations: "disabled" })
    return out
  }
  const done = async () => {
    try {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.destroy()))
    } catch {}
    await app.close().catch(() => {})
  }
  const describe = async () =>
    console.log((await page.locator("body").innerText()).replace(/[\r\n]+/g, " ").slice(0, 1250))
  const ready = async () => {
    if (mode === "agent" && !project) {
      await page.locator(".agent-workbench .ac-compose textarea").waitFor({ timeout: 18000 })
      await page.evaluate(() => document.fonts.ready)
      return Math.round(performance.now() - start)
    }
    await page.waitForFunction(
      () =>
        (document.querySelector(".filebar .selected") &&
          document.querySelector(".monaco-editor .view-line")?.textContent?.trim()) ||
        document.querySelector("[role=dialog], .warningbar"),
      null,
      { timeout: 18000 }
    )
    await page
      .waitForFunction(
        () =>
          document.querySelector(
            ".monaco-editor .view-line .mtk1 ~ span, .monaco-editor .folding, [role=dialog], .warningbar"
          ) || document.querySelectorAll(".view-line span[class^=mtk]").length > 60,
        null,
        { timeout: 2400 }
      )
      .catch(() => {})
    await page.evaluate(() => document.fonts.ready)
    return Math.round(performance.now() - start)
  }
  return { app, page, ready, errors, dir, data, screenshot, done, describe }
}
if (process.argv[1] && path.basename(process.argv[1]) === "desktop.mjs") {
  const [report, project, w, h, scale] = process.argv.slice(2)
  const a = await startDesktop({
    report,
    project,
    display: w ? [+w, +h] : undefined,
    scale: scale ? +scale : 1
  })
  try {
    console.log("start ms", await a.ready())
  } finally {
    await a.describe()
    console.log("screenshot", await a.screenshot("startup"))
    await a.done()
  }
}
