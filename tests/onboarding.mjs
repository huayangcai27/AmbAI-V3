import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import {startDesktop, openTestFolder} from "./desktop.mjs"

const report = path.resolve("out/test/onboarding")
fs.mkdirSync(report,{recursive:true})
const profile = fs.mkdtempSync(path.join(report,"profile-"))
for (const first of [true,false]) {
  const a = await startDesktop({mode:"agent",profile,report,welcome:true})
  const p = a.page
  const guide = p.locator("dialog.ab-guide")
  const next = guide.locator('[data-onboarding="next"]')
  const back = guide.getByRole("button",{name:"上一步"})
  async function step(i) {
    await p.locator('.ab-guide[data-step="'+i+'"]').waitFor()
    assert.ok(await guide.evaluate(el=>el.matches(":modal") && el.scrollWidth<=el.clientWidth && el.contains(document.activeElement)))
    await guide.screenshot({path:path.join(report,"step-"+i+".png"),animations:"disabled"})
  }
  try {
    await a.ready()
    if (first) {
      await step(1)
      await next.click()
      await step(2)
      const name = guide.locator("input").first()
      await name.fill("小林")
      await p.emulateMedia({reducedMotion:"no-preference"})
      const portrait=guide.locator(".ab-portrait")
      await p.waitForFunction(()=>document.querySelector(".ab-guide .ab-portrait")?.style.getPropertyValue("--ab-look"))
      const look=await portrait.evaluate(el=>el.style.getPropertyValue("--ab-look"))
      await p.mouse.move(15,15)
      assert.equal(await portrait.evaluate(el=>el.style.getPropertyValue("--ab-look")),look)
      await p.emulateMedia({reducedMotion:"reduce"})
      await p.waitForFunction(()=>!document.querySelector(".ab-guide .ab-portrait")?.style.getPropertyValue("--ab-look"))
      await p.emulateMedia({reducedMotion:"no-preference"})
      await guide.getByText("嵌入式开发",{exact:true}).click()
      await next.click()
      await guide.getByText("重新检查",{exact:true}).waitFor({timeout:45000})
      await step(3)
      assert.ok(await guide.locator(".ab-report strong").count())
      const delays=await guide.locator(".ab-report>div").evaluateAll(rows=>rows.map(row=>parseFloat(getComputedStyle(row).animationDelay)))
      assert.ok(delays.length>1 && delays[1]>delays[0])
      const report = await guide.locator(".ab-report").innerText()
      assert.match(report,/Keil µVision/)
      assert.match(report,/ARM 编译器/)
      assert.doesNotMatch(report,/AT32|UVSOCK|4823|build 960|DFP/i)
      await back.click()
      assert.equal(await name.inputValue(),"小林")
      await next.click()
      await next.click()
      await step(4)
      await guide.locator('[data-onboarding="login"]').click()
      await p.locator('dialog[data-account="welcome"]').waitFor()
      await p.keyboard.press("Escape")
      await p.locator('dialog[data-account]').waitFor({state:"hidden"})
      await step(4)
      await next.click()
      await step(5)
      await next.click()
      await step(6)
      await next.click()
      await guide.waitFor({state:"hidden"})
    } else {
      const prefs = await p.evaluate(()=>JSON.parse(localStorage.getItem("next.personal.v1")))
      assert.equal(prefs.name,"小林")
      assert.equal(prefs.field,"嵌入式开发")
      assert.equal(await guide.count(),0)
      await p.keyboard.press("Control+Comma")
      await p.locator('[data-settings="general"]').click()
      await p.getByRole("button",{name:"打开欢迎页"}).click()
      await guide.locator('[data-onboarding="project"]').click()
      await openTestFolder(a)
      const tip=p.locator(".ab-first-tip")
      await tip.filter({hasText:"小林"}).waitFor()
      await tip.getByText("不再提示").click()
      assert.equal(await tip.count(),0)
      await p.emulateMedia({reducedMotion:"reduce"})
      for (const choice of ["新建工程","和A宝聊聊","熟练用户跳过"]) {
        await p.keyboard.press("Control+Comma")
        await p.locator('[data-settings="general"]').click()
        await p.getByRole("button",{name:"打开欢迎页"}).click()
        assert.equal(await guide.locator(".ab-portrait").evaluate(el=>getComputedStyle(el).animationName),"none")
        if (choice!=="熟练用户跳过") {
          await next.click()
          await guide.getByText("跳过检查").click()
          await next.click()
          await next.click()
        }
        await guide.getByRole("button",{name:choice,exact:true}).click()
        await guide.waitFor({state:"hidden"})
        if(choice==="新建工程") await p.locator(".cp-wizard").waitFor()
        if(choice==="和A宝聊聊") {
          const chat=p.locator(".aw-talk.ab-chat")
          await chat.locator(".ac-compose textarea").focus()
          const face=chat.locator(".ab-identity .ab-portrait")
          assert.equal(await face.evaluate(el=>el.style.getPropertyValue("--ab-look")),"")
          await p.emulateMedia({reducedMotion:"no-preference"})
          await p.waitForFunction(()=>document.querySelector(".ab-identity .ab-portrait")?.style.getPropertyValue("--ab-look"))
          await p.emulateMedia({reducedMotion:"reduce"})
        }
      }
      assert.equal(await p.evaluate(()=>JSON.parse(localStorage.getItem("next.personal.v1")).guide),"精简引导")
    }
    assert.deepEqual(a.errors,[])
  } catch(e) {
    await a.screenshot("failure")
    throw e
  } finally { await a.done() }
}
console.log("PASS 首启六步、环境检查、回退、取消登录、重启、重看和工程提示")
