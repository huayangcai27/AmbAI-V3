// 不继承桌面 Codex 的查找路径或登录状态。只运行内置二进制的版本与登录状态查询。
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { startDesktop } from "./desktop.mjs"

const dir = path.resolve(process.argv[2] || "out/test/bundled-cli")
fs.mkdirSync(dir, { recursive: true })
const bundled = path.resolve("runtime/tools/codex/bin/codex.exe")
assert.ok(fs.lstatSync(bundled).isFile(), "缺少内置 Codex CLI")
assert.equal(path.relative(bundled, fs.realpathSync.native(bundled)), "", "内置 CLI 不能链接到包外")
const windows = process.env.SystemRoot || "C:\\Windows"
const systemPath = [path.join(windows, "System32"), windows].join(path.delimiter)
for (const key of Object.keys(process.env)) {
  if (/^(?:PATH$|(?:CODEX|OPENAI|CHATGPT|AZURE_OPENAI)(?:_|$))/i.test(key)) delete process.env[key]
}
process.env.PATH = systemPath
for (const folder of systemPath.split(path.delimiter)) {
  assert.ok(!/codex|windowsapps/i.test(folder))
  assert.ok(!fs.existsSync(path.join(folder, "codex.exe")), "测试 PATH 仍能找到 Codex")
}

function mkdir(parent, name) {
  const folder = path.join(parent, name)
  fs.mkdirSync(folder, { recursive: true })
  return folder
}

async function verifyDesktop(profile) {
  process.env.CODEX_HOME = mkdir(profile, "codex-home")
  assert.deepEqual(fs.readdirSync(process.env.CODEX_HOME), [])
  const desktop = await startDesktop({
    mode: "agent",
    language: "en",
    profile,
    report: dir,
    display: [1920, 1080]
  })
  try {
    await desktop.ready()
    const { page } = desktop
    const env = await desktop.app.evaluate(() => ({ path: process.env.PATH, home: process.env.CODEX_HOME }))
    assert.equal(env.home, process.env.CODEX_HOME)
    assert.ok(env.path && !/codex|windowsapps/i.test(env.path))
    assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight]), [1920, 1080])
    const host = await page.evaluate(() => window.ambai.call("host", {}, ""))
    assert.equal(path.resolve(host.data), profile)
    assert.ok(path.isAbsolute(host.tools.codex))
    assert.equal(path.relative(bundled, host.tools.codex), "", "实际工具路径与期望来源不一致")
    assert.equal(fs.realpathSync.native(host.tools.codex), fs.realpathSync.native(bundled))
    const catalog = await page.evaluate(() => window.ambai.call("agentCatalog", {}, ""))
    assert.equal(catalog.bundled, true)
    assert.equal(catalog.company, true)
    assert.equal(catalog.available, false)
    assert.equal(catalog.account, undefined)
    assert.deepEqual(catalog.models, [])
    assert.equal(catalog.defaultModel, undefined)
    const open = page.locator("[data-account=open]")
    await open.getByText("登录", { exact: true }).waitFor()
    assert.deepEqual(
      await page.evaluate(async () => (await window.ambai.call("agentIndex", {}, "")).tasks),
      []
    )
    await desktop.screenshot("bundled")
    await open.click()
    await page.locator("[data-account=manage]").click()
    const welcome = page.locator("[data-account=welcome]")
    await welcome.getByRole("button", { name: "内网账号登录", exact: true }).waitFor()
    await welcome.getByRole("button", { name: "外网自定义API登录", exact: true }).waitFor()
    await desktop.screenshot("bundled-login")
    await welcome.locator("[data-account=skip]").click()
    await welcome.waitFor({ state: "hidden" })
    assert.deepEqual(desktop.errors, [])
    assert.ok(!fs.existsSync(path.join(process.env.CODEX_HOME, "auth.json")))
    console.log("PASS 无外部 PATH，内置 CLI 可用，未登录时模型为空，双登录入口可以跳过")
  } catch (e) {
    await desktop.screenshot("bundled-error").catch(() => {})
    throw e
  } finally {
    await desktop.done()
  }
}

function checkBinary(profile) {
  const home = mkdir(profile, "empty-user")
  const temp = mkdir(home, "tmp")
  const env = {
    SystemRoot: windows,
    WINDIR: windows,
    PATH: systemPath,
    PATHEXT: ".EXE;.COM;.BAT;.CMD",
    USERPROFILE: home,
    HOME: home,
    TEMP: temp,
    TMP: temp,
    APPDATA: mkdir(home, "Roaming"),
    LOCALAPPDATA: mkdir(home, "Local"),
    CODEX_HOME: mkdir(home, ".codex")
  }
  assert.deepEqual(fs.readdirSync(env.CODEX_HOME), [])
  const run = (args) => {
    const attempt = spawnSync(bundled, args, {
      cwd: home,
      env,
      encoding: "utf8",
      windowsHide: true,
      timeout: 15000,
      stdio: ["ignore", "pipe", "pipe"]
    })
    if (attempt.error) throw attempt.error
    return { status: attempt.status, output: attempt.stdout + "\n" + attempt.stderr }
  }
  const version = run(["--version"])
  assert.equal(version.status, 0)
  const tag = version.output.match(/\bcodex(?:-cli)?\s+v?(\d+\.\d+\.\d+[\w.+-]*)/i)?.[1]
  assert.ok(tag, "未取得可识别的 CLI 版本")
  // 指定空目录的文件凭据存储，避免查询操作系统里已有的登录凭据。绝不回显原始登录输出。
  const login = run(["-c", 'cli_auth_credentials_store="file"', "login", "status"])
  assert.equal(login.status, 1, "空用户应返回未登录状态")
  assert.ok(/not logged in|未登录/i.test(login.output), "未取得明确的未登录提示")
  assert.ok(!fs.existsSync(path.join(env.CODEX_HOME, "auth.json")))
  console.log("PASS 内置 CLI", tag, "· 空用户未登录")
  return tag
}

const profile = fs.mkdtempSync(path.join(dir, "bundled-"))
await verifyDesktop(profile)
const version = checkBinary(profile)

fs.writeFileSync(
  path.join(dir, "bundled-cli-report.json"),
  JSON.stringify(
    {
      time: new Date().toISOString(),
      version,
      loggedIn: false,
      modelRequests: 0,
      display: [1920, 1080],
      bundled: true,
      signedOutModels: 0,
      pass: true
    },
    null,
    2
  )
)
