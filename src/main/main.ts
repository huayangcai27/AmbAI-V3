import { installRuntime, TaskRuntime, currentRuntime } from "./coreRuntime"
import { taskCenter } from "./taskCenter"
import { app, safeStorage, Menu, dialog, ipcMain, clipboard, type BaseWindow, type WebContents } from "electron"
import path from "node:path"
import fs from "node:fs"
import { z } from "zod"
import { Store } from "./store"
import { recordEvent } from "./support"
import {DiskView} from "./settings"
let diskView:DiskView|undefined
import { uiUrl, registerUI } from "./desktop"
import { setUiEnglish, inChinese } from "./dialogText"
import { ensure } from "./files"
import { Worker, detect } from "./tools"
import type { Mode, Handoff } from "../shared/agent"
import { sameProject } from "../shared/agent"
import type { Project } from "../shared/types"
import { createWorkspace, type Workspace } from "./workspace"
import { initialTarget } from "./product"
import {desktopSettings,type Layout} from "./windowPreferences"
import { Surfaces } from "./surfaces"
import { reserve, withWorkspace } from "./workspaceLocks"
import { Inbox } from "./inbox"
import { AgentService } from "./agentService"
import { capture, listWindows, listKeilWindows } from "./screenCapture"
import { KeilDriverClient } from "./keilDriver"
import { requestConfirm, setConfirmHandler } from "./permissions"

const base = app.getAppPath()
const args = process.argv.slice(1)
const testHome = process.env.AMBAI_NEXT_TEST_HOME
// 安装版位于 versions/<构建>/resources/app，数据跨升级保留。开发版沿用原目录。
const installed = app.isPackaged && fs.existsSync(path.join(base, "distribution.json"))
const data = ensure(testHome ? path.resolve(testHome) :
  installed ? path.resolve(base, "../../../../data") : path.join(base, "local-data"))
app.setName("AmbAI Next P4 目标选项版")
app.setPath("userData", ensure(path.join(data, "electron")))
app.setPath("sessionData", ensure(path.join(data, "session")))
app.setPath("crashDumps", ensure(path.join(data, "crashes")))
app.setAppLogsPath(ensure(path.join(data, "logs")))
app.setAppUserModelId("local.ambai.next.p4.target")
if (!app.requestSingleInstanceLock()) {
  app.exit(0)
}
// 本机可选的图标目录只含 PNG，未导入时继续使用内置 SVG。运行期不需要 MDK。
function loadLocalIcons() {
  const local=path.join(data,"icons","uv5")
  const folder = installed||fs.existsSync(local) ? local : path.join(base, "runtime", "icons", "uv5")
  if (!fs.existsSync(folder)) return
  const images: Record<string, string> = {}
  for (const item of fs.readdirSync(folder, { withFileTypes: true })) {
    if (!item.isFile() || !/^[a-z][a-zA-Z0-9]*\.png$/.test(item.name)) continue
    let image:Buffer
    try{image=fs.readFileSync(path.join(folder,item.name))}
    catch{console.warn("无法读取本地图标",item.name);continue}
    if (
      image.length < 24 ||
      image.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
      image.readUInt32BE(16) !== 16 ||
      ![15, 16].includes(image.readUInt32BE(20))
    ) {
      console.warn("无法识别本地图标", item.name)
      continue
    }
    images[item.name.slice(0, -4)] = "data:image/png;base64," + image.toString("base64")
  }
  return Object.keys(images).length ? images : undefined
}
const localIcons = loadLocalIcons()
const launcher=installed&&!testHome ? path.resolve(data,"../AmbAI.exe") : undefined // 不向系统注册临时测试程序。
let resume=false

const sample = path.join(data, "examples", "DualTarget")
const testFixture = !!testHome && args.includes("--test-dual-target")
let inbox:Inbox
let store: Store, worker: Worker, windows: Surfaces, agent: AgentService
let keil: KeilDriverClient
// 单窗口（阶段 4）：不再有 IDE 角色与窗口切换；pending/handed 仅用于把外部打开的工程移交给当前 Agent 窗口。
const pending = new Map<Mode, Handoff | { entry: string }>(),
  handed = new Map<Mode, Handoff>()
const entryArg = (argv: string[]) => {
  const flag = argv.indexOf("--project")
  const file =
    flag >= 0
      ? argv[flag + 1]
      : argv.find((a) => !a.startsWith("-") && /\.(?:uvprojx?|ambaiproj)$/i.test(a))
  return file && !file.startsWith("--") ? path.resolve(file) : undefined
}
const initialEntry = entryArg(args)
function agentPage() {
  return windows?.pages.get("agent")
}
function refreshRecords() {
  for (const ws of windows.pages.values()) ws.send("records")
}
function sync(_files: string[]) {
  refreshRecords()
}
function mount(role: Mode, wc: WebContents, parent: () => BaseWindow) {
  return createWorkspace(
    role,
    wc,
    parent,
    store,
    worker,
    sample,
    testFixture,
    localIcons,
    undefined,
    {
      remember: (p) => agent.remember(p),
      known: (entry) => agent.index().projects.some((p) => p.entry === entry),
      target: (p) => agent.target(p),
      async protect(p) {
        // IDE 已移除：不再检查编辑器草稿，只核对本机恢复区是否有待处理改动。
        if (p.targets.some((t) => store.recover({ ...p, active: t.id }).length))
          throw Error("工程还有待恢复的草稿，请核对后再还原。")
      },
      refresh: () => refreshRecords(),
      checkTools() {
        for (const page of windows.pages.values()) page.idle()
        if (agent.active()) throw Error("请先等待 Agent 任务结束再切换工具。")
      },
      onTools() {
        agent.toolsChanged()
        // 工具路径变更后使 Keil sidecar 按新配置重启（下次请求懒启动）。
        keil?.reset()
        for (const page of windows.pages.values()) {
          page.send("tools")
        }
      },
      keil,
      libraryUpdated(view) {
        try{
          if(view){inbox.library(view);inbox.success(undefined,"library")}
          else inbox.failure(undefined,"library")
          inbox.save()
          agentPage()?.send("inbox")
        }catch{agentPage()?.send("inbox","无法保存公共资源变更记录。")}
      }
    }
  )
}
// 单窗口（阶段 4）：关闭前只核对 Agent 是否有任务在跑；没有 IDE 窗口可移交。
async function closeWindow(win: BaseWindow, _entire=false) {
  if (agent.active() || agentPage()?.state().active) {
    const answer = await dialog.showMessageBox(win, {
      type: "question",
      title: "关闭 Agent",
      message: "Agent 仍有任务在运行",
      detail: "后台继续会保留进度和窗口。停止后会保留已写入的改动与记录，设备操作必须先在任务中结束。",
      buttons: ["后台继续", "停止并关闭", "取消"],
      defaultId: 2,
      cancelId: 2,
      noLink: true
    })
    if (answer.response === 2) return
    if (answer.response === 0) {
      win.minimize()
      return
    }
    const page = agentPage()
    if (page?.state().active) {
      await page.dispatch("cancel", {}, "")
      if (page.state().active) {
        page.send("error", "正在停止手动工具，请核对结果后再关闭。")
        return
      }
    }
    await agent.stopAll()
  }
  windows.exit()
}
const guarded = new Set([
  "delivery",
  "fieldChange",
  "projectCreate",
  "deviceCatalog",
  "schematic",
  "materials",
  "projectDocs",
  "projectRulesSave",
  "permissionRulesSave",
  "copyCreate",
  "productStage",
  "migrationApply",
  "copyRecover",
  "build",
  "keilBuild",
  "keilFlash",
  "keilDebugSnapshot",
  "keilDebugControl",
  "keilPlanRun",
  "checkpointRollback",
  "download",
  "debugReplay",
  "debug",
  "replay",
  "bench",
  "simulation",
  "configure",
  "keilOptimize",
  "save",
  "create",
  "svnSave",
  "svnTeamApply",
  "svnRestore",
  "svnImport",
  "svnPublish",
  "svnBackup",
  "svnConfigure"
])
async function command(page: Workspace, op: string, raw: any, token: string) {
  const role = page.role,
    p = page.current(),
    parent = windows.parent(role)
  switch (op) {
    case "surface":
      return {
        role, detached: windows.detached, resume,
        welcome: role === "agent" && windows.first === "agent" &&
          !(testHome && args.includes("--skip-account-welcome")) && await agent.showWelcome()
      }
    case "handoff": {
      const request = pending.get(role)
      if (!request) return null
      pending.delete(role)
      handed.delete(role)
      if(role==="agent" && !request.entry && "tool" in request && request.tool==="wizard")return request
      // 从资源管理器再次启动只有文件路径，按这次读取的产品身份恢复 IDE 目标。
      const fresh = await worker.run<Project>("inspect", { entry: request.entry })
      const next: Handoff = "uid" in request ? request : {
        entry: fresh.entry,
        root: fresh.root,
        uid: fresh.uid,
        target: initialTarget(fresh, store.get("target/" + store.key(fresh), ""), testFixture && fresh.entry === sample)
      }
      if (!sameProject(next, fresh) || (next.target && !fresh.targets.some((t) => t.id === next.target)))
        throw Error("原工程或目标已变化，请核对后重新打开。")
      handed.set(role, next)
      return next
    }
    case "openHandoff": {
      const value = handed.get(role)
      if (!value || !sameProject(value, raw) || value.target !== raw.target)
        throw Error("移交的工程已过期。")
      handed.delete(role)
      return page.openHandoff(value)
    }
    case "dirtyFiles":
      throw Error("IDE 已移除，草稿状态不再上报。")
    case "window":
      if (raw.kind === "min") parent.minimize()
      if (raw.kind === "max") parent.isMaximized() ? parent.unmaximize() : parent.maximize()
      if (raw.kind === "quit") parent.close()
      if (raw.kind === "exit") windows.requestExit()
      return
    case "close":
      page.idle()
      if (agent.active() || agentPage()?.state().active) return closeWindow(parent)
      return windows.exit()
  }
  if (op.startsWith("agent") || op === "knowledge") {
    if (role !== "agent") throw Error("请在 Agent 中使用此功能。")
    if (
      (p?.token || "") !== token &&
      !["agentIndex", "agentTask", "agentAction", "agentAttachments"].includes(op)
    )
      throw Error("请核对当前工程与目标。")
    if (op === "knowledge" && p && raw.action === "export")
      return withWorkspace(p, () => agent.command(p, op, raw))
    if(op==="agentRuntime")return taskCenter(parent,p,raw,agent,keil)
    if(op==="agentWindows")return listWindows()
    if(op==="agentSnapshot")return capture(parent,raw,"window")
    if(op==="agentCapture")return capture(parent,raw,"region")
    if(op==="agentEditCapture")return capture(parent,raw,"edit",{original:id=>agent.editableCapture(id)})
    if(op==="agentKeilWindows")return listKeilWindows(worker.tools.uv4)
    if(op==="agentKeilSnapshot")return capture(parent,raw,"keil",{uv4:()=>worker.tools.uv4})
    if(op==="agentDesktop")return desktopSettings(store,app,launcher,raw,enabled=>windows.enableTray(enabled))
    if(op==="agentIdeStyle"){
      const {language}=z.strictObject({language:z.enum(["en","zh-CN"]).optional()}).parse(raw)
      if(language){
        store.set("uiLanguage",language)
        setUiEnglish(language==="en")
      }
      return store.get("uiLanguage","en")
    }
    if(op==="agentSpace"){
      diskView??=new DiskView(store,base)
      return diskView.run(raw,agent.index(),()=>agent.active()||[...windows.pages.values()].some(w=>w.state().debug||w.state().active))
    }
    if(op==="agentInbox") {
      const busy=[...windows.pages.values()].some(w=>w.state().debug||w.state().active)
      return inbox.command(raw,agent.index(),p,busy,(title,project)=>agent.inboxTask(title,project))
    }
    if(op==="agentPopout"){
      const {id}=z.strictObject({id:z.uuid()}).parse(raw)
      await agent.conversation(id,{action:"read"})
      return windows.popout(id)
    }
    if (op === "agentOpenTask") return page.openHandoff(agent.taskProject(raw.id))
    return agent.command(p, op, raw)
  }
  if (
    role === "agent" &&
    [
      "download",
      "debug",
      "control",
      "save",
      "journal",
      "create",
      "configure",
      "keilOptimize",
      "downloadReady",
      "probeList",
      "debugReplay",
      "buildKey",
      "build",
      "newProject",
      "theme"
    ].includes(op)
  )
    throw Error("当前版本已移除 IDE 工作区，原 IDE 分发操作不再可用。")
  if (!p || !guarded.has(op)) return page.dispatch(op, raw, token)
  if (token !== p.token) throw Error("当前工程已切换，请重新操作。")
  const release = await reserve(p)
  try {
    return await page.dispatch(op, raw, token)
  } finally {
    if (op === "build" || op === "keilBuild" || op === "replay" || op === "bench" || op === "simulation") refreshRecords()
    await release()
  }
}
app.on("second-instance", (_event, argv) => {
  if (!windows) return
  const entry = entryArg(argv.slice(1))
  if (!windows.main.isVisible()) windows.reveal()
  if (!entry) return windows.reveal()
  pending.set("agent", { entry })
  void windows.show("agent").then(() => {
    if (pending.has("agent")) agentPage()?.send("handoff")
  })
})
app
  .whenReady()
  .then(() => {
    registerUI(base)
    Menu.setApplicationMenu(null)
    store = new Store(data)
    const core=new TaskRuntime(store,path.join(base,"out","ambai-core.exe"),safeStorage)
    installRuntime(core)
    void core.client.connect().catch(()=>{})
    inbox = new Inbox(store)
    recordEvent(store,"应用","启动","正常")
    app.on("render-process-gone",(_event,_wc,details)=>{
      if(details.reason!=="clean-exit")recordEvent(store,"应用",details.reason==="oom"?"窗口内存不足":"窗口异常退出","异常")
    })
    app.on("web-contents-created",(_event,wc)=>wc.on("unresponsive",()=>recordEvent(store,"应用","窗口无响应","异常")))
    setUiEnglish(
      store.get<string>("uiLanguage", testHome && args.includes("--ui-zh") ? "zh-CN" : "en") === "en"
    )
    worker = new Worker(base, { ...detect(base), ...store.get("tools", {}) })
    keil = new KeilDriverClient({
      base,
      resolvePython: () => worker.tools.python,
      resolveUv4: () => worker.tools.uv4
    })
    // §6.2：统一确认处理器。构建/写入/烧录/恢复等需确认动作都经 permissions.decide 进入此处。
    setConfirmHandler(async (request) => {
      const details = (request.details ?? {}) as Record<string, unknown>
      const lines = [
        details.summary ? String(details.summary) : request.reason,
        details.summary && request.reason.startsWith("项目规则文件无效") ? request.reason : "",
        typeof details.details === "string" ? details.details : "",
        details.project ? "工程：" + String(details.project) : "",
        details.target ? "目标：" + String(details.target) : "",
        details.tool ? "工具：" + String(details.tool) : "",
        request.checkErase ? "请核对 Keil 下载设置。仅在已确认按扇区擦除或不擦除时选择允许。全片擦除请单独确认，无法判断请取消。" : "",
        request.taskGrant ? (request.checkErase ? "当前任务允许重复烧录新固件和调试。" : "当前任务允许连续调试，涉及下载时另行授权。") +
          "包含设置断点、运行和复位，仅限当前目标与所示连接。无法识别同一探针后换板，确认实物与探针匹配，换板前先停止任务。" : "",
        `${request.action} · 风险 ${request.risk} · 档位 ${request.effectiveMode}` +
          (request.requireCheckpoint ? " · 写前创建检查点" : "") +
          (request.irreversible ? " · 不可逆" : "")
      ].filter(Boolean)
      const parent = windows?.parent("agent") ?? windows?.parent("ide")
      if (!parent) return false
      const answer = await dialog.showMessageBox(parent, {
        type: request.irreversible || request.checkErase ? "warning" : "question",
        title: "确认操作",
        message: lines[0],
        detail: lines.slice(1).join("\n\n"),
        buttons: ["取消", request.taskGrant || request.checkErase ? "本次允许" : "确认",
          ...(request.taskGrant ? ["当前任务允许"] : []), ...(request.checkErase ? ["全片擦除…"] : [])],
        defaultId: 0,
        cancelId: 0,
        noLink: true
      })
      if (request.taskGrant && answer.response === 2) return "task" as const
      if (request.checkErase && answer.response === (request.taskGrant ? 3 : 2)) return "erase" as const
      return answer.response === 1
    })
    if (testFixture && !fs.existsSync(sample)) {
      // 在中文 Windows 路径逐文件创建。示例不带开发机的构建产物和本地配置。
      const temp = fs.mkdtempSync(path.join(ensure(path.dirname(sample)), "example-"))
      for (const file of [
        "CMakeLists.txt",
        "CMakePresets.json",
        "Demo.ambaiproj",
        "demo.ld",
        "demo.sct",
        "Demo.uvprojx",
        "main.c"
      ]) {
        fs.copyFileSync(
          path.join(base, "samples", "DualTarget", file),
          path.join(temp, file),
          fs.constants.COPYFILE_EXCL
        )
      }
      fs.renameSync(temp, sample)
    }
    agent = new AgentService({
      base,
      currentProject: () => agentPage()?.current(),
      store,
      worker,
      // 单窗口后不再有 IDE 草稿；写入前的核对由检查点与磁盘校验负责。
      dirty: async () => [],
      sync,
      refreshRecords(p) {
        if(p)try{inbox.records(p);inbox.save()}catch{agentPage()?.send("inbox","验证记录未能同步到收件箱。")}
        refreshRecords()
      },
      notify: (id) => {
        agentPage()?.send("agent", id)
        windows?.notifyConversations(id)
      },
      modelChanged: () => agentPage()?.send("tools"),
      keil,
      async trust(p, summary) {
        return requestConfirm({
          action: "project.build",
          risk: "project_write",
          irreversible: false,
          reason: "信任此目标的构建命令并运行软件验证？",
          effectiveMode: "ask",
          requireCheckpoint: false,
          details: {
            summary: "信任此目标的构建命令并运行软件验证？",
            details: [
              p.root,
              summary,
              "构建可能执行项目中的脚本。这次授权仅绑定已列出的目标和当前配置，不含连接实物。"
            ].join("\n\n")
          }
        })
      }
    })
    ipcMain.handle("next:command", async (event, op, raw, token) => {
      const id=windows.conversationId(event.sender)
      if(id){
        if(event.senderFrame!==event.sender.mainFrame || event.senderFrame.url!==uiUrl)
          throw Error("拒绝外部页面请求")
        if(op==="surface")return {role:"agent",detached:true,conversation:id}
        if(op==="conversation")return inChinese(()=>agent.conversation(id,raw))
        throw Error("独立会话无法执行该操作。")
      }
      const page = [...windows.pages.values()].find((w) => w.wc === event.sender)
      if (
        !page ||
        event.senderFrame !== page.wc.mainFrame ||
        event.senderFrame.url !== uiUrl ||
        typeof op !== "string"
      )
        throw Error("拒绝外部页面请求")
      if(op==="clipboard"){
        if(raw?.action==="read")return clipboard.readText()
        if(raw?.action!=="write"||typeof raw?.text!=="string"||raw.text.length>1000000)throw Error("复制内容过长或无效。")
        clipboard.writeText(raw.text); return
      }
      const source=page.current()
      const bound=source&&source.token===token?source:undefined
      // 收件箱跟随实际工程事件。记录失败不能把已完成的构建、测试等操作误报为失败。
      const capture=(record:()=>void)=>{
        try{record();inbox.save();agentPage()?.send("inbox")}
        catch{agentPage()?.send("inbox","收件箱更新失败，请检查本机存储。")}
      }
      if(bound&&op==="build"&&["build","rebuild"].includes(raw?.action))capture(()=>inbox.signal(bound,"编译"))
      if(bound&&(op==="svnPreview"||op==="svnPublish"||op==="delivery")){
        let due=0
        capture(()=>{due=inbox.signal(bound,"正式归档")})
        if(due&&!(await requestConfirm({
          action:"release.publish",risk:"release",irreversible:false,
          reason:"录入前提醒",effectiveMode:"ask",requireCheckpoint:false,
          details:{summary:"收件箱有 "+due+" 项约定在归档前核对的事项。",details:"可先返回收件箱处理。继续后仍需通过原有发布检查。"}
        })))throw Error("已暂停，归档前提醒已回到收件箱。")
      }
      const execute = () => command(page, op, raw, token)
      try{
        const result=await (page.role === "agent" ? inChinese(execute) : execute())
        const project=page.current()
        if(project&&["open","agentOpenTask","manageProject","handoff"].includes(op)&&result)capture(()=>{
          inbox.signal(project,"打开项目");inbox.records(project);inbox.materials(project)
        })
        if(bound&&op==="standard"&&result)capture(()=>inbox.scan(bound,result as import("../shared/product").StandardReport))
        if(bound&&op==="materials"&&Array.isArray(result))capture(()=>inbox.materials(bound))
        if(bound&&["debug","download"].includes(op))capture(()=>inbox.signal(bound,"连接设备"))
        if(op==="library"&&result)capture(()=>{
          inbox.library(result as import("../shared/sharedResources").Library)
          if(raw.action==="sync")inbox.success(undefined,"library")
        })
        if(op==="svnPublish"&&bound)capture(()=>inbox.success(bound,"svnPublish"))
        if(bound&&op==="bench"&&(result as import("../shared/types").Report)?.cases?.some(c=>c.rx))capture(()=>inbox.signal(bound,"连接设备"))
        return result
      }catch(error){
        const action=new Map([
          ["build","构建"],["debug","调试"],["download","下载"],["replay","软件回放"],
          ["agentSupport","反馈"],["agentSend","会话"],["svnSave","版本管理"],["svnPublish","版本管理"]
        ]).get(op)
        if(["library","svnPublish"].includes(op))capture(()=>inbox.failure(op==="library"?undefined:bound,op))
        if(action||guarded.has(op))recordEvent(store,"Agent",action||"工程","未完成")
        throw error
      }finally{
        if(bound&&["build","bench","replay","simulation"].includes(op))capture(()=>inbox.records(bound))
      }
    })
    resume=store.get("desktop.resume",true)&&!initialEntry
    const layout=resume?store.get<Layout|undefined>("desktop.layout",undefined):undefined
    windows = new Surfaces(
      "agent",
      {
        mount,
        save:position=>store.set("desktop.layout",store.get("desktop.resume",true)?position:null),
        close: async (win,entire) => {
          try {
            await closeWindow(win,entire)
          } catch (e) {
            dialog.showErrorBox("AmbAI", String(e))
          }
        },
        async onDestroy() {
          await Promise.all([...windows.pages.values()].map((page) => page.dispose()))
          await agent.shutdown()
          keil?.dispose()
        }
      },
      !!testHome,layout
    )
    if(store.get("desktop.tray",false)){
      try{windows.enableTray(true)}
      catch{
        store.set("desktop.tray",false)
        dialog.showErrorBox("AmbAI","无法创建托盘图标，已恢复正常关窗。")
      }
    }
    // 通过文件启动时，把工程路径移交给 Agent 窗口打开。
    if (initialEntry) {
      pending.set("agent", { entry: initialEntry })
      void windows.show("agent").then(() => {
        if (pending.has("agent")) agentPage()?.send("handoff")
      })
    }
  })
  .catch((e) => {
    dialog.showErrorBox("AmbAI", String(e))
    app.exit(1)
  })
app.on("will-quit", () => {if(store){currentRuntime().client.close();store.close()}})
