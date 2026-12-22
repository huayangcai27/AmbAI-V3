import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { startDesktop } from "./desktop.mjs"

// 仅创建隔离的工程声明，不编译、不打开调试服务。
const report = path.resolve("out/test/staged-environment")
fs.mkdirSync(report, {recursive:true})
const profile = fs.mkdtempSync(path.join(report,"profile-"))
const folder = path.join(profile,"Synthetic")
fs.mkdirSync(folder)
const pack = "TestVendor.STM32_DFP.99.88.77"
fs.writeFileSync(path.join(folder,"Board.uvprojx"), `<Project><Targets><Target>
  <TargetName>Board</TargetName><pCCUsed>5060960::V5.06 update 7 (build 960)::ARMCC</pCCUsed>
  <TargetOption><TargetCommonOption><Device>STM32F401CC</Device><PackID>${pack}</PackID>
  </TargetCommonOption></TargetOption></Target></Targets></Project>`)
const a = await startDesktop({mode:"agent",fixture:false,profile,report,welcome:true})
const p = a.page
try {
  await a.ready()
  const input = {
    id:randomUUID(), model:"Demo", description:"Test", board:"", code:"1234", origin:"blank", files:[],
    roles:"app", chip:"AT32F423RCT7", boot:"0", gap:"0", app:"V100", chain:"AC5", periodic:true, crc:false
  }
  const create = data => p.evaluate(data=>window.ambai.call("projectCreate",data,""),data)
  await assert.rejects(create({...input,stamp:"0".repeat(64)}),/内置模板不能使用外部器件描述/)
  const plan = await create(input)
  assert.match(plan.pack,/AT32F423_DFP/)
  assert.doesNotMatch(plan.issues.join(" "),/UVSOCK|4823/)
  await a.app.evaluate(({dialog},profile) => {
    dialog.showOpenDialog = async () => ({canceled:false,filePaths:[profile]})
  },profile)
  const created = await create({...input,digest:plan.digest})
  assert.ok(fs.existsSync(created.entry))
  assert.deepEqual(created.issues,plan.issues)
  await a.app.evaluate(({dialog},folder) => {
    dialog.showOpenDialog = async () => ({canceled:false,filePaths:[folder]})
  },folder)
  await p.locator('[data-onboarding="project"]').click()
  await p.locator(".pm-open").click()
  await p.getByRole("button",{name:"打开文件夹",exact:true}).click()
  const notice = p.locator("[data-project-dependencies]")
  await notice.waitFor()
  assert.match(await notice.innerText(),/STM32F401CC/)
  await notice.getByText("平台与依赖").click()
  const detail = p.locator('[data-page="platform"]')
  await detail.locator(".eng-warning").filter({hasText:pack}).waitFor()
  assert.doesNotMatch(await detail.innerText(),/AT32F423|UVSOCK|4823/)
  await detail.getByText("重新核对",{exact:true}).click()
  await detail.locator(".eng-warning").filter({hasText:pack}).waitFor()
  await a.screenshot("dependencies")
  assert.deepEqual(a.errors,[])
  console.log("PASS 本机新建预检、STM32 工程自动检查、指定版本缺失、依赖页复核")
} catch(e) {
  await a.describe()
  throw e
} finally { await a.done() }
