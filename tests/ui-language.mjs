import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { startDesktop } from "./desktop.mjs"

const report = path.resolve("out/test/ui-language")
fs.mkdirSync(report, { recursive: true })
const profile = fs.mkdtempSync(path.join(report, "profile-"))
const launch = () => startDesktop({ report, profile, language: "en" })
const menuNames = ["File", "Edit", "View", "Project", "Flash", "Debug", "Peripherals", "Tools", "SVCS", "Window", "Help"]
async function switchTo(a, lang) {
  const p = a.page
  await p.keyboard.press("Alt+h")
  await p.locator("[data-command=language]").click()
  await p.locator("html[lang=" + lang + "] .menubar").waitFor()
  await a.ready()
}

let a = await launch()
try {
  const p = a.page
  await a.ready()
  assert.equal(await p.locator("html").getAttribute("lang"), "en")
  assert.deepEqual(await p.locator(".menubar .menu>button").allTextContents(), menuNames)
  assert.equal(await p.locator("[data-action=agent]").getAttribute("aria-label"), "Switch to Agent")
  assert.equal(await p.locator("[data-action=detach]").getAttribute("title"), "Open IDE in Separate Window")
  assert.match(await p.locator("[data-action=options]").getAttribute("title"), /Options for Target/)
  await a.screenshot("english")
  for (const menu of await p.locator(".menubar .menu>button").all()) {
    await menu.click()
    const labels = await p.locator(".menubar [data-command]:not([data-command=language]):not([data-command^=recent]):not([data-command^=document]) span").allTextContents()
    assert(labels.length)
    assert.doesNotMatch(labels.join(" "), /[一-龥]/)
    await p.keyboard.press("Escape")
  }
  console.log("PASS English by default, 11 IDE menus and mode controls")
  await p.locator("[data-action=options]").click()
  const tabs = p.locator("[role=dialog] [role=tab]")
  await tabs.first().waitFor()
  assert.deepEqual(await tabs.evaluateAll(bs => bs.map(b => b.getAttribute("aria-label"))),
    ["Device", "Target", "Output", "Listing", "User", "C/C++", "Asm", "Linker", "Debug", "Utilities"])
  for (const [i, tab] of (await tabs.all()).entries()) {
    await tab.click()
    const box = p.getByRole("dialog")
    const lines = (await box.innerText()).split("\n").filter(x => /[一-龥]/.test(x))
    assert.deepEqual(lines, [], "Unexpected Chinese text on tab " + i + ": " + lines.join(", "))
    await a.screenshot("options-" + i)
  }
  await p.keyboard.press("Escape")
  await p.locator("[role=dialog]").waitFor({state:"hidden"})
  console.log("PASS Options for Target, 10 tabs")
  await p.keyboard.press("F7")
  await p.mouse.move(400, 160)
  await p.locator("footer").filter({hasText:"Build complete"}).waitFor({ timeout: 45000 })
  await p.keyboard.press("Control+F5")
  await p.getByLabel("Debugger", {exact:true}).selectOption("renode")
  await p.getByRole("button", {name:"Start Renode"}).click()
  await p.locator("footer").filter({hasText:"Renode · Halted"}).waitFor({timeout:45000})
  await p.keyboard.press("Alt+h")
  assert(await p.locator("[data-command=language]").isDisabled())
  await p.keyboard.press("Escape")
  await p.keyboard.press("Control+F5")
  await p.locator("[data-action=build]").waitFor()
  console.log("PASS English GCC build, Renode and language lock during debugging")
  const target = p.locator(".targettool select")
  await target.selectOption({ label: "Demo · AC6" })
  await p.locator(".targettool option:checked").filter({hasText:"AC6"}).waitFor({state:"attached"})
  await p.locator(".filebar").filter({hasText:"main.c"}).waitFor()
  await p.locator(".editor-host .view-lines").first().click({position:{x:55,y:35}})
  await p.keyboard.press("Control+f")
  await p.locator(".find-widget.visible input[aria-label^=Find], .find-widget.visible textarea[aria-label^=Find]").first().waitFor()
  await p.keyboard.press("Escape")
  await p.keyboard.press("Control+Home")
  await p.keyboard.insertText("/* 保留草稿 */")
  await p.keyboard.press("Alt+h")
  await p.locator("[data-command=language]").click()
  await p.getByRole("dialog").filter({hasText:"Unsaved Changes"}).waitFor()
  await p.keyboard.press("Escape")
  await p.locator(".filebar").filter({hasText:"*"}).waitFor()
  assert.equal(await p.locator("html").getAttribute("lang"), "en")
  await p.keyboard.press("Alt+h")
  await p.locator("[data-command=language]").click()
  await p.getByRole("button", { name:"Discard Changes", exact:true }).click()
  await p.locator("html[lang=zh-CN] .menubar").waitFor()
  await a.ready()
  assert.doesNotMatch(await p.locator(".filebar").innerText(), /\*/)
  assert.equal(await p.locator(".menubar .menu>button").first().textContent(), "文件")
  assert.equal(await p.locator("[data-action=agent]").getAttribute("aria-label"), "切换到 Agent")
  assert.equal(await p.locator("[data-action=detach]").getAttribute("title"), "在独立窗口显示 IDE")
  assert.match(await target.locator("option:checked").innerText(), /AC6/)
  await a.screenshot("chinese")
  console.log("PASS English editor, cancel with unsaved changes, switch to Chinese")
  assert.deepEqual(a.errors, [])
} catch (e) {
  await a.screenshot("error")
  console.log((await a.page.locator("body").innerText()).slice(0,650))
  throw e
} finally {
  await a.done()
}
a = await launch()
try {
  await a.ready()
  assert.equal(await a.page.locator("html").getAttribute("lang"), "zh-CN")
  await switchTo(a, "en")
  assert.match(await a.page.locator(".targettool option:checked").innerText(), /AC6/)
  assert.deepEqual(await a.page.locator(".menubar .menu>button").allTextContents(), menuNames)
  assert.deepEqual(a.errors, [])
  console.log("PASS persisted Chinese and switch back to English")
} finally {
  await a.done()
}
