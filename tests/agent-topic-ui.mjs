import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createHash } from "node:crypto"
import { DatabaseSync } from "node:sqlite"
import { startDesktop } from "./desktop.mjs"
import { buildFakeCli, fakeConversation } from "./agentCli-fixture.mjs"

const roots = process.argv.slice(2).map(root => path.resolve(root))
assert.deepEqual(roots.map(root => path.basename(root)), ["4660", "4545"])
function inventory(root) {
  const hash = createHash("sha256")
  for (const name of fs.readdirSync(root, { recursive:true }).sort()) {
    const file = path.join(root, name)
    const st = fs.lstatSync(file)
    assert.ok(st.isDirectory() || st.isFile())
    hash.update(name)
    if (st.isFile()) hash.update(fs.readFileSync(file))
  }
  return hash.digest("hex")
}
const before = roots.map(inventory)
const report = fs.mkdtempSync(path.resolve("out/test/topic-ui-"))
console.log(report)
const profile = path.join(report, "profile")
fs.mkdirSync(profile)
const exe = buildFakeCli(profile)
const cli = fakeConversation(exe)
const db = new DatabaseSync(path.join(profile, "next.sqlite"))
db.exec("CREATE TABLE settings(k TEXT PRIMARY KEY, v TEXT NOT NULL)")
db.prepare("INSERT INTO settings VALUES(?,?)").run("tools", JSON.stringify({ codex:exe }))
db.close()
const launch = () => startDesktop({ mode:"agent", fixture:false, profile, report, appRoot:process.env.AMBAI_TEST_APP_ROOT })
const desktop = await launch()
const page = desktop.page
const action = name => page.locator("[data-agent-action=" + name + "]").click()
const field = page.getByLabel("输入任务", { exact:true })
const talk=page.locator(".aw-talk")
page.setDefaultTimeout(18000)
try{
  await desktop.ready()
  await action("global-assistant")
  const dispatch=async (topic,title,request,reply,delay=0)=>{
    const reception=cli.decision("dispatch","串口通讯",{topic})
    cli.reply({title,acceptance:"我会核对这个问题。",checks:[]})
    const execution=cli.reply(reply,{delay})
    await field.fill(request)
    await field.press("Enter")
    const input=await reception()
    assert.equal(input.request,request)
    assert.deepEqual(input.topics.map(t=>t.slot),topic?[topic]:[])
    assert.doesNotMatch(JSON.stringify(input.topics),/只核对上行的结果|未补充前的过期回复/)
    const prompt=await execution()
    await talk.locator("[data-dispatch]").getByTitle("查看任务 · "+title,{exact:true}).click()
    return prompt
  }
  await dispatch(0,"检查串口异常","帮我分析串口异常","未补充前的过期回复",35000)
  await page.locator(".ab-supplement").click()
  assert.match(await field.inputValue(),/^补充「串口通讯」：/)
  const supplement=cli.reply("只核对上行的结果")
  await field.press("End")
  await page.keyboard.insertText("只检查上行")
  await field.press("Enter")
  await talk.getByText("只核对上行的结果",{exact:true}).waitFor()
  assert.match(await supplement(),/只检查上行/)
  const follow=await dispatch(1,"复核串口波特率","帮我检查串口波特率","复核后的答案")
  await talk.getByText("复核后的答案",{exact:true}).waitFor()
  assert.match(follow,/只核对上行的结果/)
  const peers=page.locator(".ab-topic-history")
  await peers.locator("summary").click()
  await peers.getByText("检查串口异常",{exact:true}).click()
  await page.locator(".td-desk").getByText("只核对上行的结果",{exact:true}).first().waitFor()
  assert.doesNotMatch(await talk.innerText(),/未补充前的过期回复/)
  assert.equal(await talk.locator("[data-report]").count(),2)
  await desktop.screenshot("topics")
  console.log("PASS supplement, two isolated receipts and peer navigation")
}catch(error){
  await desktop.screenshot("error")
  throw error
}finally{
  await desktop.done()
  assert.deepEqual(roots.map(inventory),before)
}
