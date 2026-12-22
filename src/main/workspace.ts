import { freezeDelivery } from "./taskTrace"
import { app, type BaseWindow, type WebContents, dialog, shell } from "electron"
import path from "node:path"
import fs from "node:fs"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import { Store } from "./store"
import { initialTarget, productAction } from "./product"
import { migrationSession } from "./migration"
import { prepareDelivery, review, installPair } from "./productDelivery"
import { changeInput, previewField } from "./fieldChange"
import { environment, platform, checkDependencies } from "./platformCheck"
import { creationDependencies } from "./projectDependencies"
import { publicTools } from "./publicTools"
import { sharedResources } from "./sharedResources"
import { projectDocs } from "./projectDocs"
import { projectMetrics } from "./projectMetrics"
import type { CreationPlan, NewProduct, Diagram } from "../shared/product"
import { readProjectRules, saveProjectRules, readPermissionRules, savePermissionRules } from "./projectRules"
import { uiEnglish, setUiEnglish } from "./dialogText"
import { atomic, ensure, readFile, saveFile, sourcePath, safe, sha } from "./files"
import { listProjectResources, projectResourcePath, readProjectResource } from "./projectResources"
import { Worker, detect, decodeLog } from "./tools"
import { Attachments } from "./attachments"
import { compareMaterials, archiveMaterial, listMaterials, materialRequest, verifyMaterial } from "./materials"
import { Reviews } from "./review"
import { fromTarget, saveBlueprint } from "./blueprint"
import { analyze, traceOptions } from "./trace"
import { buildProduct } from "./productBuild"
import { buildKey, current, currentBuildLog } from "./build"
import { failEnvelope, okEnvelope, type KeilDriverClient } from "./keilDriver"
import { dispatchCore, invalidateBuild, manualTask, selectionChanged } from "./coreRuntime"
import * as checkpointStore from "./checkpoints"
import { decide, ensureAllowed, requestConfirm } from "./permissions"
import type { CheckpointSummary, RollbackResult } from "../shared/checkpoints"
import type { PermissionMode, PermissionPolicyView } from "../shared/permissions"
import { debugCommandPermission } from "../shared/keilDebug"
import { checkedKeilPlan } from "../shared/keilPlan"
import { runKeilPlan } from "./keilPlan"
import { checkedTarget, hardwareAccess } from "./hardwareGrant"
import { isWatch } from "../shared/registers"
import { usingResource } from "./resources"
import { parsePlan, runReport, benchPlans } from "./reports"
import { Versions, revision, digest, archiveOptions } from "./svn"
import { Team, checkoutTeam } from "./svnTeam"
import type {
  AppEvent,
  Blueprint,
  Build,
  Project,
  Report,
  ToolName,
  Tools,
} from "../shared/types"
import type { Mode, Handoff } from "../shared/agent"
import { sameProject } from "../shared/agent"

interface Hooks {
  remember(p: Project): void
  known(entry: string): boolean
  target(p: Project): string
  protect(p: Project): Promise<void>
  refresh(p: Project): void
  checkTools(): void
  onTools(): void
  libraryUpdated?(view?:import("../shared/sharedResources").Library):void
  debugEnded?(): void
  /** Keil 驱动客户端（主进程单例）：构建/烧录/调试统一入口。 */
  keil?: KeilDriverClient
}

// 每个页面持有独立的工程、语言服务、调试会话与操作，中途切换页面不会更改这些引用。
export function createWorkspace(
  role: Mode,
  wc: WebContents,
  parent: () => BaseWindow,
  store: Store,
  worker: Worker,
  sample: string,
  testFixture: boolean,
  localIcons: Record<string, string> | undefined,
  initialEntry: string | undefined,
  hooks: Hooks
) {
  const base = app.getAppPath(),
    data = store.data
  const requireKeil = () => {
    if (!hooks.keil) throw Error("Keil 驱动未接入")
    return hooks.keil
  }
  const permissionMode = (): PermissionMode => {
    const value = store.get<PermissionMode>("permissions.mode", "ask")
    return value === "auto" || value === "full" ? value : "ask"
  }
  // 规则损坏时保留全局设置，写入前逐项确认，与 decide 一致。
  const permissionPolicy = (p: Project): PermissionPolicyView => {
    const rule = readPermissionRules(p)
    const mode = permissionMode()
    const effectiveMode: PermissionMode = rule.invalid ? "ask" : (rule.rules?.mode ?? mode)
    return { mode, effectiveMode, rule }
  }
  // 懒代理：未注入驱动时在真正调用处抛出明确错误，而不是启动时报错。
  const keilPort = () => ({
    build: async (params: Parameters<KeilDriverClient["build"]>[0], signal?: AbortSignal) =>
      requireKeil().build(params, signal),
    flash: async (params: Parameters<KeilDriverClient["flash"]>[0], signal?: AbortSignal) =>
      requireKeil().flash(params, signal)
  })
  let project: Project | undefined,
    firstRestore = true
  // 仅允许显式打开本会话已生成的副本，不接受页面提供的任意磁盘路径。
  const staged = new Set<string>()
  const migrated = new Map<string, Pick<Project, "root" | "uid">>()
  const migrate = migrationSession(store, worker, confirm, async title => {
    const selected = await dialog.showOpenDialog(parent(), { title, properties: ["openDirectory"] })
    if (selected.canceled || !selected.filePaths[0]) throw Error("已取消")
    return selected.filePaths[0]
  }, staged, migrated, keilPort())
  let origin: { key: string; root: string; mode: string } | undefined
  let extraPack:string|undefined
  // 仅在用户已主动同步过的资料库刷新索引。独立于工程锁，不预取正文。
  const libraryRoot=path.join(data,"public-library")
  let libraryNotice=""
  const refreshing = role==="agent" && !process.env.AMBAI_NEXT_TEST_HOME &&
    worker.tools.svn && fs.existsSync(path.join(libraryRoot,"library.json"))
    ? worker.run<import("../shared/sharedResources").Library>("library",{action:"sync",root:libraryRoot,exe:worker.tools.svn})
        .then(view=>hooks.libraryUpdated?.(view))
        .catch(()=>{hooks.libraryUpdated?.();libraryNotice="启动时未能更新公共目录，当前显示上次同步结果。"})
    : undefined
  // 旧示例可能含有用户修改，只从自动恢复和最近使用中排除。
  const recentEntries = () => store.get<string[]>("recent", []).filter((entry) => testFixture || entry !== sample)
  let versions: Versions | undefined
  let task: AbortController | undefined,
    opening = false

  const send = (
    type: AppEvent["type"],
    message = "",
    token = project?.token || "",
    state?: AppEvent["debug"],
    progress?: AppEvent["progress"]
  ) => {
    if (!wc.isDestroyed()) wc.send("next:event", { type, message, token, debug: state, progress })
  }
  const text = z.string().min(1).max(2048)
  const short = z.string().max(2048)
  function idle() {
    if (task || opening) throw Error("请等待当前任务结束或先停止")
  }
  function select(p: Project, target: string, temporary = false) {
    if (target && !p.targets.some((t) => t.id === target)) throw Error("该目标已经失效")
    versions = undefined
    if(project)selectionChanged(project)
    const next = { ...p, active: target, token: randomUUID() }
    if (!temporary) hooks.remember(next)
    project = next
    return next
  }
  async function open(raw: unknown, handoff?: Handoff, temporary = false) {
    idle()
    const a = z
      .object({
        source: z.enum(["drop","file", "folder", "recent", "sample", "restore", "refresh"]),
        entry: text.optional()
      })
      .parse(raw)
    opening = true
    try {
      let entry = handoff?.entry || ""
      if(a.source==="drop"){
        if(role!=="agent"||!a.entry||!path.isAbsolute(a.entry))throw Error("请从资源管理器拖入工程。")
        const allowed=await requestConfirm({action:"project.read",risk:"read_only",irreversible:false,
          reason:"在 AmbAI 中打开这个工程？",effectiveMode:permissionMode(),requireCheckpoint:false,
          details:{summary:"在 AmbAI 中打开这个工程？",details:a.entry}})
        if(!allowed)return null
        entry=fs.realpathSync.native(a.entry)
        if(!fs.statSync(entry).isDirectory()&&!/\.(uvprojx?|ambaiproj)$/i.test(entry))throw Error("请选择工程文件或目录。")
      }
      const recent = recentEntries()
      if (a.source === "sample" && testFixture) entry = sample
      if (a.source === "restore") {
        // 界面语言切换只重载渲染进程，沿用已打开的工程及目标。
        if (!firstRestore) return project || null
        firstRestore = false
        if (!initialEntry && (store.get("closed", false)||!store.get("desktop.resume",true))) return null
        entry = initialEntry || recent[0] || (testFixture ? sample : "")
        if (!entry) return null
      }
      if (a.source === "refresh") entry = project?.entry || ""
      if (
        a.source === "recent" &&
        a.entry &&
        (recent.includes(a.entry) || (role === "agent" && (hooks.known(a.entry) || staged.has(a.entry))))
      )
        entry = a.entry
      if (a.source === "file" || a.source === "folder") {
        const result = await dialog.showOpenDialog(parent(), {
          title: uiEnglish() ? (a.source === "folder" ? "Open Folder" : "Open Project") : "打开工程",
          properties: [a.source === "folder" ? "openDirectory" : "openFile"],
          filters:
            a.source === "folder"
              ? []
              : [
                  {
                    name: "AmbAI · µVision",
                    extensions: ["ambaiproj", "uvprojx", "uvproj"]
                  }
                ]
        })
        if (result.canceled) return null
        entry = result.filePaths[0]
      }
      if (!entry || !fs.existsSync(entry))
        throw Error(
          uiEnglish()
            ? "Project not found" +
                (entry ? " “" + entry + "”" : "") +
                ". Select File > Open Project to choose a project."
            : "找不到工程" + (entry ? " “" + entry + "”" : "") + "。请使用“文件 → 打开工程”重新选择。"
        )
      const p = await worker.run<Project>("inspect", { entry })
      if(a.source==="restore"&&!initialEntry){
        const saved=store.get<Pick<Project,"entry"|"root"|"uid">|null>("desktop.ide",null)
        if(saved&&!sameProject(saved,p))throw Error("上次的 IDE 工程已变化，请重新选择工程。")
      }
      const expected = migrated.get(entry)
      if (expected && (p.uid !== expected.uid || p.root !== expected.root || p.entry !== entry))
        throw Error("迁移副本已被替换，请重新选择工程。")
      // 保留副本的原生目录名，单独标识当前打开的工作区，防止与原件混淆。
      const relative = path.relative(path.join(store.data, "staging"), p.root).split(path.sep)
      if (relative.length === 2 && /^副本-[0-9a-f]{8}$/i.test(relative[0]))
        p.title = (role === "ide" && uiEnglish() ? "Copy" : "副本") + " · " + p.title
      if (handoff) {
        if (!sameProject(handoff, p)) throw Error("工程身份已变化，请从原工程重新打开。")
        firstRestore = false
        return select(p, handoff.target, temporary)
      }
      const stored = role === "ide" ? store.get("target/" + store.key(p), "") : hooks.target(p)
      const app = p.targets.filter(t => p.product?.bindings.some(b => b.role === "app" && b.targetId === t.id))
      const preferred = p.targets.some(t => t.id === stored) ? stored : app.length === 1 ? app[0].id : ""
      return select(p, initialTarget(p, preferred, testFixture && entry === sample))
    } finally {
      opening = false
    }
  }
  async function exclusive<T>(fn: (signal: AbortSignal) => Promise<T>) {
    idle()
    task = new AbortController()
    try {
      return await fn(task.signal)
    } finally {
      task = undefined
    }
  }
  // §6 收口：业务层不再直接弹框，统一复用 permissions.ts 的确认渲染器（main.ts 注册）。
  async function confirm(title: string, message: string, detail: string, action: string) {
    const allowed = await requestConfirm({
      action: "project.admin",
      risk: "project_admin",
      irreversible: false,
      reason: message,
      effectiveMode: permissionMode(),
      requireCheckpoint: false,
      details: { title, summary: message, details: detail, confirmLabel: action, project: project?.title }
    })
    if (!allowed) throw Error("已取消")
  }
  function bpKey(p: Project) {
    return "blueprint/" + store.key(p) + "/" + p.active
  }
  async function dispatch(op: string, raw: any, token: string) {
    function managed<T>(p:Project,fn:(signal:AbortSignal)=>Promise<T>){
      return exclusive(signal=>{
        const hardware=op==="bench"||op==="keilFlash"||op==="keilDebugControl"||op==="keilPlanRun"&&raw?.plan?.action!=="capture"
        const defer=hardware||["keilBuild","checkpointRollback","keilPlanRun"].includes(op)
        return manualTask(p,op,task!,{hardware,serial:op==="bench"?parsePlan("bench",raw).port:undefined,debug:op.startsWith("keilDebug")||op==="keilPlanRun",
          build:["keilBuild","build","migrationApply","migrationCheck"].includes(op),write:["checkpointRollback","migrationApply","copyRecover"].includes(op),defer,
          args:op==="keilDebugControl"?{command:raw?.command}:op==="checkpointRollback"?{task:raw?.taskId,round:raw?.roundId,files:raw?.files}:{action:raw?.action}},
          ()=>fn(signal))
      })
    }
    switch (op) {
      case "uiLanguage": {
        if (role === "agent") return "zh-CN"
        if (raw.language !== undefined) {
          idle()
          const locale = z.enum(["en", "zh-CN"]).parse(raw.language)
          store.set("uiLanguage", locale)
          setUiEnglish(locale === "en")
          // 保留渲染页的导航限制，由主窗口重新加载已验证的本地页面。
          setImmediate(() => {
            if (!wc.isDestroyed()) wc.reload()
          })
        }
        return uiEnglish() ? "en" : "zh-CN"
      }
      case "permissionMode": {
        // 全局权限档位（设置中心）：不依赖当前工程，改后即时生效于后续判定。
        const a = z.object({ mode: z.enum(["ask", "auto", "full"]).optional() }).parse(raw ?? {})
        if (a.mode) store.set("permissions.mode", a.mode)
        return { mode: permissionMode() }
      }
      case "environment":
        if (role !== "agent") throw Error("请在 Agent 设置中检查运行环境")
        return exclusive(signal => environment(worker, signal))
      case "host":
        return {
          version: app.getVersion(),
          buildLabel: app.isPackaged && fs.existsSync(path.join(base, "distribution.json"))
            ? JSON.parse(fs.readFileSync(path.join(base, "distribution.json"), "utf8")).build : undefined,
          recent: recentEntries(),
          tools: worker.tools,
          sample,
          data,
          localIcons
        }
      case "help": {
        const guide = path.join(base, "Docs", "Guide.html")
        const file = fs.existsSync(guide) ? guide : path.join(base, "README.md")
        const problem = await shell.openPath(file)
        if (problem) throw Error("无法打开本地说明 " + file + " · " + problem)
        return ""
      }
      case "repairTools":{
        if(role!=="agent")throw Error("请在设置中心检查开发环境。")
        const detected=detect(worker.base),suggestions:Partial<Tools>={}
        for(const key of ["python","uv4","svn","codex"] as const){
          if(!fs.statSync(worker.tools[key],{throwIfNoEntry:false})?.isFile()&&detected[key]&&fs.statSync(detected[key],{throwIfNoEntry:false})?.isFile())
            suggestions[key]=detected[key]
        }
        if(raw.apply){
          idle()
          hooks.checkTools()
          if(!Object.keys(suggestions).length||JSON.stringify(raw.apply)!==JSON.stringify(suggestions))throw Error("候选路径已变化，请重新检测。")
          const choices=store.get<Partial<Tools>>("tools",{})
          for(const k of Object.keys(suggestions) as ToolName[])delete choices[k]
          store.set("tools",choices)
          worker.tools={...worker.tools,...suggestions}
          hooks.onTools()
          versions=undefined
        }
        return suggestions
      }
      case "tools": {
        idle()
        hooks.checkTools()
        const name = text.parse(raw.name) as ToolName
        if (!Object.hasOwn(worker.tools, name)) throw Error("无效的工具类型")
        const choices = store.get<Partial<Tools>>("tools", {})
        if (raw.reset === true) delete choices[name]
        else {
          const r = await dialog.showOpenDialog(parent(), {
            title: (uiEnglish() ? "Select " : "选择 ") + name,
            properties: ["openFile"],
            filters: [{ name: uiEnglish() ? "Executable Files" : "可执行文件", extensions: ["exe"] }]
          })
          if (r.canceled) return worker.tools
          choices[name] = r.filePaths[0]
        }
        store.set("tools", choices)
        worker.tools = { ...detect(worker.base), ...choices }
        hooks.onTools()
        versions = undefined
        return worker.tools
      }
      case "theme": {
        if (raw.json !== undefined) {
          const json = z.string().max(32000).parse(raw.json)
          JSON.parse(json)
          const exportTo = await dialog.showSaveDialog(parent(), {
            defaultPath: "AmbAI-theme.json",
            filters: [{ name: uiEnglish() ? "Theme" : "主题", extensions: ["json"] }]
          })
          if (exportTo.filePath && exportTo.filePath.toLowerCase().endsWith(".json"))
            atomic(exportTo.filePath, json)
          return null
        }
        const r = await dialog.showOpenDialog(parent(), {
          filters: [{ name: uiEnglish() ? "Theme" : "主题", extensions: ["json"] }]
        })
        if (r.canceled) return null
        if (fs.statSync(r.filePaths[0]).size > 32000) throw Error("主题文件过大")
        return fs.readFileSync(r.filePaths[0], "utf8")
      }
      case "svnCheckout":
        if (role !== "agent" || (project?.token || "") !== token) throw Error("请在当前 Agent 窗口检出工程")
        return exclusive(async signal => {
          const chosen = await dialog.showOpenDialog(parent(), { title: "选择 SVN 检出父目录", properties: ["openDirectory"] })
          if (chosen.canceled || !chosen.filePaths[0]) return null
          const entry = await checkoutTeam(worker, store, chosen.filePaths[0], raw, confirm, signal, project)
          staged.add(entry)
          return entry
        })
      case "open":
        if (role === "agent" && raw.source === "restore") return project || null
        return open(raw)
      case "manageProject": {
        if (role !== "agent" || token !== (project?.token || "")) throw Error("请核对当前项目。")
        const item = z.object({uid:text,root:text,entry:text,active:z.string()}).parse(raw)
        if (!hooks.known(item.entry) && !recentEntries().includes(item.entry) && !staged.has(item.entry))
          throw Error("请从项目列表重新打开项目。")
        // 临时查看管理页不改变工作项目的最近顺序及默认目标。
        return open({source:"recent",entry:item.entry},{...item,target:item.active},raw.enter !== true)
      }
      case "library": {
        if (role!=="agent") throw Error("仅限 Agent")
        const op=z.discriminatedUnion("action",[
          z.strictObject({action:z.literal("list")}),z.strictObject({action:z.literal("sync")}),
          ...(["fetch","export"] as const).map(action=>z.strictObject({action:z.literal(action),id:z.string().regex(/^[a-f0-9]{64}$/)}))
        ]).parse(raw)
        return exclusive(async signal=>{
          if ((op.action==="sync" || op.action==="fetch") && !worker.tools.svn) throw Error("请先配置 SVN 客户端")
          if(op.action!=="list")await refreshing
          const root=ensure(libraryRoot)
          const result=await worker.run<import("../shared/sharedResources").Library>("library",{
            ...op, action:op.action==="export"?"verify":op.action, exe:worker.tools.svn, root
          },signal)
          if(op.action==="sync")libraryNotice=""
          if(op.action==="export"){
            const row=result.files.find(r=>r.id===op.id && r.local)
            if(!row)throw Error("请先缓存此版本")
            const dest=await dialog.showSaveDialog(parent(),{title:"另存公共资料，不覆盖已有文件",defaultPath:path.basename(row.name)})
            if(!dest.canceled && dest.filePath){
              if(path.extname(dest.filePath).toLowerCase()!==path.extname(row.name).toLowerCase())
                throw Error("请保留原资料扩展名")
              const src=safe(root,op.id+"/content.bin")
              fs.copyFileSync(src,dest.filePath,fs.constants.COPYFILE_EXCL)
            }
          }
          return {...result,warning:libraryNotice}
        })
      }
      case "sharedResources":
        if(role!=="agent")throw Error("仅限 Agent")
        return sharedResources(base)
      case "publicTools":
        if(role!=="agent")throw Error("仅限 Agent")
        if (raw.action==="home" || raw.action==="records")
          return publicTools(op,raw,{store,worker,base,parent,signal:new AbortController().signal,project,token})
        return exclusive(signal=>publicTools(op,raw,{store,worker,base,parent,signal,project,token}))
      case "deviceCatalog":
        if(role!=="agent")throw Error("仅限 Agent")
        return exclusive(async signal=>{
          if(raw.pick===true){
            const pick=await dialog.showOpenDialog(parent(),{title:"选择已解压的器件包说明",properties:["openFile"],
              filters:[{name:"器件包说明",extensions:["pdsc"]}]})
            if(pick.canceled)return null
            extraPack=fs.realpathSync.native(pick.filePaths[0])
          }
          return worker.run("projectCreate",{catalog:true,extraPack},signal)
        })
      case "productSource":
        if (role !== "agent") throw Error("仅限 Agent")
        return exclusive(async signal => {
          const mode = z.enum(["derive","template"]).parse(raw.origin)
          const choice = await dialog.showOpenDialog(parent(), {
            title: mode==="derive"?"选择来源工程，仅读取选定源码":"选择本地公司模板目录",
            properties:["openDirectory"]
          })
          if(choice.canceled)return null
          const root=fs.realpathSync.native(choice.filePaths[0])
          const files=await worker.run<string[]>("projectCreate",{source:root,list:true},signal)
          origin={key:randomUUID(),root,mode}
          return {sourceKey:origin.key, files,name:path.basename(root)}
        })
      case "projectCreate":
        if(role!=="agent")throw Error("仅限 Agent")
        return exclusive(async signal=>{
          const input:NewProduct=z.strictObject({
            id:z.uuid(), model:z.string(), code:z.string(), description:z.string(), board:z.string(),
            chip:z.string(), roles:z.enum(["pair","app"]), chain:z.literal("AC5"),
            boot:z.string(),gap:z.string(),app:z.string().optional(),iap:z.string().optional(),periodic:z.boolean(),crc:z.boolean(),
            origin:z.enum(["blank","derive","template"]),files:z.array(z.string()),
            stamp:z.string().regex(/^[a-f0-9]{64}$/).optional(),cpuHz:z.string().optional(),mature:z.boolean().optional(),
            modules:z.array(z.enum(["fifo","master","slave","storage","watchdog","log","rtos","upgrade"])).optional(),
            sourceKey:z.string().optional(),digest:z.string().optional()
          }).parse(raw)
          if(input.origin!=="blank"&&(!origin||origin.key!==input.sourceKey||origin.mode!==input.origin))
            throw Error("请重新选择来源目录。")
          const data={...input,extraPack,source:input.origin==="blank"?undefined:origin?.root}
          const plan=await worker.run<CreationPlan>("projectCreate",data,signal)
          plan.issues=[...(plan.issues || []), ...await creationDependencies(worker,input.chip,!!input.stamp,signal,plan.pack)]
          if(input.stamp)plan.issues.push("已读取器件描述，封装、启动和外设待核实")
          if(input.mature)plan.issues.push("原 IAP 保留旧产品身份，仅供适配，禁止直接发布")
          if(!input.digest)return plan
          if(input.digest!==plan.digest)throw Error("来源已变化，请重新预览。")
          const picked=await dialog.showOpenDialog(parent(),{title:"选择父目录，将新建 "+plan.folder,properties:["openDirectory","createDirectory"]})
          if(picked.canceled)return null
          const dest=fs.realpathSync.native(picked.filePaths[0])
          if(project && (project.root===dest||dest.startsWith(project.root+path.sep)))throw Error("请在当前工程外新建。")
          const result=await worker.run<CreationPlan>("projectCreate",{...data,parent:dest},signal)
          if(result.entry)staged.add(result.entry)
          return {...result,issues:[...new Set([...plan.issues,...(result.issues ?? [])])]}
        })
      case "newProject":
        throw Error("请在 Agent 的新建产品工程中创建 Keil 工程。")
      case "cancel":
        if (task) {
          task.abort()
          return true
        }
        return false
    }
    const p = project
    if (!p || p.token !== token) throw Error("当前工程已切换，请重新操作")
    const dir = store.folder(p)
    const reviews = new Reviews(store, p)
    switch (op) {
      case "projectMetrics":
        if(role!=="agent")throw Error("仅限 Agent")
        return projectMetrics(worker,store,p)
      case "projectDependencies":
        if(role!=="agent")throw Error("仅限 Agent")
        // 只读本机依赖与已解析目标，不占用打开、构建与调试的独占任务。
        return checkDependencies(worker,p,new AbortController().signal)
      case "platform":
        if(role!=="agent")throw Error("仅限 Agent")
        return exclusive(signal=>platform(worker,p,q=>store.lastBuild(q),signal))
      case "schematic":
        if(role!=="agent")throw Error("仅限 Agent")
        return exclusive(async signal=>{
          const a=z.strictObject({upload:z.boolean().optional(),revision:z.string().trim().max(64).optional(),
            mode:z.number().int().min(0).max(3).optional(),confirm:z.string().regex(/^[a-f0-9]{64}$/).optional()}).parse(raw)
          let files:string[]|undefined
          if(a.upload){
            if(!a.revision)throw Error("先填写硬件版本。")
            const picked=await dialog.showOpenDialog(parent(),{title:"上传同一硬件版本的整套原理图",defaultPath:p.root,
              properties:["openFile","multiSelections"],filters:[{name:"原理图",extensions:["SchDoc"]}]})
            if(picked.canceled)return null
            files=picked.filePaths
          }
          const diagram=await worker.run<Diagram>("schematic",{entry:p.entry,root:p.root,uid:p.uid,active:p.active,store:dir,
            files,mode:a.mode,revision:a.upload?a.revision:undefined,confirm:a.confirm},signal)
          const seen=new Map<string,string>()
          for(const param of diagram.params){
            const file=param.where.split(":")[0]
            const rule=store.get<{min:number;max:number;unit:string;digest:string;where:string}|null>(
              "field/"+store.key(p)+"/"+file+"/"+param.name,null)
            if(rule?.where!==param.where)continue
            if(!seen.has(file))seen.set(file,readFile(p,file).digest)
            if(seen.get(file)===rule.digest)param.rule={min:rule.min,max:rule.max,unit:rule.unit}
          }
          return diagram
        })
      case "fieldChange":
        if(role!=="agent")throw Error("仅限 Agent")
        return exclusive(async signal=>{
          const a=changeInput.parse(raw)
          const {result}=await previewField(worker,p,a)
          if(!a.ticket)return result
          if(a.ticket!==result.ticket)throw Error("源码已变化，请重新预览。")
          await confirm("确认写入并备份",result.file+" · 第 "+result.line+" 行",
            [result.before,result.after,"写入后须重新编译并验证。"].join("\n"),"备份并写入")
          const fresh=await previewField(worker,p,a)
          signal.throwIfAborted()
          if(fresh.result.ticket!==a.ticket||p.targets.some(t=>store.recover({...p,active:t.id}).some(d=>d.file===result.file)))
            throw Error("存在编辑草稿或文件变化，请先在 IDE 核对。")
          const saved=saveFile(p,path.join(dir,"backups"),result.file,fresh.digest,fresh.draft)
          reviews.saved(saved,fresh.digest)
          if(a.name!=="SOFTWARE_VERSION")store.set("field/"+store.key(p)+"/"+result.file+"/"+a.name,
            {where:a.where,min:a.min,max:a.max,unit:a.unit,digest:saved.digest})
          return {...result,saved:true}
        })
      case "delivery":
        if(role!=="agent")throw Error("仅限 Agent")
        return exclusive(async signal=>{
          const a=z.strictObject({ticket:z.string().optional(),notes:z.string().trim().min(4).max(500).optional()}).parse(raw)
          const v=(versions??=new Versions(worker,store,p,confirm))
          const prepare=()=>prepareDelivery(worker,p,s=>store.lastBuild(s),s=>store.lastReplay(s))
          const before=review(await prepare(),await v.status())
          if(!a.ticket)return before
          if(before.ticket!==a.ticket||before.blocks.length||!a.notes)throw Error("请重新检查发布条件与版本记录。")
          await confirm("本地正式发布",before.stem+" · 本地 SVN r"+before.revision,
            [a.notes,...before.history.map(h=>"r"+h.rev+" "+h.message),"替换 Release 并保存本地版本，不上传服务器。"].join("\n"),"确认本地发布")
          const pair=await prepare(), svn=await v.status()
          if(review(pair,svn).ticket!==before.ticket)throw Error("确认期间输入已改变，请重新预览。")
          signal.throwIfAborted()
          let issued=0
          await installPair(p.root,pair,svn,async files=>{
            const next=await v.status()
            if(next.head!==svn.head||next.changes.some(c=>!/^Release\//i.test(c.path))||
              files.some(f=>!next.changes.some(c=>c.current?.hash===f.hash&&c.path==="Release/"+f.file)&&
                !next.snapshot?.files.some(c=>c.hash===f.hash&&c.path==="Release/"+f.file)))
              throw Error("交付文件未完整纳入版本或出现其他变更。")
            if(!next.changes.length)throw Error("当前版本已包含相同的交付文件。")
            issued=(await v.save(next.digest,["发布 "+before.stem,a.notes,...files.map(f=>f.file+" "+f.hash)].join("\n"))).head
          })
          // 本地 SVN 已成功。记录失败不能重放交付或把已发布的版本误报为未发布。
          try { freezeDelivery(store,p,issued,before) }
          catch { return {...before,issued,traceWarning:"本地版本已保存，任务证据快照未能完整保存。请核对版本记录，不要重复发布。"} }
          return {...before,issued}
        })
      case "standard":
        if (role !== "agent") throw Error("请在 Agent 中查看工程管理。")
        return worker.run("standard", {
          root: p.root, entry: p.entry, uid: p.uid, product: p.product, targets: p.targets
        })
      case "migrationLast":
      case "migrationPreview":
      case "migrationApply":
      case "migrationCheck":
      case "copyRecover":
        if (role !== "agent") throw Error("请在 Agent 中使用工程管理。")
        return ["migrationCheck","migrationApply","copyRecover"].includes(op)
          ? managed(p,signal=>migrate(p,op,raw,signal))
          : exclusive(signal => migrate(p, op, raw, signal))
      case "copyHistory":
      case "productDraft":
      case "productStage":
      case "copyPreview":
      case "copyCreate":
      case "copyVerify":
        if (role !== "agent") throw Error("请在 Agent 中使用工程管理。")
        return exclusive(async (signal) => {
          const result = await productAction(p, store, worker, op, raw, confirm, signal)
          if (op === "productStage" && "entry" in result) staged.add(result.entry)
          return result
        })
      case "closeProject":
        idle()
        versions = undefined
        project = undefined
        return
      case "buildDocument": {
        const a = z.object({ kind: z.enum(["log", "map"]), id: z.uuid() }).parse(raw)
        const row = store.history<Build>(p, "build", 12).find((b) => b.id === a.id)
        if (!row) throw Error("当前目标没有此构建记录")
        if (a.kind === "log") return row.log
        const artifact = row.outputs.find((o) => o.file.toLowerCase().endsWith(".map"))
        if (!artifact || !row.passed) throw Error("此构建没有登记 MAP 文件")
        const file = safe(p.root, artifact.file)
        if (!fs.existsSync(file) || fs.statSync(file).size > 16 * 1024 * 1024)
          throw Error("MAP 文件缺失或超过 16 MiB")
        const content = fs.readFileSync(file)
        if (sha(content) !== artifact.hash) throw Error("MAP 文件与构建记录不一致，请重新构建")
        return decodeLog(content)
      }
      case "select":
        idle()
        return select(p, text.parse(raw.target), role === "agent" && raw.temporary === true)
      case "projectDocs": {
        if(role!=="agent")throw Error("请从项目概览查看常用资料")
        const run=()=>projectDocs(p,raw,new Attachments(store.data,worker.tools.python,path.join(base,"services")),async extensions=>{
          const pick=await dialog.showOpenDialog(parent(),{title:"上传至项目归档",defaultPath:p.root,properties:["openFile"],filters:[{name:"项目资料",extensions}]})
          return pick.canceled?undefined:pick.filePaths[0]
        })
        return raw.action==="list"||raw.action==="preview"?run():exclusive(run)
      }
      case "materials":
        if (role !== "agent") throw Error("请从项目知识打开资料")
        return exclusive(async () => {
          const op = materialRequest.parse(raw)
          if(op.action==="preview"){
            const {row,bytes}=verifyMaterial(p,op.id)
            const parsed=await new Attachments(store.data,worker.tools.python,path.join(base,"services")).parse(row.file,bytes,row.sheet)
            return {title:row.title+" · "+row.revision,body:parsed.text,warning:parsed.warning}
          }
          if (op.action === "compare") return compareMaterials(p,op.prior,op.id,
            new Attachments(store.data,worker.tools.python,path.join(base,"services")))
          if (op.action === "upload") {
            const picked = await dialog.showOpenDialog(parent(), {
              title: "上传" + op.input.kind + "快照", defaultPath: p.root, properties: ["openFile"],
              filters: [{ name: "需求与协议", extensions: ["xlsx", "pdf", "docx"] }]
            })
            if (picked.canceled) return null
            archiveMaterial(p, op.input, picked.filePaths[0])
          } else if (op.action === "verify") verifyMaterial(p,op.id)
          return listMaterials(p)
        })
      case "projectRules":
        if (role !== "agent") throw Error("请在 Agent 中查看工程专属规则。")
        z.strictObject({}).parse(raw)
        return readProjectRules(p)
      case "projectRulesSave":
        if (role !== "agent") throw Error("请在 Agent 中保存工程专属规则。")
        return exclusive(async (signal) => {
          const fresh = await worker.run<Project>("inspect", { entry: p.entry }, signal)
          signal.throwIfAborted()
          if (!sameProject(p, fresh) || fresh.product?.identityBlocked)
            throw Error("工程身份已变化，请重新打开工程后核对。")
          return saveProjectRules(p, path.join(dir, "backups"), raw)
        })
      case "permissionRules":
        if (role !== "agent") throw Error("请在 Agent 中查看项目权限规则。")
        z.strictObject({}).parse(raw ?? {})
        return permissionPolicy(p)
      case "permissionRulesSave":
        if (role !== "agent") throw Error("请在 Agent 中保存项目权限规则。")
        return exclusive(async (signal) => {
          // 修改权限规则本身是工程写入：经统一权限模型确认/放行后才落盘。
          const permission = await ensureAllowed(
            { action: "project.write", projectRoot: p.root, globalMode: permissionMode() },
            {
              project: p.title,
              file: ".ambai/permissions.json",
              summary: "保存项目权限规则文件（立即影响后续构建、烧录、调试与写入的判定）。"
            }
          )
          signal.throwIfAborted()
          if (!permission.allowed)
            throw Error(
              permission.decision.decision === "deny"
                ? "未保存项目权限规则：" + permission.decision.reason
                : "已取消保存项目权限规则。"
            )
          savePermissionRules(p, path.join(dir, "backups"), raw)
          return permissionPolicy(p)
        })
      case "read":
        if (raw.resource === true) {
          if (role !== "agent") throw Error("请在 Agent 中预览工程资料。")
          return readProjectResource(p, text.parse(raw.file))
        }
        return readFile(p, text.parse(raw.file))
      case "projectResources":
        if (role !== "agent") throw Error("请在 Agent 中查看工程资料。")
        z.strictObject({}).parse(raw)
        return listProjectResources(p, () => project === p)
      case "projectReveal":
        if (role !== "agent") throw Error("请在 Agent 中定位工程资料。")
        return shell.showItemInFolder(projectResourcePath(p, text.parse(raw.file)))
      case "find":
        return worker.run("find", { root: p.root, term: text.max(512).parse(raw.term) })
      case "buildKey":
        return exclusive((signal) => buildKey(worker, p, signal))
      case "build":
        return managed(p,async (signal) => {
          const a = z
            .object({
              action: z.enum(["build", "rebuild", "clean", "translate"]),
              file: text.optional(),
              trustedKey: text
            })
            .parse(raw)
          // §6.2：确认与授权判定统一经 permissions.decide（UI 的信任弹窗即确认面）。
          const permission = decide({ action: "project.build", projectRoot: p.root, globalMode: permissionMode() })
          if (permission.decision === "deny") throw Error("权限拒绝：" + permission.reason)
          const driver = requireKeil()
          const result = await usingResource("Build " + p.root, p, () =>
            buildProduct(
              {
                p,
                worker,
                signal,
                dir,
                driver,
                trustedKey: a.trustedKey,
                emit: (line) => send("log", line, p.token),
                previous: store.lastBuild(p)
              },
              store,
              a.action,
              a.file
            )
          )
          if (result.target === p.active) reviews.built(result)
          return result
        })
      case "keilStatus":
        // 仅读取驱动状态，不占用会阻塞打开工程或读取面板的互斥任务。
        return requireKeil().status()
      case "keilProjectTree":
        return exclusive(async (signal) => {
          const target = current(p)
          return requireKeil().projectTree(safe(p.root, target.project), signal, target.name)
        })
      case "keilReadBuildLog":
        return exclusive(async (signal) => {
          const a = z.object({ path: text.optional() }).parse(raw ?? {})
          signal.throwIfAborted()
          return okEnvelope(currentBuildLog(p, store.lastBuild(p), a.path), "read_only", "ready")
        })
      case "keilBuild":
        return managed(p,async (signal) => {
          try {
              const a = z.object({ action: z.enum(["build", "rebuild", "clean"]).optional() }).parse(raw ?? {})
            const action = a.action ?? "build"
            const permission = await ensureAllowed(
              { action: "project.build", projectRoot: p.root, globalMode: permissionMode() },
              { project: p.title, target: current(p).label, action }
            )
            if (!permission.allowed) {
              return failEnvelope(
                permission.decision.decision === "deny" ? "PERMISSION_DENIED" : "CANCELLED",
                permission.decision.reason,
                { risk: "project_write", state: "ready" }
              )
            }
            const driver = requireKeil()
            const trustedKey = await buildKey(worker, p, signal)
            await dispatchCore()
            const result = await usingResource("Build " + p.root, p, () =>
              buildProduct(
                {
                  p,
                  worker,
                  signal,
                  dir,
                  driver,
                  trustedKey,
                  emit: (line) => send("log", line, p.token),
                  previous: store.lastBuild(p)
                },
                store,
                action
              )
            )
            if (result.target === p.active) reviews.built(result)
            return result.passed
              ? okEnvelope(result, "project_write", "ready")
              : failEnvelope("UV4_BUILD_FAILED", "Keil 构建未通过，请查看构建日志", {
                  risk: "project_write",
                  state: "ready",
                  nextActions: [{ code: "read_log", label: "读取构建日志与诊断", tool: "keil_read_build_log" }],
                  data: result
                })
          } catch (e) {
            signal.throwIfAborted()
            return failEnvelope("INTERNAL_ERROR", e instanceof Error ? e.message : String(e), {
              risk: "project_write",
              state: "error"
            })
          }
        })
      case "keilFlash":
        return managed(p,async (signal) => usingResource("Build " + p.root, p, async () => {
          try {
            const target = current(p)
            const projectPath = safe(p.root, target.project)
            const { decision: permission } = await hardwareAccess(requireKeil(), store, worker, p, signal,
              { action: "keil.flash", projectRoot: p.root, globalMode: permissionMode() },
              false,
              { project: p.title, target: target.label, summary: "经 Keil UV4 -f 执行 Flash Download，将写入目标板 Flash。" }
            )
            if (!permission.allowed) {
              return failEnvelope(
                permission.decision.decision === "deny" ? "PERMISSION_DENIED" : "CANCELLED",
                permission.decision.reason,
                { risk: "hardware_write", state: "ready" }
              )
            }
            const logPath = path.join(ensure(path.join(dir, "logs")), randomUUID() + ".uv4")
            await dispatchCore()
            signal.throwIfAborted()
            return await requireKeil().flash({ project: projectPath, target: target.name, timeout: 180, logPath }, signal)
          } catch (e) {
            signal.throwIfAborted()
            return failEnvelope("INTERNAL_ERROR", e instanceof Error ? e.message : String(e), {
              risk: "hardware_write",
              state: "error"
            })
          }
        }))
      case "keilDebugSnapshot":
        return managed(p,async (signal) => {
          try {
            const a = z
              .object({
                variables: z.array(z.string().max(120)).max(8).optional(),
                memory: z
                  .object({
                    address: z.union([z.string().max(16), z.number().int()]),
                    length: z.number().int().min(1).max(1024)
                  })
                  .optional()
              })
              .parse(raw ?? {})
            const expressions = (a.variables ?? []).map((v) => v.trim())
            if (expressions.some((v) => !isWatch(v)))
              return failEnvelope("INVALID_PARAM", "variables 仅支持变量、字段或固定数组下标", {
                risk: "read_only",
                state: "ready"
              })
            const driver = requireKeil()
            const status = await driver.status(signal)
            if (!status.ok) return status
            const keil = ((status.data as { keil?: { state?: string; substate?: string | null } }).keil ?? {})
            const data: Record<string, unknown> = { status: keil }
            if (keil.state === "debugging") {
              await checkedTarget(driver, p, signal)
              if (keil.substate === "paused") {
                const bps = await driver.listBreakpoints(signal)
                if (!bps.ok) return bps
                data.breakpoints = (bps.data as { breakpoints?: unknown }).breakpoints ?? []
                const regs = await driver.readRegisters(signal)
                if (!regs.ok) return regs
                data.registers = (regs.data as { registers?: unknown }).registers ?? []
                if (expressions.length) {
                  const variables: unknown[] = []
                  for (const expression of expressions) {
                    const one = await driver.readVariable(expression, signal)
                    if (!one.ok) return one
                    variables.push(one.data)
                  }
                  data.variables = variables
                }
                if (a.memory) {
                  const mem = await driver.readMemory(a.memory.address, a.memory.length, signal)
                  if (!mem.ok) return mem
                  data.memory = mem.data
                }
              } else {
                data.note = "目标正在运行；暂停后可读取寄存器、变量与内存。"
              }
            }
            return okEnvelope(data, "read_only", status.state ?? "ready")
          } catch (e) {
            signal.throwIfAborted()
            return failEnvelope("INVALID_PARAM", e instanceof Error ? e.message : String(e), {
              risk: "read_only",
              state: "ready"
            })
          }
        })
      case "keilDebugControl":
        return managed(p,async (signal) => usingResource("Build " + p.root, p, async () => {
          try {
            const a = z
              .object({
                command: z.enum(["enter", "exit", "run", "pause", "reset", "step"]),
                kind: z.enum(["instruction", "into", "out", "hll"]).optional()
              })
              .parse(raw)
            const perm = debugCommandPermission(a.command)
            const { decision, binding } = await hardwareAccess(requireKeil(), store, worker, p, signal,
              { action: perm.action, projectRoot: p.root, globalMode: permissionMode() },
              false, { command: a.command, summary: a.command === "enter"
                ? "进入 Keil 调试，可能自动下载固件并写入 Flash。" : "Keil 调试控制：" + a.command }
            )
            if (!decision.allowed) {
              return failEnvelope(
                decision.decision.decision === "deny" ? "PERMISSION_DENIED" : "CANCELLED",
                decision.decision.reason,
                { risk: perm.risk, state: "ready" }
              )
            }
            const driver = requireKeil()
            await dispatchCore()
            signal.throwIfAborted()
            switch (a.command) {
              case "enter":
                return driver.enterDebug(undefined, signal, binding)
              case "exit":
                return driver.exitDebug(signal)
              case "run":
                return driver.run(signal)
              case "pause":
                return driver.pause(signal)
              case "reset":
                return driver.resetTarget(signal)
              case "step":
                return driver.step(a.kind ?? "instruction", signal)
            }
          } catch (e) {
            signal.throwIfAborted()
            return failEnvelope("INTERNAL_ERROR", e instanceof Error ? e.message : String(e), {
              risk: "debug_control",
              state: "error"
            })
          }
        }))
      case "keilPlanRun":
        return managed(p,async (signal) => usingResource("Build " + p.root, p, async () => {
          try {
            const a = z.object({ plan: z.unknown() }).parse(raw)
            const plan = checkedKeilPlan(a.plan, p)
            if (plan.action === "run") {
              const bp = decide({ action: "keil.breakpoint", projectRoot: p.root, globalMode: permissionMode() })
              if (bp.decision === "deny") return failEnvelope("PERMISSION_DENIED", bp.reason, { risk: bp.risk })
            }
            if (plan.action !== "capture") {
              const perm = debugCommandPermission(plan.action === "pause" ? "pause" : "run")
              const {decision} = await hardwareAccess(requireKeil(),store,worker,p,signal,
                { action: perm.action, projectRoot: p.root, globalMode: permissionMode() }, false,
                {
                  project: p.title,
                  target: current(p).label,
                  action: plan.action,
                  summary:
                    plan.action === "pause"
                      ? "暂停目标并采集只读快照"
                      : "设置一次性断点并继续运行至 " + plan.file + ":" + plan.line
                }
              )
              if (!decision.allowed) {
                return failEnvelope(
                  decision.decision.decision === "deny" ? "PERMISSION_DENIED" : "CANCELLED",
                  decision.decision.reason,
                  { risk: perm.risk, state: "ready" }
                )
              }
            }
            await checkedTarget(requireKeil(), p, signal)
            await dispatchCore()
            signal.throwIfAborted()
            return await runKeilPlan(requireKeil(), plan, signal)
          } catch (e) {
            signal.throwIfAborted()
            return failEnvelope("INVALID_PARAM", e instanceof Error ? e.message : String(e), {
              risk: "read_only",
              state: "ready"
            })
          }
        }))
      case "checkpoints":
        return exclusive(async () => {
          const a = z.object({ taskId: text.optional() }).parse(raw ?? {})
          return okEnvelope<CheckpointSummary[]>(checkpointStore.list(store.data, a.taskId, p), "read_only", "ready")
        })
      case "checkpointReview":
        return exclusive(async () => {
          const a = z.strictObject({ taskId: text, roundId: text, file: text.optional() }).parse(raw)
          return okEnvelope(checkpointStore.review(store.data, p.root, a.taskId, a.roundId, p, a.file))
        })
      case "checkpointRollback":
        return managed(p,async (signal) => {
          try {
            const a = z.strictObject({ taskId: text, roundId: text, ticket: z.string().regex(/^[a-f0-9]{64}$/),
              files: z.array(text).min(1).max(2048) }).parse(raw)
            const { affected, files, review } = checkpointStore.rollbackScope(store.data, p.root, a.taskId, a.roundId, p, a)
            const unconfirmed = review.files.some(item => files.includes(item.file) && item.state === "unconfirmed")
            const checkDrafts = () => {
              if (project?.token !== token || files.some(file => p.readOnlyFiles?.[file]) ||
                  p.targets.some(t => store.recover({ ...p, active: t.id }).some(d =>
                    files.some(file => file.toLowerCase() === d.file.toLowerCase()))))
                throw new checkpointStore.CheckpointError("CHECKPOINT_CONFLICT", "工程已切换、只读或存在待恢复的草稿，未回滚")
            }
            checkDrafts()
            const permission = await ensureAllowed(
              { action: "backup.restore", projectRoot: p.root, globalMode: permissionMode(), irreversible: true },
              { project: p.title, target: current(p).label, taskId: a.taskId, roundId: a.roundId,
                summary: "仅恢复所选 " + files.length + " 个文件，涉及 " + affected.length + " 轮。恢复后须重新构建。",
                details: (unconfirmed ? "含未收到写入回执但字节与候选吻合的文件，请先核对。\n" : "") +
                  "先创建安全点。仅改动本地文件，不恢复设备上的固件。\n" + files.join("\n") }
            )
            if (!permission.allowed) {
              return failEnvelope(
                permission.decision.decision === "deny" ? "PERMISSION_DENIED" : "CANCELLED",
                permission.decision.reason,
                { risk: "project_admin", state: "ready" }
              )
            }
            const result = await usingResource("Build " + p.root, p, async () => {
              signal.throwIfAborted()
              checkDrafts()
              await dispatchCore()
              signal.throwIfAborted()
                checkDrafts()
              invalidateBuild(p,store)
              return checkpointStore.rollback(store.data, p.root, a.taskId, a.roundId, p, affected.map(row => row.roundId), a)
            })
            return okEnvelope<RollbackResult>(result, "project_admin", "ready")
          } catch (e) {
            signal.throwIfAborted()
            if (e instanceof checkpointStore.CheckpointError) {
              return failEnvelope(
                e.code === "CHECKPOINT_CONFLICT" ? "CHECKPOINT_CONFLICT" : "INVALID_PARAM",
                e.message,
                { risk: "project_admin", state: "error", nextActions: e.nextActions }
              )
            }
            return failEnvelope("INTERNAL_ERROR", e instanceof Error ? e.message : String(e), {
              risk: "project_admin",
              state: "error"
            })
          }
        })
      case "ports":
        return worker.run("ports", {})
      case "report":
        return store.report(p, z.uuid().parse(raw.id))
      case "plans":
      case "savePlan":
        return benchPlans(
          store,
          p,
          z.enum(["simulation", "bench"]).parse(raw.kind),
          op === "savePlan" ? raw.parameters : undefined
        )
      case "replay":
      case "simulation":
      case "bench":
        return managed(p,async (signal) => {
          const report = await runReport(
            worker,
            store,
            p,
            op,
            raw,
            signal,
            confirm,
            (line) => send("log", line, p.token),
            (progress) => send("progress", "", p.token, undefined, progress)
          )
          reviews.tested(report)
          return report
        })
      case "records":
        return { builds: store.history<Build>(p, "build", 12), reports: store.history<Report>(p, "test", 20) }
      case "folder": {
        const kind = z.enum(["logs", "root", "backups", "reports", "data"]).parse(raw.kind)
        const issue = await shell.openPath(
          kind === "root" ? p.root : kind === "data" ? data : ensure(path.join(dir, kind))
        )
        if (issue) throw Error(issue)
        return
      }
      case "getBlueprint":
        return fromTarget(current(p), store.get<Blueprint | undefined>(bpKey(p), undefined))
      case "setBlueprint": {
        const before = fromTarget(current(p), store.get<Blueprint | undefined>(bpKey(p), undefined))
        return store.set(bpKey(p), saveBlueprint(before, raw))
      }
      case "svnTeamPreview":
      case "svnTeamCompare":
      case "svnTeamApply":
      case "svnStatus":
      case "svnDiff":
      case "svnSave":
      case "svnRestore":
      case "svnBackup":
      case "svnImport":
      case "svnConfigure":
      case "svnDraftLog":
      case "svnList":
      case "svnVerify":
      case "svnPreview":
      case "svnPublish":
        return exclusive((signal) =>
          usingResource("Build " + p.root, p, async () => {
            const v = (versions ??= new Versions(worker, store, p, confirm))
            if (op.startsWith("svnTeam")) {
              if (role !== "agent") throw Error("请在 Agent 项目管理中进行团队同步")
              const team = new Team(worker, store, p, v, signal)
              if (op === "svnTeamPreview") return team.preview()
              if (op === "svnTeamCompare") return team.compare(raw)
                  try {
                const result = await team.apply(raw, confirm, () => hooks.protect(p))
                const next = select(result.project, result.project.targets.some(t => t.id === p.active) ? p.active : "")
                return { ...result, project: next }
              } finally {
                hooks.refresh(p)
              }
            }
            if (op === "svnStatus") return v.status(revision.optional().parse(raw.rev))
            if (op === "svnDiff")
              return v.diff(
                z.number().int().nonnegative().parse(raw.rev),
                text.parse(raw.file),
                digest.parse(raw.digest)
              )
            if (op === "svnSave") return v.save(digest.parse(raw.digest), text.parse(raw.message))
            if (op === "svnBackup" || op === "svnImport") {
              const saving = op === "svnBackup"
              const r = await dialog.showOpenDialog(parent(), {
                title: uiEnglish()
                  ? saving
                    ? "Choose a Folder for the Local SVN Backup"
                    : "Choose the Local SVN Backup Folder Containing backup.json"
                  : saving
                    ? "选择本地 SVN 备份的存放目录"
                    : "选择包含 backup.json 的本地 SVN 备份目录",
                properties: ["openDirectory"]
              })
              if (r.canceled) return null
              return saving ? v.backup(r.filePaths[0], signal) : v.importHistory(r.filePaths[0], signal)
            }
            if (op === "svnRestore") {
              await hooks.protect(p)
                  const result = await v.restore(
                digest.parse(raw.digest),
                revision.parse(raw.rev),
                raw.files,
                () => hooks.protect(p)
              )
              const project = select(
                result.project,
                result.project.targets.some((t) => t.id === p.active) ? p.active : ""
              )
              hooks.refresh(p)
              return { ...result, project }
            }
            if (op === "svnConfigure") return v.setUrl(short.parse(raw.url))
            if (op === "svnDraftLog") return v.draftLog(revision.parse(raw.rev))
            if (op === "svnList") return v.listServer(signal)
            if (op === "svnVerify") return v.verifyServer(short.parse(raw.version), signal)
            if (op === "svnPreview") return v.preview(archiveOptions.parse(raw))
            return v.publish(digest.parse(raw.digest))
          })
        )
      case "assets":
        return p.files.filter((f) => /\.(svd|md|json|ini|ld|sct|py)$/i.test(f))
      case "trace":
        return exclusive(async (signal) => {
          const a = traceOptions.parse(raw)
          let file = path.join(base, "samples/Trace/RTU03.csv")
          if (a.mode === "file") {
            const result = await dialog.showOpenDialog(parent(), {
              title: uiEnglish() ? "Select Received Frames" : "选择接收报文",
              properties: ["openFile"],
              filters: [{ name: "Modbus RTU", extensions: ["csv"] }]
            })
            if (result.canceled) return null
            file = result.filePaths[0]
          }
          return analyze(base, file, a.unit, signal)
        })
      case "catalog": {
        const action = z.enum(["choose", "current", "forget"]).parse(raw.action)
        const t = current(p)
        const key = "sdk/" + store.key(p) + "/" + t.id + "/" + t.device
        let file = store.get(key, "")
        if (action === "forget") {
          store.set(key, "")
          return null
        }
        if (action === "choose") {
          const r = await dialog.showOpenDialog(parent(), {
            title: uiEnglish()
              ? "Select the Device Description in the Extracted SDK"
              : "选择已解压 SDK 中的设备描述",
            properties: ["openFile"],
            filters: [
              {
                name: uiEnglish() ? "CMSIS Pack or Register Description" : "CMSIS 软件包或寄存器描述",
                extensions: ["pdsc", "svd"]
              }
            ]
          })
          if (!r.canceled) file = r.filePaths[0]
        }
        if (!file) return null
        const result = await worker.run("catalog", { file, device: t.device })
        if (action === "choose" && project === p) store.set(key, file)
        return result
      }
      case "svd": {
        const a = z
          .object({ file: text.optional(), pack: short.optional(), local: z.boolean().optional() })
          .parse(raw)
        const t = current(p)
        if (a.local) {
          const file = store.get("sdk/" + store.key(p) + "/" + t.id + "/" + t.device, "")
          if (!file) throw Error("尚未为本目标选择本地 SDK")
          const { svd } = await worker.run<{ svd: string }>("catalog", { file, device: t.device })
          if (!svd) throw Error("本地描述没有匹配芯片的唯一 SVD")
          return worker.run("svd", { root: path.dirname(svd), file: path.basename(svd) })
        }
        if (a.file) sourcePath(p, a.file)
        else if (
          !a.pack ||
          !t.device ||
          !p.targets.some((row) => row.pack === a.pack && row.device === t.device)
        )
          throw Error("请为当前设备选择已声明的 Pack，或选择工程内的 SVD 文件")
        return worker.run("svd", { ...a, root: p.root, device: t.device })
      }
      case "reviews":
        return reviews.all()
      case "reviewOpen":
        return reviews.read(raw.id)
      default:
        throw Error("未知命令")
    }
  }
  return {
    role,
    wc,
    send,
    dispatch,
    idle,
    current: () => project,
    state: () => ({ debug: false, active: !!task || opening }),
    openHandoff: (handoff: Handoff) => open({ source: "recent" }, handoff),
    dispose: async () => {
      task?.abort()
    }
  }
}

export type Workspace = ReturnType<typeof createWorkspace>
