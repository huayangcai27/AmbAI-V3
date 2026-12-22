import fs from "node:fs"
import path from "node:path"
import assert from "node:assert/strict"
import { startDesktop, modePage, openAgentPage, returnAgentChat } from "./desktop.mjs"
const dir = path.resolve(process.argv[2] || "out/test/projects")
fs.mkdirSync(dir, { recursive: true })
const base = fs.mkdtempSync(path.join(dir, "session-"))
const profile = path.join(base, "profile"),
  archive = path.join(base, "backup")
fs.mkdirSync(archive)
const projects = ["A", "B", "C"].map((tag) => {
  const dst = path.join(base, tag, "同名工程")
  fs.mkdirSync(dst, { recursive: true })
  for (const file of fs.readdirSync(path.resolve("samples/DualTarget"), { withFileTypes: true })) {
    if (file.isFile())
      fs.copyFileSync(
        path.resolve("samples/DualTarget", file.name),
        path.join(dst, file.name),
        fs.constants.COPYFILE_EXCL
      )
  }
  assert.ok(fs.existsSync(path.join(dst, "main.c")))
  return path.join(dst, "CMakePresets.json")
})
const a = await startDesktop({ report: dir, project: projects[0], profile })
const p = a.page
const key = (k) => p.keyboard.press(k)
let agent
const button = (name) => agent.getByRole("button", { name, exact: true }).first()
const wait = (s, t) => agent.locator(s).filter({ hasText: t }).first().waitFor({ timeout: 20000 })
const action = (name) => agent.locator("[data-agent-action=" + name + "]").click()
const capture = (name) => agent.screenshot({ path: path.join(dir, name + ".png"), animations: "disabled" })
const tool = async (id) => {
  await openAgentPage(agent, id)
  await agent.locator("[data-tool-panel=" + id + "]").waitFor()
}
const menu = async (name, item) => {
  await p
    .locator(".menubar .menu > button")
    .filter({ hasText: new RegExp("^" + name + "$") })
    .click()
  await p.locator("[role=menu] button").filter({ hasText: item }).first().click()
}
const results = []
const pass = (text) => {
  results.push(text)
  console.log("PASS", text)
}
const blueprint = async () => {
  await tool("blueprint")
  await agent.getByLabel("MCU内容").waitFor()
}
const focus = () =>
  p
    .locator(".editor-host .view-lines")
    .first()
    .click({ position: { x: 10, y: 8 } })
const loaded = async (project) => {
  await p.waitForFunction((s) => document.title.includes(s), path.dirname(project))
  await p.locator(".editor-host .view-lines").first().waitFor()
}
const projectRow = (project) => agent.locator(".pm-project").filter({
  has: agent.locator(".aw-row").and(agent.getByTitle(path.dirname(project)))
})
const conversationIndex = async (name) => {
  await agent.getByRole("menuitem", {name:/^查看/}).click()
  await agent.getByRole("menuitem", {name, exact:true}).click()
}
const pick = async (project) => {
  await action("projects")
  await agent.locator(".pm-picker .pm-open").click()
  await agent.locator(".aw-projects").getByRole("button", { name: "打开工程", exact: true }).click()
  await agent.locator(".aw-projects").waitFor({ state: "hidden" })
  await projectRow(project).and(agent.locator(".selected")).locator(".aw-row:enabled").waitFor()
  // 本组验证独立项目草稿，选择项目默认进入专属 A宝，显式切到普通项目对话。
  await action("new")
  await agent.locator("[data-agent-action=project-assistant]").waitFor()
}
try {
  await a.ready()
  await loaded(projects[0])
  await a.app.evaluate(
    ({ dialog }, [a, b, folder, backup]) => {
      const queue = [a, b, a, folder]
      dialog.showOpenDialog = async (_host, o) => {
        if (o.title === "打开工程") return { canceled: false, filePaths: [queue.shift()] }
        if (o.title.startsWith("选择本地 SVN 备份")) return { canceled: false, filePaths: [backup] }
        throw Error("Unexpected prompt " + o.title)
      }
    },
    [projects[0], projects[1], path.dirname(projects[2]), archive]
  )
  await p.locator("[data-action=agent]").click()
  agent = await modePage(a, "agent")
  agent.setDefaultTimeout(15000)
  const draft = agent.locator(".ac-compose textarea")
  await pick(projects[0])
  await blueprint()
  await agent.getByLabel("确认MCU").check()
  await agent.getByLabel("通信与波特率内容").fill("38400 · 8N1")
  await agent.getByLabel("通信与波特率来源").fill("台架样例 A")
  await agent.getByLabel("确认通信与波特率").check()
  await button("保存到当前目标").click()
  await wait(".tool-blueprint [role=status]", "已保存")
  await returnAgentChat(agent)
  await blueprint()
  assert.ok(await agent.getByLabel("确认通信与波特率").isChecked())
  await capture("blueprint")
  await agent.getByLabel("通信与波特率来源").fill("待核对")
  assert.ok(!(await agent.getByLabel("确认通信与波特率").isChecked()))
  await returnAgentChat(agent)
  await action("ide")
  await p.getByLabel("查找", { exact: true }).fill("PERIOD")
  await key("Enter")
  await focus()
  assert.doesNotMatch(
    await p.locator(".filebar").innerText(),
    /\*/,
    "Enter in toolbar search left a dirty file"
  )
  await key("F9")
  await p.locator(".monaco-editor .bp").first().waitFor()
  await key("Control+j")
  await draft.fill("只属于 A 的本地草稿")
  await agent.locator('input[aria-label="选择附件"]').setInputFiles([
    { name: "A.log", mimeType: "text/plain", buffer: Buffer.from("工程 A 的私有示例") }
  ])
  const attachment = agent.locator('.ac-chip[title="A.log"]')
  await attachment.waitFor()
  assert.doesNotMatch(await p.locator(".filebar").innerText(), /\*/, "Breakpoint and task changed source")
  await tool("versions")
  await wait(".svn-body", "纳入文件")
  await agent.getByLabel("本地版本说明").fill("仅属于工程 A")
  await button("保存本地版本").click()
  await wait(".svn-foot", "本地 r1 已保存")
  await button("备份历史…").click()
  await wait(".svn-foot", "已备份至 r1")
  assert.equal(fs.readdirSync(archive).length, 1)
  const saved = path.join(archive, fs.readdirSync(archive)[0])
  assert.deepEqual(fs.readdirSync(saved).sort(), ["backup.json", "history.svndump"])
  pass("A · blueprint facts, re-confirmation, local SVN r1 and dump")
  await pick(projects[1])
  assert.ok((await p.title()).includes(path.dirname(projects[0])))
  assert.equal(await draft.inputValue(), "", "A 的草稿不得带到 B")
  assert.equal(await attachment.count(), 0, "A 的附件不得带到 B")
  await draft.fill("只属于 B 的本地草稿")
  await tool("versions")
  await wait(".svn-log", "保存首个本地版本")
  await blueprint()
  assert.equal(await agent.getByLabel("通信与波特率内容").inputValue(), "")
  assert.ok(!(await agent.getByLabel("确认MCU").isChecked()))
  await capture("other-project")
  await agent.getByRole("button", { name: "在 IDE 中打开", exact: true }).click()
  await loaded(projects[1])
  assert.equal(await p.getByLabel("查找", { exact: true }).inputValue(), "")
  assert.equal(await p.locator(".history-select option").count(), 1)
  assert.equal(await p.locator(".monaco-editor .bp").count(), 0)
  pass("B · same name and same target, no history, search terms, blueprint or AI leakage")
  await menu("文件", "打开工程")
  await loaded(projects[0])
  await p.locator(".monaco-editor .bp").first().waitFor()
  assert.equal(await p.locator(".history-select option").nth(1).textContent(), "PERIOD")
  await p.locator("[data-action=agent]").click()
  await returnAgentChat(agent)
  assert.equal(await draft.inputValue(), "只属于 B 的本地草稿")
  await conversationIndex("项目会话管理")
  assert.equal(await agent.locator(".ah-hero p").getAttribute("title"),path.dirname(projects[1]))
  await agent.locator("[data-assistant-ask]").click()
  assert.equal(await draft.inputValue(), "只属于 B 的本地草稿")
  assert.equal(await attachment.count(), 0)
  await projectRow(projects[0]).locator(".aw-row").click()
  await projectRow(projects[0]).and(agent.locator(".selected")).locator(".aw-row:enabled").waitFor()
  await action("new")
  await agent.locator("[data-agent-action=project-assistant]").waitFor()
  await tool("versions")
  await wait(".svn-log", "仅属于工程 A")
  await returnAgentChat(agent)
  assert.equal(await draft.inputValue(), "只属于 A 的本地草稿")
  await attachment.waitFor()
  await conversationIndex("项目会话管理")
  assert.equal(await agent.locator(".ah-hero p").getAttribute("title"),path.dirname(projects[0]))
  await conversationIndex("全局会话管理")
  await returnAgentChat(agent)
  assert.equal(await draft.inputValue(), "只属于 A 的本地草稿")
  await attachment.waitFor()
  assert.equal(await agent.locator("[data-agent-task]").count(), 0)
  await blueprint()
  assert.equal(await agent.getByLabel("通信与波特率来源").inputValue(), "台架样例 A")
  assert.ok(await agent.getByLabel("确认MCU").isChecked())
  await returnAgentChat(agent)
  pass("back to A · confirmed facts, local revisions, terms and task restored")
  // 同名工程之间查看管理页、快速切出只读页和归档，不能改变原对话或串用工具记录。
  const rootB = path.dirname(projects[1])
  const rowB = projectRow(projects[1])
  const manageB = async () => {
    await rowB.locator(".aw-row").dblclick()
    await agent.locator("[data-page=standard] .cp-ident").waitFor()
    assert.equal((await agent.locator(".cp-ident").getAttribute("title")).split("\n")[0],rootB)
  }
  await manageB()
  await openAgentPage(agent,"hardware")
  await openAgentPage(agent,"simulation")
  await button("运行模拟").click()
  await button("归入项目").click()
  const destination=agent.getByLabel("目标项目")
  const keyB=await destination.locator("option").filter({hasText:rootB}).getAttribute("value")
  await destination.selectOption(keyB)
  await button("确认归入").click()
  await agent.getByText(/已归入 .*的测试验证/).waitFor()
  await openAgentPage(agent,"toolRecords")
  await agent.locator("main summary").filter({hasText:"模拟通过"}).waitFor()
  await returnAgentChat(agent)
  assert.equal(await draft.inputValue(), "只属于 A 的本地草稿")
  await attachment.waitFor()
  await openAgentPage(agent,"toolRecords")
  await agent.getByText("尚未归入记录",{exact:true}).waitFor()
  await returnAgentChat(agent)
  pass("A → B · explicit archive and original chat restoration")
  const target = async (backend) => {
    await action("projects")
    await agent.locator(".pm-picker .pm-open").click()
    await agent.locator("[data-agent-target=" + backend + "]").first().click()
    await agent.locator(".aw-projects").waitFor({ state: "hidden" })
  }
  await target("AC6")
  assert.equal(await draft.inputValue(), "")
  assert.equal(await attachment.count(), 0)
  assert.match(await p.locator(".targettool option:checked").innerText(), /GCC/)
  await draft.fill("A 的 AC6 草稿")
  await target("GCC")
  assert.equal(await draft.inputValue(), "只属于 A 的本地草稿")
  await attachment.waitFor()
  await target("AC6")
  assert.equal(await draft.inputValue(), "A 的 AC6 草稿")
  assert.equal(await attachment.count(), 0)
  assert.equal(await agent.locator("[data-agent-task]").count(), 0)
  pass("A · unsent drafts and attachments are scoped to the target without changing the IDE")
  await action("projects")
  await agent.locator(".aw-empty-option").click()
  await agent.locator(".aw-projects").waitFor({ state: "hidden" })
  assert.equal(await draft.inputValue(), "")
  await draft.fill("首次选择工程时尚未输入完的需求")
  await action("projects")
  await agent.locator(".pm-picker .pm-open").click()
  await agent.locator(".aw-projects").getByRole("button", { name: "打开文件夹", exact: true }).click()
  await agent.locator("[data-agent-target=GCC]").first().click()
  await agent.locator(".aw-projects").waitFor({ state: "hidden" })
  assert.equal(await draft.inputValue(), "首次选择工程时尚未输入完的需求")
  await target("AC6")
  assert.equal(await draft.inputValue(), "")
  await target("GCC")
  assert.equal(await draft.inputValue(), "首次选择工程时尚未输入完的需求")
  pass("C · initial draft follows an explicit first project and target selection exactly once")
  assert.deepEqual(a.errors, [])
  fs.writeFileSync(
    path.join(dir, "projects-report.json"),
    JSON.stringify({ time: new Date().toISOString(), results, pass: true }, null, 2)
  )
} catch (e) {
  if (agent) {
    console.log("Agent", await agent.locator("[role=alert],.svn-foot,.aw-projects").allTextContents())
    await capture("agent-error").catch(() => {})
  }
  console.log(
    (await p.locator(".warningbar,.dialog-main,footer,.svn-foot").allInnerTexts()).join(" ").slice(-620)
  )
  await a.screenshot("error")
  throw e
} finally {
  await a.done()
}
