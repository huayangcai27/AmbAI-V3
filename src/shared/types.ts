export interface Target {
  id: string
  backend: "AC5" | "AC6" | "GCC"
  name: string
  label: string
  project: string
  device: string
  pack: string
  cpu: string
  toolVersion: string
  flashOrigin?: number
  flashLength?: number
  /** 只用于显示目标配置，不作为下载范围或修改工程的输入。 */
  options?: import("./target").TargetOptions
  optimEdit?: { digest: string; offset: number; level: number; switches?: Record<string,{offset:number;value:boolean}> }
  groups: { name: string; files: string[]; componentFiles?: string[]; excludedFiles?: string[] }[]
  hooks: string[]
  issues: string[]
  binaryDir: string
  listingDir: string
  stem: string
  linker: string
  defines: string[]
  includes: string[]
  preset?: string
  configure?: string
  cmakeTarget?: string
  managed?: import("./target").Profile
  profileHash?: string
  components?: string[]
}
export interface Project {
  product?: import("./product").Product
  /** 同一原生工程未绑定到产品的目标，仅用于清理范围和产物路径核对。 */
  hiddenTargets?: Pick<Target,"id"|"backend"|"project"|"binaryDir"|"listingDir"|"stem"|"label">[]
  buildInputs?: string[]
  root: string
  uid: string
  entry: string
  file: string
  title: string
  targets: Target[]
  files: string[]
  readOnlyFiles?: Record<string, boolean>
  issues: string[]
  token: string
  active: string
}
export interface SourceFile {
  file: string
  readOnly?: boolean
  text: string
  encoding: "UTF-8" | "UTF-8 BOM" | "GBK"
  eol: "CRLF" | "LF" | "Mixed"
  digest: string
}
export interface Trace {
  file: string
  version: 1
  unit: number
  total: number
  valid: number
  badCrc: number
  exception: number
  other: number
  invalid: number
  min: number | null
  max: number | null
  sum: number
  points: [number, number][]
}
export interface Recovery {
  file: string
  digest: string
  draft: string
  time: string
}
export type ToolName = "python" | "uv4" | "svn" | "codex"
export type Tools = Record<ToolName, string>
export type BuildAction = "build" | "rebuild" | "translate" | "clean"
export interface Artifact {
  file: string
  hash: string
  bytes: number
}
export interface Diagnostic {
  rawLine?: string
  file: string
  line: number
  column: number
  text: string
}
export interface Build {
  id: string
  time: string
  action: BuildAction
  target: string
  tool: string
  config: string
  source: string
  root: string
  uid: string
  generation: string
  passed: boolean
  cancelled: boolean
  log: string
  issues: Diagnostic[]
  outputs: Artifact[]
  logFile: string
  warnings: number
  duration: number
}
export interface Check {
  name: string
  input: string
  expected: string
  actual: string
  ok: boolean
  elapsedMs?: number
  simulatedMs?: number
  startedAt?: string
  receivedAt?: string
  tx?: string
  rx?: string
  value?: number | null
  issue?: string
  step?: number
  attempt?: number
  observed?: boolean
  interrupted?: boolean
}
export interface Report {
  productReplay?: import("./productReplay").ReplayEvidence
  type: "replay" | "bench" | "simulation"
  plan: string
  scope: string
  passed: boolean
  cases: Check[]
  notRun?: number
  skipped?: { step: number; attempt: number; address: number; reason: string }[]
  id: string
  time: string
  target: string
  uid: string
  file: string
  buildId?: string
  source?: string
  generation?: string
  config?: string
  root?: string
  firmwareHash?: string
  replayId?: string
  binding?: "model" | "unverified"
  status?: "pass" | "fail" | "cancelled" | "blocked" | "observed"
  completedAt?: string
  retestOf?: string
  planHash?: string
  parameters?: Bench | { negative?: boolean }
  hostCheck?: {
    path: string
    sha256: string
    method: string
    compiler?: string
    case?: Check
    blocked?: string
  }
}
export interface BenchStep {
  address: number
  expected: number
  times: number
  timeout: number
  tolerance?: number
  observe?: boolean
}
export const faults = {
  normal: "无故障",
  timeout: "超时",
  crc: "CRC 校验错误",
  exception: "异常响应",
  wrongUnit: "站号错误",
  disconnect: "连接中断",
  short: "帧不完整",
  stale: "接收残留",
  partial: "请求发送不完整",
  split: "分段到达"
}
export type Injection = { fault: keyof typeof faults; at: number; delayMs: number }
export interface Bench extends BenchStep {
  port: string
  baud: number
  unit: number
  device: string
  procedure: string
  firmware: string
  additional?: BenchStep[]
  injection?: Injection
  retestOf?: string
}
export interface SavedPlan {
  hash: string
  saved: string
  parameters: Bench
}
export type BenchProgress = { kind: "simulation" | "bench"; total: number; row: Check; pending?: boolean }
import type { Blueprint } from "./blueprint"
export type { Blueprint }
export interface RegisterInfo {
  name: string
  address: string
  size: number | null
  access: string
  reset: string
  description: string
  readAction: string
  restricted?: string
  fields: { name: string; low: number; high: number; description: string; access: string }[]
}
export interface Catalog {
  file: string
  name: string
  version: string
  device: string
  svd: string
  components: string[]
}
export interface Svd {
  name: string
  file: string
  digest: string
  count: number
  warnings: string[]
  peripherals: { name: string; base: string; description: string; registers: RegisterInfo[] }[]
}
export interface SourcePoint {
  file: string
  line: number
  condition?: string
  hits?: number
}
export interface DataPoint {
  name: string
  access: "read" | "write" | "access"
}
export interface BreakpointState extends SourcePoint {
  data?: DataPoint
  boundLine?: number
  address?: string
  failure?: string
}
export interface Verification {
  checked: number
  total: number
  status: "pending" | "checking" | "matched" | "failed"
  image: string
}
export interface DebugRecord {
  id: string
  time: string
  ended: string
  target: string
  project: string
  root: string
  buildId?: string
  replayId?: string
  symbol?: Artifact
  device: string
  mode: DebugOptions["mode"]
  probe: string
  board: string
  speed: number
  link?: ProbeLink
  verification?: Verification
  result: "exit" | "lost" | "blocked" | "cancelled"
  reason: string
  events: { at: string; message: string }[]
  file: string
}
export interface DownloadRecord {
  id: string
  time: string
  ended: string
  file: string
  target: string
  root: string
  device: string
  board: string
  probe: string
  speed: number
  link?: ProbeLink
  buildId?: string
  replayId?: string
  firmware?: Artifact
  images?: { role:string; id:string; hex:Artifact }[]
  status: "cancelled" | "blocked" | "unconfirmed" | "completed"
  reason: string
  directory?: string
}
export interface DebugValue {
  name: string
  value: string
  type?: string
  children?: DebugValue[]
  count?: number
  issue?: string
  changed?: boolean
  expression?: string
}
export interface MemoryPage {
  resolved?: number
  base: string
  data: string
  issue?: string
}
export interface DebugSnapshot {
  sampled?: number
  periodic?: boolean
  hoverValue?: DebugValue
  ramEdit?: boolean
  canReset?: boolean
  speed?: number
  id: string
  sequence: number
  points: BreakpointState[]
  verification?: Verification
  result?: DebugRecord["result"]
  mode: "keil"
  status: "starting" | "running" | "paused" | "closing" | "closed"
  reason: string
  frames: { func: string; address: string; file: string; line: number }[]
  registers: DebugValue[]
  watch: DebugValue[]
  watch2?: DebugValue[]
  locals?: DebugValue[]
  selectedFrame?: number
  pages?: MemoryPage[]
  pause?: number
  memory: string
  memoryBase?: string
  memoryIssue?: string
  assembly: string[]
  instructions?: { address: string; opcode: string; inst: string; file: string; line: number }[]
  pc: string
  errors: string[]
}
export interface ModelInputs {
  sht30?: { temperature: number; humidity: number }
  rn7302?: { index: number; value: number }
}
export type ProbeLink="SWD"|"JTAG"
export type ProbeSettings={probe:string;speed:number;link?:ProbeLink;protectedRanges?:string;runAfter?:boolean}
export interface DebugOptions {
  link?: ProbeLink
  mode: "keil"
  board?: string
  device: string
  probe: string
  speed: number
  platform: string
  normal?: boolean
  stopAtMain: boolean
  inputs?: ModelInputs
}
export interface DebugView {
  watch: string[]
  watch2?: string[]
  expanded?: string[]
  pages?: string[]
  memory: string
  breaks: SourcePoint[]
  dataBreaks?: DataPoint[]
}
export type DebugCommand =
  | "writeWatch" | "hover" | "periodic"
  | "run"
  | "reset"
  | "pause"
  | "into"
  | "over"
  | "out"
  | "exit"
  | "inspect"
  | "cursor"
  | "breakpoints"
  | "nextStatement"
export interface Symbols {
  operation:
    | "definition"
    | "declaration"
    | "references"
    | "hover"
    | "completion"
    | "callers"
    | "callees"
    | "symbols"
  file: string
  line: number
  column: number
  draft: string
  query?: string
}
export type SymbolResult = {
  locations?: Diagnostic[]
  hint?: string
  items?: { label: string; insert: string; detail: string }[]
}
export interface Host {
  version: string
  buildLabel?: string
  localIcons?: Record<string, string>
  recent: string[]
  tools: Tools
  sample: string
  data: string
  previous?: string
}
export type RequestMap = import("./agent").AgentRequest &
  import("./product").ProductRequest &
  import("./publicTools").PublicToolRequest &
  import("./sharedResources").SharedResourceRequest &
  import("./agentKnowledge").KnowledgeRequest &
  import("./svn").VersionRequest &
  import("./review").ReviewRequest & {
    host: [{}, Host]
    environment: [{}, { name: string; issues: string[]; detail?: string }[]]
    projectDocs: [import("./projectDocs").DocOp, import("./projectDocs").DocResult]
    projectMetrics: [{}, import("./projectMetrics").ProjectMetrics]
    manageProject: [import("./agent").AgentProject & { enter?: boolean }, Project]
    uiLanguage: [{ language?: "en" | "zh-CN" }, "en" | "zh-CN"]
    newProject: [{ name: string; target: string }, Project | null]
    closeProject: [{}, void]
    keilOptimize: [{ levels: number[]; switches?: Record<string,boolean>[] }, Project]
    configure: [{ draft: import("./target").Profile; copy?: boolean; newFile?: string }, Project]
    buildDocument: [{ kind: "map" | "log"; id: string }, string]
    open: [
      { source: "file" | "drop" | "folder" | "sample" | "recent" | "restore" | "refresh"; entry?: string },
      Project | null
    ]
    select: [{ target: string; temporary?: boolean }, Project]
    materials: [import("./materials").MaterialRequest, import("./materials").Material[] | import("./materials").MaterialChanges | import("./materials").MaterialPreview | null]
    projectRules: [Record<string, never>, SourceFile | null]
    projectRulesSave: [{ digest: string | null; text: string }, SourceFile]
    read: [{ file: string; resource?: true }, SourceFile]
    projectResources: [{}, { files: string[]; truncated: boolean; skipped: number }]
    projectReveal: [{ file: string }, void]
    save: [{ file: string; text: string; digest: string }, SourceFile]
    find: [{ term: string }, Diagnostic[]]
    create: [{ file: string }, Project]
    journal: [{ file: string; digest?: string; draft?: string }, void]
    recovery: [{}, Recovery[]]
    language: [Symbols, SymbolResult]
    draftCheck: [{file:string;digest:string;text:string}, Diagnostic[]]
    probeList: [{preferred?:string}, {probes:string[];selected?:string}]
    debugReplay: [{},string]
    download: [ProbeSettings & {device:string; board:string; compareFirst?:boolean;stopAtMain?:boolean}, string]
    downloads: [{}, DownloadRecord[]]
    downloadReady: [{symbolsOnly?:boolean}, boolean]
    buildKey: [{}, string]
    build: [{ action: BuildAction; file?: string; trustedKey: string }, Build]
    /** 阶段 2 新增：Keil 驱动单入口 IPC（统一封套）。 */
    keilStatus: [{}, import("./keilDriver").KeilResult<import("./keilDriver").KeilStatusData>]
    keilBuild: [{ action?: "build" | "rebuild" | "clean" }, import("./keilDriver").KeilResult<Build>]
    keilFlash: [{}, import("./keilDriver").KeilResult<unknown>]
    keilReadBuildLog: [{ path?: string }, import("./keilDriver").KeilResult<{ path: string; text: string; diagnostics: unknown[] }>]
    keilProjectTree: [{}, import("./keilDriver").KeilResult<Record<string, unknown>>]
    /** 阶段 3：只读调试会话面板与调试计划。 */
    keilDebugSnapshot: [
      { variables?: string[]; memory?: { address: string | number; length: number } },
      import("./keilDriver").KeilResult<Record<string, unknown>>
    ]
    keilDebugControl: [
      { command: "enter" | "exit" | "run" | "pause" | "reset" | "step"; kind?: "instruction" | "into" | "out" | "hll" },
      import("./keilDriver").KeilResult<unknown>
    ]
    keilPlanRun: [{ plan: unknown }, import("./keilDriver").KeilResult<Record<string, unknown>>]
    /** §6.1 检查点查看与逐轮回滚。 */
    checkpoints: [{ taskId?: string }, import("./keilDriver").KeilResult<import("./checkpoints").CheckpointSummary[]>]
    checkpointReview: [{ taskId: string; roundId: string; file?: string }, import("./keilDriver").KeilResult<import("./checkpoints").CheckpointReview>]
    checkpointRollback: [{ taskId: string; roundId: string } & import("./checkpoints").CheckpointSelection, import("./keilDriver").KeilResult<import("./checkpoints").RollbackResult>]
    permissionMode: [{ mode?: import("./permissions").PermissionMode }, { mode: import("./permissions").PermissionMode }]
    permissionRules: [{}, import("./permissions").PermissionPolicyView]
    permissionRulesSave: [{ text: string; digest: string | null }, import("./permissions").PermissionPolicyView]
    cancel: [{}, boolean]
    repairTools: [{apply?:Partial<Tools>},Partial<Tools>]
    tools: [{ name: ToolName; reset?: boolean }, Tools]
    replay: [{ negative?: boolean }, Report]
    bench: [Bench, Report]
    simulation: [Bench, Report]
    plans: [{ kind: "bench" | "simulation" }, SavedPlan[]]
    savePlan: [{ kind: "bench" | "simulation"; parameters: Bench }, SavedPlan[]]
    report: [{ id: string }, Report]
    ports: [{}, { name: string; label: string }[]]
    records: [{}, { builds: Build[]; reports: Report[] }]
    folder: [{ kind: "logs" | "root" | "backups" | "reports" | "data" }, void]
    getBlueprint: [{}, Blueprint]
    setBlueprint: [Blueprint, Blueprint]
    theme: [{ json?: string }, string | null]
    close: [{exitFrom?:"agent"|"ide"}, void]
    window: [{ kind: "min" | "max" | "quit" | "exit" }, void]
    debug: [DebugOptions & DebugView, DebugSnapshot]
    debugHistory: [{}, DebugRecord[]]
    control: [
      DebugView & {
        command: DebugCommand
        expression?: string
        value?: string
        prior?: string
        enabled?: boolean
        session?: string
        file?: string
        line?: number
        frame?: number
        pause?: number
        planSequence?: number
      },
      DebugSnapshot
    ]
    assets: [{}, string[]]
    catalog: [{ action: "choose" | "current" | "forget" }, Catalog | null]
    svd: [{ file?: string; pack?: string; local?: boolean }, Svd]
    registerValue: [
      { pack: string; digest: string; peripheral: string; register: string; session: string; sequence: number },
      string
    ]
    trace: [{ mode: "file" | "sample"; unit: number }, Trace | null]
    help: [{}, void]
    clipboard: [{action:"write"|"read";text?:string}, void|string]
  }
export type Op = keyof RequestMap
export type Request<K extends Op> = RequestMap[K][0]
export type Result<K extends Op> = RequestMap[K][1]
export type AppEvent = {
  type: "inbox" | "log" | "error" | "menu" | "close" | "debug" | "external" | "progress" | "surface" | "handoff" | "agent" | "sync" | "records" | "inspectDrafts" | "tools"
  progress?: BenchProgress
  token: string
  message: string
  debug?: DebugSnapshot
}
export interface Bridge {
  droppedPath:(file:File)=>string
  call<K extends Op>(op: K, args: Request<K>, token: string): Promise<Result<K>>
  subscribe(cb: (e: AppEvent) => void): () => void
}
declare global {
  interface Window {
    ambai: Bridge
  }
}
