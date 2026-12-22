import { app, BrowserWindow, screen, Menu, Tray } from "electron"
import type { WebContents } from "electron"
import path from "node:path"
import type { Mode } from "../shared/agent"
import { uiUrl } from "./desktop"
import { fitBounds, type Layout, type Position } from "./windowPreferences"
import type { Workspace } from "./workspace"

type Callbacks = {
  mount: (role: Mode, wc: WebContents, parent: () => BrowserWindow) => Workspace
  close: (window: BrowserWindow, entire: boolean) => Promise<void>
  save: (layout: Layout) => void
  onDestroy: () => Promise<void>
}

/**
 * 单窗口表面（阶段 4 去 IDE 化）：只保留 AmbAI 主窗口（agent）与托盘。
 * 独立会话窗口由 popout 管理；不再有 IDE 视图、角色切换或双窗口停靠。
 */
export class Surfaces {
  readonly main: BrowserWindow
  readonly first: Mode = "agent"
  readonly pages = new Map<Mode, Workspace>()
  private readonly preferences = {
    preload: path.join(app.getAppPath(), "out/preload.cjs"),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    spellcheck: false,
    backgroundThrottling: false
  }
  private readonly area = screen.getPrimaryDisplay().workAreaSize
  private readonly options = {
    show: false,
    width: Math.min(1500, this.area.width),
    height: Math.min(950, this.area.height),
    minWidth: 660,
    minHeight: 480,
    backgroundColor: "#ffffff",
    title: "AmbAI",
    icon: path.join(app.getAppPath(), "out/AmbAI.ico")
  }
  private conversations = new Map<string, BrowserWindow>()
  conversationId(wc: WebContents) {
    for (const [id, win] of this.conversations) if (!win.isDestroyed() && win.webContents === wc) return id
  }
  notifyConversations(message: string) {
    for (const [id, win] of this.conversations)
      if ((!message || message === id) && !win.isDestroyed()) win.webContents.send("next:event", { type: "agent", message: id })
  }
  async popout(id: string) {
    const active = this.conversations.get(id)
    if (active && !active.isDestroyed()) {
      if (active.isMinimized()) active.restore()
      active.focus()
      return
    }
    const win = new BrowserWindow({
      ...this.options,
      webPreferences: this.preferences,
      ...(!this.testing ? { width: Math.min(860, this.area.width), height: Math.min(870, this.area.height) } : {})
    })
    this.conversations.set(id, win)
    win.on("closed", () => this.conversations.delete(id))
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
    win.webContents.on("will-navigate", (e) => e.preventDefault())
    try {
      await win.loadURL(uiUrl)
      if (!win.isDestroyed()) this.testing ? win.showInactive() : win.show()
    } catch (e) {
      if (!win.isDestroyed()) win.destroy()
      throw e
    }
  }
  private tray?: Tray
  private hidden: BrowserWindow[] = []
  private quitting = false
  private prompting = false
  private titles = new Map<Mode, string>()
  constructor(
    _first: Mode,
    private hooks: Callbacks,
    private testing: boolean,
    layout?: Layout
  ) {
    if (testing) Object.assign(this.options, { width: 1920, height: 1080, useContentSize: true })
    app.on("web-contents-created", (_, wc) => {
      wc.on("will-navigate", (event) => event.preventDefault())
      wc.on("will-attach-webview", (event) => event.preventDefault())
    })
    const main = (this.main = new BrowserWindow({ ...this.options, webPreferences: this.preferences }))
    if (layout) this.place(main, layout.main)
    this.bind("agent", main.webContents)
    main.on("close", this.close)
    main.on("session-end", () => this.save())
    app.on("before-quit", (event) => {
      if (this.quitting || main.isDestroyed()) return
      event.preventDefault()
      this.requestExit()
    })
    main.on("closed", () => {
      this.quitting = true
      this.tray?.destroy()
      for (const win of this.conversations.values()) if (!win.isDestroyed()) win.destroy()
      void hooks.onDestroy().finally(() => app.quit())
    })
    main.once("ready-to-show", () => {
      if (layout?.main.maximized || (!layout && !this.testing && this.area.width <= 1600)) main.maximize()
      if (this.testing) main.showInactive()
      else main.show()
    })
    void main.loadURL(uiUrl)
  }
  private bind(role: Mode, wc: WebContents) {
    this.pages.set(
      role,
      this.hooks.mount(role, wc, () => this.main)
    )
    wc.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
    wc.session.setPermissionCheckHandler(() => false)
    wc.on("will-navigate", (e) => e.preventDefault())
    wc.setWindowOpenHandler(() => ({ action: "deny" }))
    wc.on("page-title-updated", (event, title) => {
      event.preventDefault()
      this.titles.set(role, title)
      this.updateTitles()
    })
  }
  private place(win: BrowserWindow, pos: Position) {
    win.setBounds(fitBounds(pos.bounds, screen.getDisplayMatching(pos.bounds).workArea))
  }
  private save(_active: Mode = "agent") {
    const position = (win: BrowserWindow) => ({ bounds: win.getNormalBounds(), maximized: win.isMaximized() })
    this.hooks.save({ first: "agent", active: "agent", main: position(this.main) })
  }
  enableTray(enabled: boolean) {
    if (!enabled) {
      if (!this.main.isVisible()) this.reveal()
      this.tray?.destroy()
      this.tray = undefined
      return
    }
    if (this.tray) return
    const tray = new Tray(this.options.icon)
    try {
      tray.setToolTip("AmbAI")
      tray.on("click", () => this.reveal())
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: "打开 AmbAI", click: () => this.reveal() },
          { type: "separator" },
          { label: "退出 AmbAI", click: () => this.requestExit() }
        ])
      )
      this.tray = tray
    } catch (e) {
      tray.destroy()
      throw e
    }
  }
  reveal() {
    if (this.quitting) return
    const show = (win: BrowserWindow) => {
      if (win.isMinimized()) win.restore()
      if (this.testing) win.showInactive()
      else win.show()
    }
    if (!this.main.isVisible()) {
      show(this.main)
      for (const win of this.hidden) if (!win.isDestroyed()) show(win)
      this.hidden = []
    }
    show(this.main)
    if (!this.testing) this.main.focus()
  }
  requestExit() {
    if (this.quitting || this.prompting) return
    this.reveal()
    this.prompting = true
    void this.hooks.close(this.main, true).finally(() => {
      this.prompting = false
    })
  }
  private close = (event: Electron.Event) => {
    if (this.quitting) return
    event.preventDefault()
    if (this.prompting) return
    this.prompting = true
    if (this.tray && !this.tray.isDestroyed()) {
      this.prompting = false
      this.save()
      if (!this.main.isVisible()) return
      this.hidden = BrowserWindow.getAllWindows().filter((w) => w !== this.main && w.isVisible())
      for (const child of this.hidden) child.hide()
      this.main.hide()
      return
    }
    void this.hooks.close(this.main, false).finally(() => {
      this.prompting = false
    })
  }
  exit(_active?: Mode) {
    this.save()
    this.quitting = true
    this.main.close()
  }
  parent(_role?: Mode) {
    return this.main
  }
  get detached() {
    return false
  }
  get current(): Mode {
    return "agent"
  }
  private updateTitles() {
    if (!this.main.isDestroyed()) this.main.setTitle(this.titles.get("agent") || "AmbAI · 智能助手")
  }
  async show(_role: Mode = "agent", _detached?: boolean) {
    this.updateTitles()
    if (this.main.isMinimized()) this.main.restore()
    if (!this.testing) {
      this.main.show()
      this.main.focus()
    } else this.main.showInactive()
    this.pages.get("agent")?.wc.focus()
    this.pages.get("agent")?.send("surface")
  }
}
