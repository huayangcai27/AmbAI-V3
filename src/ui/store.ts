import { create } from "zustand"
import { debugReason, english, replayText, tr } from "./language"
import { isWatch } from "../shared/registers"
import { sameProject } from "../shared/agent"
import type {
  Build,
  SourceFile,
  Project,
  Target,
  Host,
  Report,
  Check,
  Diagnostic,
  DebugSnapshot,
  DebugView,
  Op,
  Request,
  Result,
  DebugOptions,
  DebugCommand,
  BuildAction
} from "../shared/types"

export type WindowId =
  | "project"
  | "output"
  | "editor"
  | "registers"
  | "watch"
  | "watch2"
  | "memory"
  | "memory2"
  | "memory3"
  | "memory4"
  | "stack"
  | "assembly"
  | "tests"
  | "ai"
  | "resources"
  | "history"
  | "vcs"
  | "symbols"
  | "breaks"
export type Modal =
  | "newProject"
  | "projectItem"
  | "buildDocument"
  | "appearance"
  | "tools"
  | "debug"
  | "debugHistory"
  | "reconnect"
  | "select"
  | "trust"
  | "about"
  | "find"
  | "files"
  | "blueprint"
  | "bench"
  | "simulation"
  | "batch"
  | "flash"
  | "downloads"
  | "review"
  | "diff"
  | "shortcuts"
  | "newfile"
  | "conflict"
  | "svd"
  | "trace"
export interface Doc extends SourceFile {
  draft: string
  dirty: boolean
}
type State = {
  projectItem?: { action: import("../shared/target").ItemAction; page?: "工具"; item: import("../shared/target").Item }
  buildDocument?: { title: string; text: string }
  host?: Host
  p?: Project
  docs: Doc[]
  active: string
  line: number
  column: number
  selection?: { file: string; line: number; column: number }
  busy: string
  status: string
  error: string
  modal?: Modal
  log: string
  diagnostics: Diagnostic[]
  results: Diagnostic[]
  records: { builds: Build[]; reports: Report[] }
  progress?: { kind: "simulation" | "bench"; total: number; rows: Check[]; pending?: Check }
  debug?: DebugSnapshot
  lastProbe?: DebugOptions
  view: DebugView
  disabledBreaks: string[]
  bookmarks: { file: string; line: number }[]
  groupPage: string
  visiblePanels: string[]
  find: string
  searchHistory: string[]
  svnMode: "local" | "server" | "team"
  diff?: { original: string; candidate: string; file: string; digest: string }
  review?: import("../shared/review").Review
  confirm?: {
    title: string
    message: string
    ok: string
    cancel?: string
    action: () => void
    discard?: () => void
  }
  pendingBuild?: { action: BuildAction; target: Target; file: string; key: string; after?:()=>Promise<void> }
  queue: string[]
  autoTest: boolean
  hint: string
}
const empty = () => ({
  projectItem: undefined,
  buildDocument: undefined,
  docs: [],
  active: "",
  line: 1,
  column: 1,
  log: "",
  diagnostics: [],
  results: [],
  records: { builds: [], reports: [] },
  progress: undefined,
  disabledBreaks: [],
  bookmarks: [],
  view: { breaks: [], watch: [], memory: "0x20000000" },
  groupPage: "Project",
  lastProbe: undefined,
  modal: undefined,
  selection: undefined,
  diff: undefined,
  svnMode: "local" as const,
  pendingBuild: undefined
})
export const useIDE = create<State>(() => ({
  ...empty(),
  visiblePanels: [],
  busy: "",
  error: "",
  status: tr("就绪", "Ready"),
  find: "",
  searchHistory: [],
  queue: [],
  autoTest: false,
  hint: ""
}))
export const get = useIDE.getState,
  set = useIDE.setState
export const target = (p?: Project) => p?.targets.find((t) => t.id === p.active)
export const doc = () => get().docs.find((d) => d.file === get().active)
export const nameOf = (file: string) => file.split(/[\\/]/).pop() || file
// IDE 移除后编辑器/停靠视图不再存在；保留最小结构签名供未删除的共享工具做空操作。
type EditorBridge = {
  trigger?: (source: string, handler: string, payload: unknown) => void
  getModel?: () => { getWordAtPosition?: (pos: { lineNumber: number; column: number }) => { word?: string } | undefined } | null
}
type DockBridge = {
  getPanel?: (id: string) => { api: { setSize: (size: { height: number }) => void } } | undefined
}
export const env: {
  editor?: EditorBridge
  dock?: DockBridge
  show?: (id: WindowId, hide?: boolean) => void
  reset?: () => void
  reveal?: () => void
  flush?: () => void
  refreshVersions?: () => void
} = {}
// 自动读取与其他工作区操作互斥。快速换页时等读取结束，仍用调用时的 token 核对项目。
let agentPageRead: Promise<void> | undefined
export async function invoke<K extends Op>(
  op: K,
  args: Request<K>,
  token = get().p?.token || ""
): Promise<Result<K>> {
  while (agentPageRead && op !== "cancel" && !op.startsWith("agent")) await agentPageRead
  const result = window.ambai.call(op, args, token)
  const pageRead = op === "svnStatus" || op === "copyHistory" || op === "platform" ||
    (op === "schematic" && !Object.keys(args).length)
  if (pageRead && document.documentElement.dataset.mode === "agent") {
    const clear = () => { if (agentPageRead === pending) agentPageRead = undefined }
    const pending: Promise<void> = result.then(clear,clear)
    agentPageRead = pending
  }
  return result
}
export function error(e: unknown) {
  const message = String(e)
    .replace(/^Error: Error invoking remote method '[^']+': (Error: )?/, "")
    .replace(/^Error: /, "")
  const visible = document.documentElement.dataset.mode === "agent" ? message : debugReason(message)
  set({ error: visible, status: visible, busy: "" })
}
export function safe(fn: () => unknown) {
  try {
    Promise.resolve(fn()).catch(error)
  } catch (e) {
    error(e)
  }
}
export function show(id: WindowId) {
  env.show?.(id)
}
export function modal(name?: Modal) {
  set({ modal: name, error: "" })
}
export function projectItem(
  action: import("../shared/target").ItemAction,
  item: import("../shared/target").Item = {},
  page?: "工具"
) {
  set({ projectItem: { action, item, page }, modal: "projectItem", error: "" })
}
export function closeProject() {
  guard(async () => {
    saveWorkspace()
    await invoke("closeProject", {})
    resetNavigation()
    set({
      ...empty(),
      p: undefined,
      review: undefined,
      status: tr("未打开工程", "No project open"),
      busy: "",
      error: "",
      queue: [],
      autoTest: false,
      find: "",
      searchHistory: []
    })
  })
}
export function log(s: string) {
  set((a) => ({ log: (a.log + s + "\n").slice(-600000) }))
}
export function scope(p: Project) {
  return p.uid + "|" + p.root.toLowerCase() + "|" + p.active
}
export function readLocal<T>(k: string, fallback: T): T {
  try {
    const v = localStorage.getItem("next." + k)
    return v ? JSON.parse(v) : fallback
  } catch {
    return fallback
  }
}
export function put(k: string, v: unknown) {
  localStorage.setItem("next." + k, JSON.stringify(v))
}
export function saveWorkspace() {
  const { p, view, disabledBreaks, bookmarks, docs, active } = get()
  if (p)
    put("workspace." + scope(p), { view, disabledBreaks, bookmarks, files: docs.map((d) => d.file), active })
}
export function confirmAction(
  title: string,
  message: string,
  ok: string,
  action: () => void,
  discard?: () => void
) {
  set({ confirm: { title, message, ok, action, discard } })
}
export async function records() {
  const p = get().p
  if (!p) return
  const history = await invoke("records", {})
  if (get().p?.token === p.token) set({ records: history })
}
export async function openFile(file: string, line?: number, column = 1) {
  const { p, docs } = get()
  if (!p || !file) return
  if (!docs.some((d) => d.file === file)) {
    const data = await invoke("read", { file })
    if (get().p?.token !== p.token) return
    set((a) => ({
      docs: a.docs.some((d) => d.file === file)
        ? a.docs
        : [...a.docs, { ...data, draft: data.text, dirty: false }]
    }))
  }
  set({ active: file, selection: line ? { file, line, column } : undefined, error: "" })
  saveWorkspace()
  if (line) setTimeout(() => env.reveal?.(), 10)
}
export function draft(file: string, text: string) {
  set((a) => ({
    docs: a.docs.map((d) =>
      d.file === file
        ? { ...d, draft: text, dirty: text.replaceAll("\r\n", "\n") !== d.text.replaceAll("\r\n", "\n") }
        : d
    )
  }))
  queueDraft(file)
}
const pendingDrafts = new Map<string, number>()
function queueDraft(file: string) {
  const token = get().p?.token
  clearTimeout(pendingDrafts.get(file))
  pendingDrafts.set(
    file,
    window.setTimeout(() => {
      pendingDrafts.delete(file)
      const d = get().docs.find((x) => x.file === file)
      if (!d || token !== get().p?.token) return
      safe(() => invoke("journal", d.dirty ? { file, digest: d.digest, draft: d.draft } : { file }, token))
    }, 260)
  )
}
export async function clearDraft(file: string) {
  clearTimeout(pendingDrafts.get(file))
  pendingDrafts.delete(file)
  await invoke("journal", { file })
}
export async function save(file = get().active) {
  const d = get().docs.find((d) => d.file === file)
  if (!d?.dirty) return
  const token = get().p?.token
  try {
    const data = await invoke("save", { file, text: d.draft, digest: d.digest })
    if (get().p?.token !== token) return
    set((a) => ({
      docs: a.docs.map((x) => (x.file === file ? { ...data, draft: x.draft, dirty: x.draft !== d.draft } : x)),
      status: tr("已保存 ", "Saved ") + file
    }))
    if (get().docs.find((x) => x.file === file)?.dirty) queueDraft(file)
  } catch (e) {
    if (get().p?.token !== token) return
    if (String(e).includes("磁盘") || String(e).includes("外部修改")) {
      const disk = await invoke("read", { file })
      set({ diff: { file, original: disk.text, candidate: d.draft, digest: disk.digest }, modal: "conflict" })
    }
    throw e
  }
}
export async function saveAll() {
  for (const d of get().docs) if (d.dirty) await save(d.file)
  requireSaved()
}
function requireSaved() {
  if (get().docs.some((d) => d.dirty)) throw Error(tr("草稿仍在变化，请保存后重试", "Changes are still pending. Save and retry."))
}
export function guard(run: () => unknown, docs = get().docs) {
  const dirty = docs.filter((d) => d.dirty)
  if (!dirty.length) {
    safe(run)
    return
  }
  confirmAction(
    tr("未保存的修改", "Unsaved Changes"),
    dirty.map((d) => d.file).join("\n"),
    tr("保存并继续", "Save and Continue"),
    () =>
      safe(async () => {
        for (const d of dirty) await save(d.file)
        await run()
      }),
    () =>
      safe(async () => {
        for (const d of dirty) await clearDraft(d.file)
        await run()
      })
  )
}
export function closeDoc(file = get().active) {
  const d = get().docs.find((x) => x.file === file)
  if (!d) return
  guard(() => {
    const docs = get().docs.filter((x) => x.file !== file)
    set({ docs, active: get().active === file ? docs.at(-1)?.file || "" : get().active, selection: undefined })
    saveWorkspace()
  }, [d])
}
export async function load(p: Project, keep = false) {
  const previous = get()
  resetNavigation()
  const stored = readLocal("workspace." + scope(p), {
    view: { breaks: [], watch: [], memory: "0x20000000" } as DebugView,
    disabledBreaks: [] as string[],
    bookmarks: [] as { file: string; line: number }[],
    files: [] as string[],
    active: ""
  })
  // 仅重新打开工作区时应用恢复选项，保留本次设置的断点。
  if (!keep) {
    const prefs = debugPreferences(p)
    if (!prefs.restoreBreaks) { stored.view.breaks = []; stored.view.dataBreaks = []; stored.disabledBreaks = [] }
    if (!prefs.restoreWatch) Object.assign(stored.view, { watch:[], watch2:[], expanded:[] })
    if (!prefs.restoreMemory) Object.assign(stored.view, { memory:"0x20000000", pages:[] })
  }
  const t = target(p)
  const selection = t?.groups.flatMap((g) => g.files) || []
  const first =
    selection.find((f) => /^main\.c(pp)?$/i.test(nameOf(f))) ||
    selection.find((f) => /\.[ch]$/i.test(f)) ||
    p.files.find((f) => /main\.c$/i.test(f))
  const valid = p.files.filter((f) => !selection.length || selection.includes(f))
  const saved = stored.files.filter((f) => p.files.includes(f)).slice(-20)
  const recovered = await invoke("recovery", {}, p.token)
  for (const r of recovered) if (!saved.includes(r.file)) saved.push(r.file)
  const files = keep && valid.includes(previous.active) ? [...new Set([...saved, previous.active])] : saved
  set({
    ...empty(),
    busy: "",
    error: "",
    status: t ? t.label : tr("请选择目标", "Select a Target"),
    p,
    view: stored.view,
    disabledBreaks: stored.disabledBreaks,
    bookmarks: stored.bookmarks,
    debug: undefined,
    review: undefined,
    autoTest: false,
    find: "",
    searchHistory: readLocal("searchHistory." + scope(p), [])
  })
  for (const f of files.length ? files : first ? [first] : []) {
    if (get().p?.token !== p.token) return
    try {
      await openFile(f)
    } catch (e) {
      log(String(e))
    }
  }
  if (get().p?.token !== p.token) return
  const active = keep && valid.includes(previous.active) ? previous.active : stored.active
  if (active && get().docs.some((d) => d.file === active)) set({ active })
  const restored: string[] = [],
    conflicts: string[] = []
  for (const r of recovered) {
    const d = get().docs.find((x) => x.file === r.file)
    if (!d) continue
    if (d.text.replaceAll("\r\n", "\n") === r.draft.replaceAll("\r\n", "\n")) {
      await clearDraft(d.file)
      continue
    }
    if (d.digest !== r.digest) conflicts.push(r.file)
    restored.push(r.file)
    set((a) => ({
      docs: a.docs.map((x) => (x.file === r.file ? { ...x, draft: r.draft, digest: r.digest, dirty: true } : x))
    }))
  }
  if (restored.length)
    set({
      status: tr("已恢复 " + restored.length + " 份未保存草稿", "Unsaved drafts restored: " + restored.length),
      error: conflicts.length ? tr("磁盘文件也已变化，请先比较。", "Files changed on disk. Compare first: ") + conflicts.join(tr("、", ", ")) : ""
    })
  for (const issue of [...p.issues, ...(t?.issues || [])]) log(issue)
  if (!t && p.targets.length) modal("select")
  saveWorkspace()
  await records()
  set({ host: await invoke("host", {}) })
}
export async function open(args: Request<"open">) {
  saveWorkspace()
  set({ busy: tr("读取工程", "Opening project"), error: "" })
  try {
    const p = await invoke("open", args)
    if (p) await load(p)
  } finally {
    set({ busy: "" })
  }
}
export async function choose(id: string) {
  saveWorkspace()
  set({ busy: tr("切换目标", "Switching target") })
  try {
    await load(await invoke("select", { target: id }), true)
  } finally {
    set({ busy: "" })
  }
}
export function switchLanguage() {
  guard(async () => {
    env.flush?.()
    saveWorkspace()
    await invoke("uiLanguage", { language: english ? "zh-CN" : "en" })
  })
}
let starting = true
export async function start() {
  const host = await invoke("host", {})
  set({ host })
  try {
    if (!(await receiveProject())) await open({ source: "restore" })
  } finally {
    starting = false
    await receiveProject()
  }
}
async function receiveProject() {
  const next = await invoke("handoff", {})
  if (!next) return false
  const { p, busy, confirm, debug, modal } = get()
  if (sameProject(next, p) && p?.active === next.target) {
    return true
  }
  if (busy || debug || confirm || modal) {
    set({ error: tr("请先结束当前操作，再从 Agent 打开工程。", "Finish the current operation and open the project from Agent again.") })
    return true
  }
  guard(async () => {
    saveWorkspace()
    set({ busy: tr("读取工程", "Opening project"), error: "" })
    try {
      const { entry, root, uid, target } = next
      const current = await invoke("openHandoff", { entry, root, uid, target })
      await load(current)
    } finally {
      set({ busy: "" })
    }
  })
  return true
}

// 只更新未改动的文档。等待读盘期间新敲入的内容也须保留。
async function syncFiles(files: string[]) {
  const { p, docs } = get()
  if (!p) return
  const key = (file: string) => file.replaceAll("\\", "/").toLowerCase()
  const paths = new Set(files.map(key))
  for (const d of docs) {
    if (!paths.has(key(p.root + "/" + d.file)) || d.dirty) continue
    const disk = await invoke("read", { file: d.file }, p.token)
    if (get().p?.token !== p.token) return
    if (d.digest !== disk.digest)
      set(s => ({docs:s.docs.map(x => x === d && !x.dirty ? { ...disk, draft:disk.text, dirty:false } : x)}))
  }
}

// Agent 工具页只持有工程和记录，从不恢复、保存或覆盖 IDE 的编辑工作区。
export async function useToolProject(p?: Project, svnMode: State["svnMode"] = "local") {
  set({ ...empty(), p, svnMode, busy: "", error: "", debug: undefined, review: undefined,
    status: p ? target(p)?.label || "请选择目标" : "普通对话" })
  if (p) await records()
}
export const replayBusy = tr("正在运行软件回归", "Running software regression")
export async function replay(negative = false) {
  const token = get().p?.token
  show("tests")
  set({ busy: replayBusy, error: "" })
  try {
    const r = await invoke("replay", { negative }, token)
    if (get().p?.token !== token) return r
    log(
      replayText(r) +
        " · " +
        r.scope +
        " · " +
        r.cases.filter((c) => c.ok).length +
        "/" +
        (r.cases.length + (r.notRun || 0))
    )
    await records()
    if (get().p?.token === token) set({ status: tr("软件回归 · ", "Software regression · ") + replayText(r) })
    return r
  } finally {
    if (get().p?.token === token) set({ busy: "" })
  }
}
// 仅在本次 IDE 会话保留每个工程和目标最近一次确认的输入。
const buildInputs = new Map<string, string>()
export async function runBuild(action: BuildAction = "build", approve = false, file?: string, after?:()=>Promise<void>) {
  const { p, active, busy } = get(),
    t = target(p)
  if (!p || !t) return modal("select")
  if (busy || get().debug) throw Error(tr("请先停止任务或退出调试", "Stop the task or exit debugging first."))
  const source = file || active
  const pending = approve ? get().pendingBuild : undefined
  const continuation=pending?.after??after
  if (approve && (!pending || pending.target !== t || pending.action !== action || pending.file !== source)) return
  const stale = () =>
    get().p?.token !== p.token || (approve && (get().modal !== "trust" || get().pendingBuild !== pending))
  const id = scope(p)
  const expected = pending?.key ?? buildInputs.get(id)
  const ask = (key: string) => {
    const changed = expected !== undefined && expected !== key
    set({
      modal: "trust",
      pendingBuild: { target: t, action, file: source, key, after:continuation },
      error: changed ? tr("构建输入已变化，请重新核对后确认。", "Build inputs changed. Review and confirm again.") : ""
    })
  }
  set({ busy: tr("核对构建输入", "Checking build inputs"), error: "" })
  let b: Build
  try {
    const key = await invoke("buildKey", {}, p.token)
    if (stale()) return
    // 人工编译直接执行。保留独立清理确认，脚本或配置变化时重新核对。
    if ((expected !== undefined && key !== expected) || (!approve && action === "clean")) return ask(key)
    if (get().docs.some((d) => d.dirty)) {
      await saveAll()
      if (stale()) return
      const saved = await invoke("buildKey", {}, p.token)
      if (stale()) return
      if (saved !== key) return ask(saved)
      requireSaved()
    }
    buildInputs.set(id, key)
    show("output")
    set({
      busy: tr("构建 ", "Building ") + t.label,
      log: "",
      diagnostics: [],
      modal: undefined,
      pendingBuild: undefined,
      status: tr("正在构建…", "Building...")
    })
    b = await invoke("build", { action, file: source || undefined, trustedKey: key }, p.token)
    set({
      diagnostics: b.issues,
      status: (b.passed ? tr("构建完成", "Build complete") : tr("构建失败", "Build failed")) + " · " + b.warnings + tr(" 条警告", " Warning(s)")
    })
    await records()
  } finally {
    if (get().p?.token === p.token) set({ busy: "" })
  }
  if (!b.passed) {
    set({ queue: [], autoTest: false })
    return
  }
  if (get().queue.length) {
    const [next, ...rest] = get().queue
    set({ queue: rest })
    await choose(next)
    await runBuild("build")
  } else if (get().autoTest && ["build", "rebuild"].includes(action)) {
    set({ autoTest: false })
    await replay()
  } else if (continuation && get().p?.token===p.token && !get().debug && !get().busy && !get().modal) {
    requireSaved()
    await continuation()
  }
}
export const debugDefaults = {
  mode:"keil", stopAtMain:true, hardwareMain:true,
  restoreBreaks:true, restoreWatch:true, restoreMemory:true
}
export function debugPreferences(p:Project) {
  return {...debugDefaults, ...readLocal("debugStart."+scope(p), {})}
}
export function viewForDebug() {
  const { view, disabledBreaks } = get()
  return { ...view, dataBreaks:view.dataBreaks?.filter(b=>!disabledBreaks.includes("data:"+b.name)), breaks: view.breaks.filter((b) => !disabledBreaks.includes(b.file + ":" + b.line)) }
}
export async function debugAction(command:"hover"|"periodic"|"writeWatch",options:{expression?:string;prior?:string;value?:string;enabled?:boolean}){
  const {debug}=get()
  if(!debug)throw Error(tr("调试已结束","Debug session ended"))
  return invoke("control",{...viewForDebug(),command,session:debug.id,pause:debug.pause,...options})
}
export async function control(command: DebugCommand, frame?: number) {
  const { active, line, debug } = get()
  if (!debug) return
  await invoke("control", {
    command,
    session: debug.id,
    ...viewForDebug(),
    file: active || undefined,
    line,
    frame: frame ?? debug.selectedFrame,
    pause: debug.pause
  })
}
export function changeView(patch: Partial<DebugView>) {
  const { view, debug } = get()
  set({ view: { ...view, ...patch } })
  saveWorkspace()
  if (debug?.status === "paused") safe(() => control("inspect"))
  else if(debug?.periodic&&debug.status==="running")safe(()=>debugAction("periodic",{enabled:true}))
}
export function addWatch(name: string, kind: "watch" | "watch2") {
  const list = get().view[kind] || []
  const value = name.trim()
  if (!value || value.length > 160) throw Error(tr("请输入 1–160 个字符的监视表达式", "Enter a watch expression of 1–160 characters."))
  if (!isWatch(value)) throw Error(tr("仅支持变量、字段或固定数组下标，未添加到监视。", "Watch not added. Only variables, fields and constant array indices are supported."))
  if (list.includes(value)) return
  if (list.length >= 64) throw Error(tr("每个监视窗口最多 64 个表达式", "Each Watch window supports up to 64 expressions."))
  changeView({ [kind]: [...list, value] })
}
export function togglePoint(kind: "bookmark" | "break" | "enable" = "break", line = get().line) {
  const { active: file, view, bookmarks, debug, disabledBreaks } = get()
  if (!file) return
  if (debug && kind !== "bookmark" && debug.status !== "paused") {
    set({ status: tr("请先暂停程序，再修改断点", "Halt execution before changing breakpoints.") })
    return
  }
  const list = kind === "bookmark" ? bookmarks : view.breaks
  const next = list.filter((b) => b.file !== file || b.line !== line)
  const key = file + ":" + line
  if (kind === "enable") {
    if (list.length === next.length) return
    set({
      disabledBreaks: disabledBreaks.includes(key)
        ? disabledBreaks.filter((k) => k !== key)
        : [...disabledBreaks, key]
    })
  } else {
    if (next.length === list.length) next.push({ file, line })
    if (kind === "bookmark") set({ bookmarks: next })
    else set({ view: { ...view, breaks: next }, disabledBreaks: disabledBreaks.filter((k) => k !== key) })
  }
  saveWorkspace()
  if (kind !== "bookmark" && debug?.status === "paused") safe(() => control("breakpoints"))
}
export function debugEvent(s: DebugSnapshot) {
  const active = get().debug
  if (active && (active.id !== s.id || active.sequence >= s.sequence)) return
  if (get().debug?.mode !== s.mode || s.status === "closed") env.flush?.()
  if (s.status === "closed") {
    const lost = s.result === "lost"
    set({
      debug: undefined,
      busy: "",
      status: debugReason(s.reason),
      ...(lost ? { error: debugReason(s.reason) } : {})
    })
    log(s.reason)
    return
  }
  set({ debug: s, busy: "", status: debugReason(s.reason) })
  if (s.status === "paused") {
    const f = s.frames[s.selectedFrame || 0]
    if (
      f?.file &&
      (active?.pause !== s.pause || active?.status !== "paused" || active.selectedFrame !== s.selectedFrame)
    )
      safe(() => openFile(f.file, f.line))
    if (s.errors.length) log(s.errors.join("\n"))
  }
}
export async function startDebug(o: DebugOptions) {
  await saveAll()
  set({
    busy: tr("启动调试", "Starting debugger"),
    error: "",
    modal: undefined
  })
  try {
    // 快照只走事件流，避免迟到的命令响应复活已经断开的会话。
    await invoke("debug", { ...o, ...viewForDebug() })
  } catch (e) {
    set({ debug: undefined })
    throw e
  } finally {
    set({ busy: "" })
  }
}
export function quit(exitFrom?:"agent"|"ide") {
  if (get().busy || get().debug) {
    confirmAction(
      tr("退出 AmbAI Next P4 目标选项版", "Exit AmbAI Next P4"),
      tr("先停止当前任务和调试会话，再检查未保存的修改。", "Stop active tasks and debugging before checking for unsaved changes."),
      tr("停止并继续", "Stop and Continue"),
      () =>
        safe(async () => {
          if (get().debug) await control("exit")
          if (get().busy) await invoke("cancel", {})
          if (!get().busy) quit(exitFrom)
        })
    )
    return
  }
  guard(() => {
    saveWorkspace()
    return invoke("close", {exitFrom})
  })
}
export function events() {
  return window.ambai.subscribe((e) => {
    if (e.type === "close") return quit(e.message==="agent"?"agent":"ide")
    if (!starting && e.type === "handoff" && document.documentElement.dataset.mode === "ide") return safe(receiveProject)
    if (e.type === "tools") return safe(async () => set({host:await invoke("host",{})}))
    if (e.token !== get().p?.token) return
    if (e.type === "inspectDrafts") return safe(() => invoke("dirtyFiles", {
      files: get().docs.filter(d => d.dirty).map(d => d.file), request:e.message
    }))
    if (e.type === "sync") return safe(() => syncFiles(JSON.parse(e.message)))
    if (e.type === "records") return safe(records)
    if (e.type === "log") log(e.message)
    if (e.type === "progress" && e.progress) {
      const v = e.progress
      const current = get().progress
      if (current?.kind === v.kind)
        set({
          progress: v.pending
            ? { ...current, pending: v.row }
            : { kind: v.kind, total: v.total, rows: [...current.rows, v.row] }
        })
    }
    if (e.type === "debug" && e.debug) debugEvent(e.debug)
    if (e.type === "error") error(e.message)
  })
}
interface Place {
  file: string
  line: number
  column: number
}
let back: Place[] = [],
  forward: Place[] = []
function resetNavigation() {
  back = []
  forward = []
}
function locationOfEditor() {
  const { active: file, line, column } = get()
  return { file, line, column }
}
export async function jump(place: Place) {
  if (get().active) back = [...back.slice(-98), locationOfEditor()]
  forward = []
  return openFile(place.file, place.line, place.column)
}
export function navigate(reverse: boolean) {
  const item = (reverse ? back : forward).pop()
  if (!item) {
    env.editor?.trigger?.("menu", reverse ? "cursorUndo" : "cursorRedo", null)
    return
  }
  if (get().active) (reverse ? forward : back).push(locationOfEditor())
  return openFile(item.file, item.line, item.column)
}

