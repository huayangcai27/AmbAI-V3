import fs from "node:fs"
import path from "node:path"
import assert from "node:assert/strict"
import { desktopSize, startDesktop } from "./desktop.mjs"
const extended = process.argv.includes("--extra-sizes")
const dir = path.resolve(process.argv.slice(2).find(a => !a.startsWith("--")) || "out/test/layout")
const output = { time: new Date().toISOString(), runs: [], commands: [], toolbars: [], compact: [] }
for (const scale of extended ? [1, 1.25, 1.5] : [1]) {
  const a = await startDesktop({
    report: dir,
    profile: path.join(dir, "profile-" + scale + "-" + Date.now()),
    scale
  })
  const p = a.page
  try {
    const ms = await a.ready()
    for (const size of extended ? [desktopSize, [2560, 1392], [1440, 900]] : [desktopSize]) {
      const display = size.map((v) => Math.round(v / scale))
      await a.app.evaluate(({ BrowserWindow }, xy) => BrowserWindow.getAllWindows()[0].setContentSize(...xy), display)
      await p.waitForFunction(
        ([w, h]) => Math.abs(innerHeight - h) <= 2 && Math.abs(innerWidth - w) <= 2,
        display,
        { timeout: 6000 }
      )
      // Electron 先变更 viewport，Dockview 与 Monaco 在其后独立完成布局。
      await p.waitForFunction(
        () => {
          const output = document.querySelector(".console").getBoundingClientRect()
          const source = document.querySelector(".editor-host").getBoundingClientRect()
          const text = document.querySelector(".editor-host .monaco-editor").getBoundingClientRect()
          return (
            Math.abs(output.width - innerWidth) < 5 &&
            Math.abs(output.bottom - document.querySelector("footer").getBoundingClientRect().top) < 4 &&
            Math.abs(source.right - innerWidth) < 5 &&
            Math.abs(source.width - text.width) < 5 &&
            Math.abs(source.height - text.height) < 5
          )
        },
        null,
        { timeout: 8000 }
      )
      const state = await p.evaluate(() => {
        function measure(el) {
          const { x, y, width, height } = el.getBoundingClientRect()
          return { x, y, width, height, extra: el.scrollWidth - el.clientWidth }
        }
        return {
          scale: devicePixelRatio,
          width: innerWidth,
          height: innerHeight,
          menu: measure(document.querySelector(".menubar")),
          bars: [...document.querySelectorAll(".toolbar")].map(measure),
          footer: measure(document.querySelector("footer")),
          editor: measure(document.querySelector(".editor-host")),
          tree: measure(document.querySelector(".root-tree")),
          output: measure(document.querySelector(".console")),
          whole: document.body.scrollWidth - innerWidth
        }
      })
      const label = size.join("x") + "-" + scale
      await a.screenshot(label)
      output.runs.push({ label, ms, ...state })
      console.log(
        label,
        "DPR",
        state.scale,
        state.width,
        state.height,
        "editor",
        state.editor.width,
        state.editor.height,
        "overflow",
        state.bars.map((x) => x.extra),
        state.footer.extra
      )
      assert.ok(Math.abs(state.scale - scale) < 0.02)
      assert.equal(state.whole, 0)
      assert.equal(state.bars.length, 2)
      assert.ok(state.bars.every((b) => b.extra === 0))
      assert.ok(state.footer.extra === 0 && state.footer.y + state.footer.height <= state.height + 1)
      assert.ok(state.editor.width > 500 && state.editor.height > 120)
      assert.ok(Math.abs(state.editor.x - 243) < 5, "project width changed on resize: " + state.editor.x)
      assert.ok(state.output.height < 205, "output pane expanded on resize: " + state.output.height)
      assert.ok(Math.abs(state.editor.width + state.editor.x - state.width) < 5)
      assert.ok(state.output.height > 75)
      assert.ok(state.tree.width > 130)
      const menus = p.locator(".menubar .menu > button")
      assert.equal(await menus.count(), 10)
      const switcher = await p.locator(".ide-mode").boundingBox()
      const help = await menus.last().boundingBox()
      assert.ok(switcher.x >= help.x + help.width && switcher.x + switcher.width <= state.width + 1)
      assert.ok(switcher.height <= state.menu.height)
      const scan = !output.commands.length
      if (scan)
        output.toolbars = await p.locator(".toolbar").evaluateAll((bs) =>
          bs.map((b) =>
            [...b.querySelectorAll("button,select,input")].map((n) => ({
              id: n.dataset.action,
              label: n.getAttribute("aria-label"),
              tip: n.title,
              disabled: n.disabled
            }))
          )
        )
      for (const menu of await menus.all()) {
        const name = await menu.getAttribute("aria-label")
        assert.ok(
          ["文件", "编辑", "视图", "工程", "烧录", "调试", "外设", "工具", "窗口", "帮助"].includes(
            name
          ),
          name
        )
        await menu.click()
        const box = p.locator("[role=menu]")
        await box.waitFor()
        const bounds = await box.boundingBox()
        assert.ok(
          bounds.x >= 0 &&
            bounds.x + bounds.width <= state.width + 1 &&
            bounds.y + bounds.height <= state.height + 1,
          name + " overflow"
        )
        const commands = await box.locator("button").evaluateAll((bs) =>
          bs.map((b) => ({
            id: b.dataset.command,
            label: b.querySelector("span")?.innerText,
            key: b.querySelector("kbd")?.innerText,
            disabled: b.disabled,
            reason: b.disabled ? b.title : ""
          }))
        )
        if (scan) output.commands.push({ name, commands })
        for (const cmd of commands) {
          assert.ok(
            /[\u4e00-\u9fff]/.test(cmd.label) || /^[0-9]+\s/.test(cmd.label) || cmd.label === "main.c" ||
              (name === "帮助" && cmd.id === "language" && cmd.label === "English"),
            name + " / " + cmd.label
          )
          if (cmd.disabled) assert.ok(/[\u4e00-\u9fff]/.test(cmd.reason), cmd.label + " / " + cmd.reason)
        }
        if (name === "视图") {
          assert.ok(commands.some((c) => c.label === "构建输出"))
          assert.ok(commands.every((c) => /[\u4e00-\u9fff]/.test(c.label)))
          if (scan) await a.screenshot("view-cn")
        }
        await p.keyboard.press("Escape")
        await box.waitFor({ state: "detached" })
      }
      assert.equal(await p.locator(".menubar").getByText(/git|svn/i).count(), 0)
      await p.mouse.move(425, 208)
    }
    if (scale === 1) {
      const rect = () => p.locator(".editor-host").boundingBox()
      const initial = await rect()
      const divider = await p.evaluate(() => {
        for (let x = 230; x < 250; x++) {
          const node = document.elementFromPoint(x, 260)
          if (node && /(col|ew)-resize/.test(getComputedStyle(node).cursor)) return x
        }
      })
      assert.ok(divider, "project divider not found")
      await p.mouse.move(divider, 260)
      await p.mouse.down()
      await p.mouse.move(divider + 48, 260, { steps: 10 })
      await p.mouse.up()
      await p.waitForFunction(
        (old) => document.querySelector(".editor-host").getBoundingClientRect().x > old + 30,
        initial.x
      )
      const dragged = await rect()
      if (extended) await a.app.evaluate(({ BrowserWindow },size) => BrowserWindow.getAllWindows()[0].setContentSize(...size),desktopSize)
      await p.waitForFunction(() => document.querySelector(".editor-host").getBoundingClientRect().width > 1480)
      const resized = await rect()
      assert.ok(Math.abs(resized.x - dragged.x) < 3)
      output.splitter = { initial: initial.x, dragged: dragged.x, resized: resized.x }
      console.log("PASS custom splitter", output.splitter)
    }
    for (const [w, h] of extended ? [[1024, 680], [1440, 900]] : []) {
      await a.app.evaluate(
        ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size),
        [w, h]
      )
      await p.waitForFunction(
        ([w, h]) => Math.abs(innerWidth - w) <= 2 && Math.abs(innerHeight - h) <= 2,
        [w, h]
      )
      await p.waitForFunction(
        () =>
          Math.abs(
            document.querySelector(".console").getBoundingClientRect().bottom -
              document.querySelector("footer").getBoundingClientRect().top
          ) < 4
      )
      const compact = await p.evaluate(() => {
        const rect = (selector) => {
          const el = document.querySelector(selector)
          const { x, y, width, height } = el.getBoundingClientRect()
          return { x, y, width, height, overflow: el.scrollWidth - el.clientWidth }
        }
        return {
          size: [innerWidth, innerHeight],
          dpr: devicePixelRatio,
          menu: rect(".menubar"),
          top: rect(".toolbar"),
          second: rect(".toolbar:last-child"),
          footer: rect("footer"),
          editor: rect(".editor-host"),
          output: rect(".console")
        }
      })
      output.compact.push(compact)
      assert.ok([compact.menu, compact.top, compact.second, compact.footer].every((r) => r.overflow <= 1))
      assert.ok(compact.editor.width >= 480 && compact.editor.height > 200)
      await p.locator(".toolbar [data-action=project] + .tool-more").click()
      const box = await p.locator(".tool-choices").boundingBox()
      assert.ok(box.x >= 0 && box.x + box.width <= w + 2 && box.y + box.height <= h)
      await p.keyboard.press("Escape")
      await p.locator(".tool-choices").waitFor({ state: "detached" })
      await p.keyboard.press("Alt+v")
      await p.locator("[data-command=memory4]").waitFor()
      const bounds = await p.locator("[role=menu]").boundingBox()
      assert.ok(bounds.y + bounds.height <= h + 1)
      await a.screenshot("compact-" + w + "-" + scale)
      await p.keyboard.press("Escape")
      console.log(
        "PASS client",
        w,
        h,
        scale,
        compact.menu.height,
        compact.top.height,
        compact.second.height,
        compact.footer.height
      )
    }
    if (scale === 1) {
      // 用当前自定义布局模拟上个版本的停靠组。回落到默认布局会丢失“构建历史”，必须判失败。
      await p.keyboard.press("Alt+v")
      await p.locator("[data-command=history]").click()
      await p.waitForFunction(() => JSON.parse(localStorage.getItem("next.layout.v1.work"))?.panels?.history)
      const legacy = await p.evaluate(() => JSON.parse(localStorage.getItem("next.layout.v1.work")))
      const groups = (node) => node.type === "leaf" ? [node.data] : node.data.flatMap(groups)
      const group = groups(legacy.grid.root).find((g) => g.views.includes("history"))
      for (const id of ["ai", "vcs"]) {
        legacy.panels[id] = { ...legacy.panels.history, id, contentComponent: id, title: id }
        group.views.push(id)
      }
      group.activeView = "vcs"
      await p.addInitScript((layout) => {
        localStorage.setItem("next.layout.v1.work", JSON.stringify(layout))
        localStorage.setItem("next.pinned.work", JSON.stringify(["tests", "symbols", "resources"]))
      }, legacy)
      await p.reload()
      await a.ready()
      await p.locator(".captext").filter({ hasText: "构建历史" }).waitFor()
      assert.deepEqual(await p.locator(".edge-tabs button").allTextContents(), ["符号浏览"])
      const migrated = await p.evaluate(() => ({
        layout: JSON.parse(localStorage.getItem("next.layout.v1.work")),
        pins: JSON.parse(localStorage.getItem("next.pinned.work"))
      }))
      assert.deepEqual(migrated.pins, ["symbols"])
      assert.deepEqual(Object.keys(migrated.layout.panels).sort(), ["editor", "history", "output", "project"])
      assert.deepEqual(groups(migrated.layout.grid.root).find((g) => g.id === group.id).views, group.views.slice(0, -2))
      assert.equal(await p.locator(".svn,.ai-pane").count(), 0)
      console.log("PASS migrated old IDE layout and auto-hidden tabs without resetting unrelated panels")
    }
    assert.deepEqual(a.errors, [])
  } catch (e) {
    await a.screenshot("layout-error")
    throw e
  } finally {
    fs.writeFileSync(path.join(dir, "layout-report.json"), JSON.stringify(output, null, 2))
    await a.done()
  }
}
console.log(
  "PASS",
  output.runs.length,
  "viewports",
  output.commands.reduce((n, g) => n + g.commands.length, 0),
  "menu entries"
)
