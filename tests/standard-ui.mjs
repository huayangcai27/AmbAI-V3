import { createHash, randomUUID } from "node:crypto"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { openAgentPage, returnAgentChat, startDesktop } from "./desktop.mjs"

const base = path.resolve("out/test/standard-ui")
fs.mkdirSync(base, { recursive: true })
const report = fs.mkdtempSync(path.join(base, "session-"))
const profile = path.join(report, "profile")

// 模拟两个同名原生目标。只在本轮新建的目录中测试完整备份。
function fixture(name, conflict = false) {
  const root = path.join(report, name)
  function write(file, content) {
    const full = path.join(root, file)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content, { flag: "wx" })
  }
  const targets = ["App", "Iap"].map((dir, i) => {
    const project = dir + "/project/Board.uvprojx"
    const memory = i ? "0x08000000,0x8000" : "0x08008000,0x38000"
    write(
      dir + "/user/Version.h",
      "#define SOFTWARE_CODE 6123\r\n#define SOFTWARE_VERSION " + (i ? "0x0064" : "0x8065") + "\r\n"
    )
    write(dir + "/user/Main.c", '#include "Version.h"\r\nint main(void) { return 0; }\r\n')
    write(
      project,
      [
        "<Project><Targets><Target><TargetName>Board</TargetName>",
        "<pCCUsed>5060960::V5.06 update 7 (build 960)::ARMCC</pCCUsed>",
        "<TargetOption><TargetCommonOption><Device>AT32F423RCT7</Device>",
        "<Cpu>IROM(" + memory + ")</Cpu><OutputDirectory>../out</OutputDirectory>",
        "<OutputName>Board</OutputName></TargetCommonOption></TargetOption>",
        "<Groups><Group><GroupName>user</GroupName><Files>",
        "<File><FilePath>../user/Main.c</FilePath></File>",
        "</Files></Group></Groups></Target></Targets></Project>"
      ].join("\n")
    )
    return { role: dir.toLowerCase(), project, target: "Board" }
  })
  write(
    "Board.ambaiproj",
    JSON.stringify({
      schema_version: 2,
      project_id: randomUUID(),
      name,
      product: { model: "Board", chip: "AT32F423RCT7", description: "隔离验证" },
      firmware_targets: conflict ? [targets[0], targets[0]] : targets
    })
  )
  write(".ambai/build/app/prepare.ps1", "# 本地备份覆盖隐藏目录\r\n")
  fs.mkdirSync(path.join(root, "空目录"))
  return root
}
const valid = fixture("6123_Board_AT32F423RCT7_隔离验证_T1xx")
const invalid = fixture("目标冲突", true)
const cases = [{ root: valid, targets: 2, id: "synthetic" }]
if (process.env.AMBAI_STANDARD_FIXTURES) {
  const dir = path.resolve(process.env.AMBAI_STANDARD_FIXTURES)
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  for (const id of ["3", "4545"]) {
    const candidates = entries.filter((e) => e.isDirectory() && e.name.startsWith(id + "_"))
    assert.equal(candidates.length, 1, "请指定含两个隔离工程的样本目录")
    cases.push({ root: path.join(dir, candidates[0].name), targets: id === "3" ? 2 : 4, id })
  }
}

function inventory(root) {
  const hash = createHash("sha256")
  function visit(file) {
    const stat = fs.lstatSync(file, { bigint: true })
    assert.ok(stat.isDirectory() || stat.isFile(), "测试样本不能含链接或特殊文件")
    hash.update(JSON.stringify([path.relative(root, file), stat.size.toString(), stat.mtimeNs.toString()]))
    if (stat.isFile()) hash.update(fs.readFileSync(file))
    else for (const name of fs.readdirSync(file).sort()) visit(path.join(file, name))
  }
  visit(root)
  return hash.digest("hex")
}
const before = [valid, invalid, ...cases.slice(1).map((x) => x.root)].map((root) => [root, inventory(root)])

const a = await startDesktop({ mode: "agent", fixture: false, welcome: false, profile, report })
const page = a.page
const panel = page.locator("main[data-page]")
const action = (name) => page.locator("[data-agent-action=" + name + "]").click()
const ready = () => panel.locator("[data-standard-ready]").waitFor({ timeout: 20000 })
async function tab(name) {
  await openAgentPage(page, name)
  if (name !== "copies") await ready()
}

async function open(root, count) {
  await action("projects")
  const picker = page.locator(".aw-projects")
  await a.app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async (...args) => {
      if (!args.at(-1).properties.includes("openDirectory")) throw Error("未预期的选择操作")
      return { canceled: false, filePaths: [folder] }
    }
  }, root)
  await picker.locator(".pm-open").click()
  await picker.getByRole("button", { name: "打开文件夹", exact: true }).click()
  if (count) {
    const options = picker.locator("[data-agent-target]")
    // 唯一目标可以直接进入对话，重新展开切换目标区域验证同一组入口。
    await page.waitForFunction(() => !document.querySelector(".aw-projects") || document.querySelector(".aw-projects [data-agent-target]:enabled"))
    if (!(await picker.isVisible())) {
      await action("projects")
      await picker.locator(".pm-open").click()
    }
    await picker.locator("[data-agent-target]:enabled").first().waitFor()
    assert.equal(await options.count(), count)
    const titles = (await options.allInnerTexts()).map((s) => s.split("\n")[0])
    assert.ok(titles.every((s) => !/^(APP|IAP)\s+\1$/i.test(s)), "目标名不能重复角色")
    const keil = (await picker.locator("[data-agent-target=AC5]").allInnerTexts()).map((s) => s.split("\n")[0])
    assert.equal(new Set(keil).size, keil.length, "同名原生目标必须区分 APP 和 IAP")
    await options.first().click()
  }
  await picker.waitFor({ state: "hidden" })
  await page.locator(".pm-project.selected > .aw-row:enabled").dblclick()
  await page.locator("main[data-page=standard]").waitFor()
  await ready()
  assert.equal((await panel.locator(".cp-ident").getAttribute("title")).split("\n")[0], root)
  const entry = (await page.locator(".pm-project.selected > .aw-row").getAttribute("title")).split("\n")[1]
  assert.ok(entry === root || entry.startsWith(root + path.sep), "项目行必须对应当前工程")
  assert.deepEqual(await panel.locator(".cp-tabs [data-page-link]").evaluateAll((buttons) =>
    buttons.map((b) => b.dataset.pageLink)), ["standard", "config", "hardware", "knowledge", "tests", "versions"])
  assert.equal(await page.locator(".aw-tools,.aw-task-rail").count(), 0)
  if (count) {
    const status = panel.locator(".po-firmware-grid")
    await status.waitFor()
    assert.equal(await status.locator("[data-overview-target]").count(), 2)
    assert.equal(await status.locator("[data-standard-role=app]").count(), 1)
    const iap = status.locator("[data-standard-role=iap]")
    assert.match(await iap.innerText(), /引导程序/)
    assert.doesNotMatch(await iap.innerText(), /[VT]\d{3}|版本/)
  }
}

async function capture(name) {
  await page.evaluate(() => document.fonts.ready)
  assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight]), [1920, 1080])
  const overflow = await panel.evaluate((el) =>
    [document.documentElement, el, ...el.querySelectorAll("[data-standard-ready], [data-standard-role]")]
      .filter((e) => e.scrollWidth > e.clientWidth + 1)
      .map((e) => e.className)
  )
  assert.deepEqual(overflow, [], "工程面板横向溢出")
  assert.ok(await page.evaluate(() =>
    document.documentElement.scrollHeight <= innerHeight + 1 && !!document.querySelector(".aw-toolbar .cp-back")
  ), "仅中心页正文应滚动，顶部返回操作必须可见")
  const refresh = panel.locator("[data-standard-refresh]")
  if (await refresh.isVisible()) {
    await refresh.scrollIntoViewIfNeeded()
    const bounds = await refresh.boundingBox()
    assert.ok(bounds && bounds.y >= 0 && bounds.y + bounds.height <= 1080, "刷新按钮必须完整显示")
  }
  await a.screenshot(name)
}

async function backup() {
  await tab("copies")
  await panel.locator("[data-copy-preview]").click()
  await a.app.evaluate(({ dialog }, root) => {
    dialog.showMessageBox = async (...args) => {
      const options = args.at(-1)
      if (options.title !== "备份工程" || !options.detail.includes(root) || options.buttons[1] !== "创建备份")
        throw Error("未预期的确认操作")
      return { response: 1 }
    }
  }, valid)
  await panel.locator("[data-copy-create]").click()
  await panel.locator("[data-copy-verify]").click()
  await panel.locator("[data-copy-verified]").waitFor()
  const files = fs.readdirSync(profile, { recursive: true }).map((f) => path.join(profile, f))
  const copies = files.filter((file) =>
    file.endsWith(path.join("content", ".ambai", "build", "app", "prepare.ps1"))
  )
  assert.equal(copies.length, 1)
  assert.deepEqual(
    fs.readFileSync(copies[0]),
    fs.readFileSync(path.join(valid, ".ambai/build/app/prepare.ps1"))
  )
  assert.ok(fs.statSync(path.resolve(path.dirname(copies[0]), "../../../空目录")).isDirectory())
  await capture("backup-verified")
  await panel.locator("input[name=description]").fill("配置预览")
  await tab("plan")
  await tab("copies")
  assert.equal(await panel.locator("input[name=description]").inputValue(), "配置预览")
  await panel.locator("[data-product-draft]").click()
  await panel.locator("[data-product-stage]").waitFor()
  const doc = JSON.parse(await panel.locator(".ps-draft pre").innerText())
  assert.equal(doc.product.description, "配置预览")
  assert.equal(doc.firmware_targets.length, 2)
  await a.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async (...args) => {
      const options = args.at(-1)
      if (options.title !== "生成工程副本" || options.buttons[1] !== "生成副本")
        throw Error("未预期的确认操作")
      return { response: 1 }
    }
  })
  await panel.locator("[data-product-stage]").click()
  const openStaged = panel.locator("[data-product-open]")
  await openStaged.waitFor({ timeout: 20000 })
  await openStaged.click()
  await page.locator("[data-page=standard]").waitFor()
  await ready()
  await tab("config")
  await panel
    .locator(".ps-profile")
    .getByText(/配置预览/)
    .waitFor()
  assert.equal(await panel.locator("[data-standard-role]").count(), 2)
  assert.equal(await panel.locator("[data-standard-target]").count(), 2)
  const created = (await panel.locator(".cp-ident").getAttribute("title")).split("\n")[0]
  assert.ok(created && created !== valid && created.startsWith(profile + path.sep))
  const entry = (await page.locator(".pm-project.selected > .aw-row").getAttribute("title")).split("\n")[1]
  assert.ok(entry === created || entry.startsWith(created + path.sep))
  const copy = await page.evaluate(() => window.ambai.call("open", { source: "restore" }, ""))
  assert.equal(copy.root, created)
  assert.match(copy.title, /^副本 · /)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(created, "Board.ambaiproj"), "utf8")), doc)
  await tab("copies")
  await panel.getByRole("button", { name: "预览备份范围" }).waitFor()
  assert.equal(await panel.locator("[data-copy-verify]").count(), 0, "同一 UID 的副本不得继承原路径的备份")
  console.log("PASS 创建并重新打开配置副本")
}

try {
  await a.ready()
  assert.equal(await page.locator("[data-agent-action=standard]").count(), 0)
  for (const name of ["resourceCenter", "utilities"]) {
    await openAgentPage(page, name)
    assert.equal(await panel.locator(".cp-tabs").count(), 0)
    await returnAgentChat(page)
  }
  for (const { root, targets, id } of cases) {
    await open(root, targets)
    await panel.locator(".po-record:enabled").first().waitFor()
    assert.deepEqual(await panel.locator(".po-record b").allInnerTexts(), ["项目说明", "Excel 地址表", "原理图", "产品说明书"])
    await panel.getByText("正在核对构建记录…", { exact: true }).first().waitFor({ state: "hidden" })
    await capture(id + "-overview")
    const chains = panel.getByRole("group", { name: "查看工具链" })
    if (targets === 4) {
      const original = await chains.locator('[aria-pressed="true"]').innerText()
      const previous = await panel.locator("[data-overview-target]").first().getAttribute("data-overview-target")
      await chains.locator('[aria-pressed="false"]').first().click()
      assert.notEqual(await panel.locator("[data-overview-target]").first().getAttribute("data-overview-target"), previous)
      await chains.getByRole("button", { name: original, exact: true }).click()
    }
    if (id === "3") {
      const details = panel.locator(".po-details")
      await panel.locator(".po-firmware-card[data-standard-role=app]").click()
      await details.getByRole("button", { name: "查看分区详情" }).click()
      assert.match(await details.locator(".po-flash").innerText(), /0x08008000 – 0x0803FFFF/)
      assert.match(await details.innerText(), /配置待核对/)
      await details.getByRole("button", { name: "关闭详情" }).click()
      await panel.locator(".po-builds").click()
      await details.locator(".aa-index").waitFor()
      await details.getByRole("button", { name: "关闭详情" }).click()
      await panel.locator(".po-attention").click()
      await panel.getByRole("button", { name: "查看全部", exact: true }).click()
      await page.locator("main[data-page=checks]").waitFor()
      await tab("standard")
      await openAgentPage(page, "bench")
      await page.locator("main[data-page=bench]").waitFor()
      await tab("standard")
      await panel.getByRole("button", { name: "重新检查" }).click()
      await ready()
    }
    await tab("config")
    const app = panel.locator("[data-standard-role=app]")
    const iap = panel.locator("[data-standard-role=iap]")
    assert.equal(await app.count(), 1)
    assert.equal(await iap.count(), 1)
    for (const role of [app, iap])
      assert.equal(await role.locator("[data-standard-target]").count(), targets / 2)
    assert.match(await app.innerText(), id === "3" ? /V100/ : /T101/)
    assert.doesNotMatch(await iap.innerText(), /V100|版本待核对/)
    if (id === "4545") {
      assert.match(await app.innerText(), /4545/)
      assert.doesNotMatch(await app.innerText(), /4786/)
    }
    await capture(id + "-config")
    await tab("checks")
    await panel.locator("[data-standard-refresh]").click()
    await ready()
    const checks = await panel.innerText()
    if (id === "3") {
      for (const term of ["4660", "4786", "0x38000", "0x40000"]) assert.ok(checks.includes(term), term)
    }
    if (id === "4545") assert.match(checks, /未找到包含目录 .*DRV[\\/]+inc/i)
    await capture(id + "-checks")
    await tab("plan")
    await panel.getByText(/基础/).first().waitFor()
    await capture(id + "-plan")
    await panel.getByRole("button", { name: "自定义", exact: true }).click()
    await panel.getByText("版本和构建", { exact: true }).click()
    const selected = panel.locator(".ps-choices input:checked")
    assert.equal(await selected.count(), 2)
    await tab("config")
    await tab("plan")
    assert.equal(await selected.count(), 2, "还原视图时保留用户选择")
    if (root === valid) await backup()
    else {
      await tab("copies")
      assert.equal(await panel.locator("[data-copy-verify]").count(), 0, "其他工程不应显示合成工程的备份")
    }
    await returnAgentChat(page)
    console.log("PASS", id, targets, "个构建入口")
  }

  // 同一角色重复声明时保留浏览，不能选中上次工程的目标。
  await open(invalid, 0)
  await tab("config")
  assert.equal(await panel.locator("[data-standard-target]").count(), 0)
  assert.equal(await panel.locator('select[aria-label="项目目标"]').count(), 0)
  assert.equal(await page.evaluate(async () => (await window.ambai.call("open", { source: "restore" }, "")).active), "")
  await tab("checks")
  assert.match(await panel.innerText(), /重复声明/)
  await capture("invalid-manifest")
  assert.deepEqual(a.errors, [])
  console.log("PASS 目标冲突未自动选中，截图目录", report)
} catch (error) {
  await a.screenshot("failure").catch(() => {})
  console.error(report, (await panel.innerText({ timeout: 1000 }).catch(() => "面板未显示")).slice(0, 1400))
  throw error
} finally {
  await a.done()
  for (const [root, digest] of before) assert.equal(inventory(root), digest, "检查或备份修改了工程 " + root)
}
