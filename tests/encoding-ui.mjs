import fs from "node:fs"
import path from "node:path"
import assert from "node:assert/strict"
import { startDesktop } from "./desktop.mjs"

const report = path.resolve(process.argv[2] || "out/test/encoding-ui")
fs.mkdirSync(report, { recursive: true })
const session = fs.mkdtempSync(path.join(report, "text-"))
const profile = path.join(session, "profile")
const project = path.join(session, "文本测试")
fs.mkdirSync(project)
const rows = [
  { file: "旧编码.txt", kind: "GBK", eol: "CRLF", data: Buffer.from("d6d0cec4", "hex") },
  { file: "新编码.txt", kind: "UTF-8", eol: "LF", data: Buffer.from("中文") },
  { file: "有标记.txt", kind: "UTF-8 BOM", eol: "CRLF", data: Buffer.from("中文") }
]
function expected(row, edited) {
  const nl = Buffer.from(row.eol === "CRLF" ? "\r\n" : "\n")
  return Buffer.concat([
    row.kind === "UTF-8 BOM" ? Buffer.from([239, 187, 191]) : Buffer.alloc(0),
    row.data,
    nl,
    Buffer.from("second"),
    edited ? row.data : Buffer.alloc(0),
    nl,
    Buffer.from("third"),
    nl
  ])
}
for (const row of rows) fs.writeFileSync(path.join(project, row.file), expected(row, false), { flag: "wx" })
const checks = []
const pass = (s) => {
  checks.push(s)
  console.log("PASS", s)
}
let a = await startDesktop({ project, profile, report }),
  p = a.page
const footer = (text) => p.locator("footer").filter({ hasText: text }).waitFor()
const key = (k) => p.keyboard.press(k)
const open = async (file) => {
  await p.locator('.tree .item[title="' + file + '"]').dblclick()
  await p.locator('.filebar .selected[title="' + file + '"]').waitFor()
  await p.locator(".editor-host .view-lines").filter({ hasText: "中文" }).first().waitFor()
}
try {
  for (const row of rows) {
    await open(row.file)
    await footer(row.kind + "　" + row.eol)
    await key("Control+Home")
    await key("ArrowDown")
    await key("End")
    await footer("行 2　列 7")
    await p.keyboard.insertText("中文")
    await key("Control+s")
    await footer("已保存 " + row.file)
    await footer("行 2　列 9")
    assert.deepEqual(fs.readFileSync(path.join(project, row.file)), expected(row, true))
    await key("Control+F2")
    await key("Control+Home")
    await key("F2")
    await footer("行 2　列 1")
    await key("End")
    await footer("行 2　列 9")
    await key("Control+F4")
    await p.locator('.filebar [title="' + row.file + '"]').waitFor({ state: "hidden" })
    await open(row.file)
    await footer("行 2　列 9")
    await footer(row.kind + "　" + row.eol)
    await key("Control+Shift+F2")
    pass(row.kind + " " + row.eol + " 中文输入、保存、书签、重开光标、逐字节核对")
  }
  await open(rows[0].file)
  await footer("行 2　列 9")
  await key("Control+i")
  const input = p.locator(".searchtool input")
  await input.fill("third")
  await key("Enter")
  await footer("行 3　列 6")
  await key("ArrowRight")
  await p.keyboard.insertText("✅")
  await key("Control+s")
  await p.locator(".warningbar").filter({ hasText: "无法编码为 GBK" }).waitFor()
  assert.deepEqual(fs.readFileSync(path.join(project, rows[0].file)), expected(rows[0], true))
  assert.match(await p.locator(".filebar .selected").innerText(), /\*/)
  await a.screenshot("blocked")
  await key("Control+z")
  await p.locator(".filebar .selected").filter({ hasNotText: "*" }).waitFor()
  pass("增量查找与不可表示字符阻止写入，撤销后原件相同")
  await open(rows[1].file)
  await key("Control+Home")
  await key("ArrowDown")
  await key("ArrowRight")
  await footer("行 2　列 2")
  await open(rows[2].file)
  assert.deepEqual(a.errors, [])
  await a.done()
  a = await startDesktop({ profile, report })
  p = a.page
  await a.ready()
  await open(rows[1].file)
  await footer("行 2　列 2")
  await a.screenshot("restored")
  assert.deepEqual(a.errors, [])
  pass("重启后按工程及文件恢复位置")
  fs.writeFileSync(path.join(report, "acceptance.json"), JSON.stringify({ checks }, null, 2))
} catch (e) {
  await a.describe().catch(() => {})
  await a.screenshot("problem").catch(() => {})
  throw e
} finally {
  await a.done()
}
