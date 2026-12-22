import type { Project } from "./types"
import type { Attachment, AttachmentInput } from "./attachments"
import type { AgentCatalog, AgentChoice } from "./agentCli"

export type Mode = "agent" | "ide"
export interface SelectionRef {
  hit?: {line:number;digest:string}
  file: string
  start: number
  end: number
  text: string
  dirty: boolean
}
/** 用户从既有对话中选入的原文，随本轮一起发送。 */
export interface MessageAnnotation {
  text: string
  source?: string
}
export interface Handoff extends Pick<Project, "entry" | "root" | "uid"> {
  target: string
  selection?: SelectionRef
  tool?: string
}
export type AgentOptions = AgentChoice & { isolated: boolean; review: boolean }
export const defaultOptions: AgentOptions = { model: "", effort: "", isolated: false, review: false }
export type AgentStatus =
  | "running"
  | "waiting"
  | "copy"
  | "interrupted"
  | "stopped"
  | "failed"
  | "done"
  | "idle"
export type ModelUsage = { input: number; output: number; cached?: number }
export type BranchView = { common: number; sides: { title: string; messages: AgentMessage[] }[] }
export interface TaskSummary {
  topicId?: string
  topicTitle?: string
  dispatchOnly?: boolean
  dispatchedBy?: string
  checks?: {title:string;state:JobState}[]
  usage?: ModelUsage & { calls: number; missing: number }
  pinned?:boolean
  archived?:boolean
  unread?:boolean
  parent?: string
  id: string
  title: string
  entry: string
  uid?: string
  root?: string
  target: string
  updated: string
  status: AgentStatus
  queued: number
}
export type Role = "用户" | "主助手" | "规划" | "实施" | "复核" | "验证" | "系统"
export type ModelProgress = {
  phase: "waiting" | "processing" | "thinking" | "writing" | "checking" | "finished" | "interrupted"
  summary: string
  reasoning?: string
  reasoningTokens?: number
  focus?: string
}
export interface AgentMessage {
  /** 主进程复核过的项目缓存来源。 */
  cacheHit?: "answer" | "fact"
  /** 由主进程按接待会话绑定。执行编号仍使用 dispatch / reportFor。 */
  topicId?: string
  topicTitle?: string
  topicAside?: boolean
  topicRevoked?: boolean
  topicCorrects?: string
  detail?: string
  dispatch?: string
  delivered?:Pick<TaskSummary,"title"|"usage"|"checks"|"status">
  reportFor?: string
  receipts?: import("./settings").Receipt[]
  thinking?: ModelProgress & { ended?: string }
  jobs?: JobRound
  stages?: string[]
  role: Role
  transient?: boolean
  text: string
  time: string
  /** 已写入原件的历史差异，用于本机显示，不作为后续模型上下文。 */
  changes?: AgentTask["changes"]
  evidence?: boolean
  attachments?: Attachment[]
  selections?: SelectionRef[]
  annotations?: MessageAnnotation[]
  refs?: string[]
  tool?: string
}
export type TaskGoal = { title: string; checks: { text: string; done: boolean }[]; state: "active"|"paused"|"ended" }
export interface AgentTask extends TaskSummary {
  contextUsage?:import("./contextUsage").ContextUsage
  retryable?: boolean
  goal?: TaskGoal
  plan?: { text: string; revision: string; reviewed: boolean; edits: boolean }
  options: AgentOptions
  currentOptions?: AgentOptions
  messages: AgentMessage[]
  queue: string[]
  changes: { file: string; before: string; after: string; written: boolean }[]
  copy?: string
  checkpoint?: string
  /** §6.1 本轮写入前的检查点标识，用于“回滚到本轮之前”。 */
  checkpointInfo?: { taskId: string; roundId: string; roundIndex: number }
  trial?: Pick<NonNullable<import("./agentChanges").ChangeSet["trial"]>, "impact" | "summary" | "ticket">
  /** §6.4/§6.3 工具调用记录：工具名、参数摘要、结果摘要、耗时与当时 Keil 状态快照。 */
  toolCalls?: {
    at: string
    tool: string
    args?: Record<string, unknown>
    ok?: boolean
    error_code?: string | null
    risk?: string
    state?: string
    summary?: string
    elapsedMs?: number
  }[]
}
export type DesktopPreferences = {
  boot:boolean
  tray:boolean
  resume:boolean
  startupIssue?:string
  unavailable?:boolean
}
export type AgentProject = Pick<Project, "uid" | "entry" | "title" | "root" | "active"> & {
  alias?: string
  pinned?: boolean
  archived?: boolean
}
type Identity = Pick<TaskSummary, "entry" | "uid" | "root">

// 同一路径重检出其他产品、同一产品另建副本时，都不可自动套用旧工程的会话。
export function sameProject(source: Identity, current?: Identity) {
  return !!source.uid && !!source.root && source.uid === current?.uid &&
    source.root === current.root && source.entry === current.entry
}

export function taskInProject(task: Identity, current?: Identity) {
  return task.entry ? sameProject(task, current) : !current
}
export interface AgentIndex {
  links?: Record<string,string[]>
  removedEntries?: string[]
  projects: AgentProject[]
  tasks: TaskSummary[]
}
export interface AgentExtensions {
  skills: string[]
  mcp: string[]
}
export type IssueRef = Pick<import("./product").Finding, "category" | "path" | "message" | "role">
export type IssueEvidence = IssueRef & { digest: string; text?: string }
export interface AgentDraft {
  recheck?: boolean
  supplementFor?: string
  goal?: TaskGoal
  expression?: import("./settings").Expression
  autoTitle?: boolean
  steps?: JobStep[]
  memory?: MemoryPreview
  evidence?: IssueEvidence
  text: string
  attachments: Attachment[]
  selections: SelectionRef[]
  annotations?: MessageAnnotation[]
  refs: string[]
  options: AgentOptions
  correct: boolean
  skill?: string
}
export type MemoryPreview = { id: string; digest: string; text?: string; title?: string }
export type JobStep = { question:string; needs:number[]; material:boolean }
export type TaskTrace={
  materials:{id:string;label:string;linked:boolean;issue?:string}[]
  releases:{revision:number;time:string;stem:string;batches:string[];documents:string[];files:string[];replays:string[]}[]
}
export interface ArtifactEntry {
  kind:"构建"|"交付"|"软件回放"|"仿真"|"实物测试"
  label:string
  status:string
  batch?:string
  time?:string
  file?:string
  bytes?:number
  copy?:string
  task?:string
  detail?:string
}
export type JobState = "waiting"|"running"|"done"|"failed"|"blocked"|"cancelled"|"paused"|"timeout"
export type JobRound = { id:string; automatic?:boolean; digest?:string; steps:(JobStep & {state:JobState; answer?:string})[] }
export type MemoryRange="任务"|"项目"|"系列"|"全局"
export type MemoryInfo={
  range?:MemoryRange; series?:string; task?:string; pinned?:boolean; subject?:string
  kind?:"方法"|"决定"|"偏好"|"经验"
}
export type MemoryItem = MemoryInfo & {
  id:string; title:string; time:string; origin?:AgentProject; fact?:string; location?:string
  revision?:number; batch?:string; reportId?:string; invalid?:string
}
export type MemoryQuery =
  | { action: "list"; global: boolean }
  | ({ action: "save"; id?: string; title: string; text: string; fact?: string; batch?:string; revision?:number } & MemoryInfo)
  | { action:"restore"; id:string; revision:number; from:number }
  | { action:"pin"; id:string; revision:number }
  | { action: "forget"; id: string; revision?:number }
  | { action: "preview"; id: string; global: boolean; task?:string }
export type MemoryView = {
  items?: MemoryItem[]
  history?: (MemoryItem & {text:string})[]
  facts?: { id: string; label: string; issue?: string }[]
  preview?: MemoryPreview
}
export type TaskAction = "stop" | "continue" | "approve" | "apply" | "verify" | "reject"
export interface SideConversation {
  messages: { role: "用户" | "助手"; text: string; time: string }[]
  pending?: string
  error?: string
}
export type AgentRequest = {
  agentRetrieve:[{query:string;history?:boolean;cancel?:boolean},import("./agentKnowledge").SearchResult]
  agentPassage:[{file:string;line:number;digest:string},{start:number;end:number;text:string}]
  agentDesktop: [{key?:"boot"|"tray"|"resume";enabled?:boolean},DesktopPreferences]
  agentIdeStyle: [{language?:"en"|"zh-CN"},"en"|"zh-CN"]
  agentStyleTrial: [{expression:import("./settings").Expression;text:string;model:string;effort:string},string]
  agentSearchHistory:[{query:string},string[]]
  agentActivity: [{},import("./settings").Activity[]]
  agentSpace: [import("./settings").SpaceRequest,import("./settings").Space]
  surface: [{}, { role: Mode; detached: boolean; welcome?: boolean; resume?: boolean; conversation?:string }]
  agentPopout: [{id:string}, void]
  conversation: [{action:"read"|"stop"}|{action:"send";text:string;correct:boolean}, AgentTask]
  handoff: [{}, Handoff | null]
  openHandoff: [Pick<Handoff, "entry" | "root" | "uid" | "target">, Project]
  dirtyFiles: [{ files: string[]; request?: string }, void]
  agentInbox: [import('./inbox').MailRequest, import('./inbox').MailView]
  agentIndex: [{}, AgentIndex]
  agentLearningAccount: [{action:"external";baseUrl:string;apiKey:string;model?:string}|{action:"logout"|"refresh"|"read"},
    {account?:import("./account").Account;retry:boolean;notice:string}]
  agentSupport: [import("./support").SupportCommand, import("./support").SupportView]
  agentLearning: [import("./learning").LearningRequest, import("./learning").LearningView]
  agentMemory: [MemoryQuery, MemoryView]
  agentTrace: [{task:string;material?:string;link?:boolean},TaskTrace]
  agentArtifacts: [{task?:string}, ArtifactEntry[]]
  agentOrganize: [{id:string;action:"rename"|"pin"|"unpin"|"read"|"unread"|"branch"|"archive"|"restore";title?:string;round?:{index:number;time:string}},TaskSummary]
  agentTask: [{ id: string }, AgentTask]
  agentSideStart: [Record<string, never>,AgentTask]
  agentCompare: [{ id: string }, BranchView]
  agentLink: [{ from: string; to: string; linked: boolean }, void]
  agentProject: [{ item: AgentProject; action: "pin"|"unpin"|"rename"|"archive"|"restore"|"remove"|"reveal"; alias?: string }, void]
  agentSide: [
    { id: string; action: "get" | "ask" | "stop" | "clear"; text?: string; model?: string; effort?: string },
    SideConversation
  ]
  agentOpenTask: [{ id: string }, Project]
  agentOptions: [{ id: string; options: AgentOptions }, void]
  agentGoal: [{ id:string; goal:TaskGoal },AgentTask]
  agentPlan: [{ id:string; revision:string; text:string; review:boolean },AgentTask]
  agentManual: [{id:string},{text:string;warning?:string}]
  agentWindows: [Record<string,never>,{id:string;name:string}[]]
  agentSnapshot: [import("./capture").CaptureBudget & import("./capture").CaptureWindow,import("./capture").CaptureResult]
  agentCapture: [import("./capture").CaptureBudget,import("./capture").CaptureResult]
  agentEditCapture: [import("./capture").CaptureBudget & {attachmentId:string},import("./capture").CaptureResult]
  /** 按标题筛选 Keil 窗口，编辑后的附件名保留标题和抓取时间。 */
  agentKeilWindows: [Record<string,never>,import("./capture").KeilCaptureMeta[]]
  agentKeilSnapshot: [import("./capture").CaptureBudget & import("./capture").CaptureWindow,import("./capture").CaptureResult]
  agentSend: [AgentDraft & { id?: string; companion?:boolean }, AgentTask]
  agentRuntime: [{action:string;id?:string;operation?:string;offset?:number;text?:string}, unknown]
  agentAction: [{ id: string; action: TaskAction; ticket?: string }, AgentTask]
  agentTransfer: [{ id: string; summary: string; attachments: string[] }, AgentTask]
  agentCatalog: [{}, AgentCatalog & AgentExtensionsState]
  agentEvidence: [IssueRef, IssueEvidence & { text: string }]
  agentLocalExtensions: [{}, Pick<AgentCatalog, "skills" | "mcp" | "warning">]
  agentAccount: [import("./account").AccountAction, import("./account").Account | "2fa" | undefined]
  agentExtensions: [AgentExtensions, AgentExtensions]
  agentAttachments: [{ files: AttachmentInput[] }, Attachment[]]
  agentReveal: [{ id: string }, void]
  agentReference: [{ id: string }, string]
}
export interface AgentExtensionsState {
  enabled: AgentExtensions
}
