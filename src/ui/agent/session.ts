import { create } from "zustand"
import type { AccountAction } from "../../shared/account"
import type {
  AgentProject,
  AgentDraft,
  AgentMessage,
  AgentTask,
  AgentIndex,
  AgentExtensions,
  TaskSummary,
  TaskAction,
  Handoff
} from "../../shared/agent"
import { defaultOptions, sameProject, taskInProject } from "../../shared/agent"
import type { Project, Result } from "../../shared/types"
import { get, set, invoke, events, useToolProject, records } from "../store"
import { toolItems } from "./toolItems"
import { dispatchedFrom } from "./taskInsights"

const emptyDraft = (task?: AgentTask): AgentDraft => ({
  text: "",
  refs: [],
  attachments: [],
  selections: [],
  annotations: [],
  options: task?.options || { ...defaultOptions,model:personal().model,effort:personal().effort,review:personal().plan },
  correct: false
})
import {natural,personal,personality,type SettingsPage} from "./personal"
export const defaultAssistantName = "A宝"
const assistantNameKey = "next.agent.globalAssistantName"
type State = {
  welcome?:boolean
  restored?:string
  assistantName: string
  assistant: boolean
  accountOpen: boolean | "switch" | "logout"
  settings: "" | SettingsPage
  index: AgentIndex
  task?: AgentTask
  catalog?: Result<"agentCatalog">
  draft: AgentDraft
  key: string
  sending: boolean
  opening: boolean
  detached: boolean
  page: string
  returnTo?: { project?: AgentProject; panel: string; maximized: boolean; lastPanel: string }
  panel: string
  deskHidden?: boolean
  deskTabs: string[]
  deskActive: string
  lastPanel: string
  maximized: boolean
  dialog: string
  after?: string
  error: string
  transfer?: { id: string; summary: string; attachments: string[] }
}
export const useAgent = create<State>(() => ({
  assistantName: defaultAssistantName,
  assistant: false,
  accountOpen: false,
  settings: "",
  index: { tasks: [], projects: [] },
  draft: emptyDraft(),
  key: crypto.randomUUID(),
  sending: false,
  opening: false,
  detached: false,
  page: "",
  panel: "",
  deskTabs: [],
  deskActive: "",
  lastPanel: "",
  maximized: false,
  dialog: "",
  error: ""
}))
export const current = useAgent.getState
export const update = useAgent.setState
// 显示名独立于模型账号，只用于界面与表达偏好。
export function renameAssistant(name: string) {
  const value = name.trim()
  if (!value) throw Error("请输入助理名称。")
  if (value === defaultAssistantName) localStorage.removeItem(assistantNameKey)
  else localStorage.setItem(assistantNameKey, value)
  update({ assistantName: value, error: "" })
}
// 草稿只保留未发送的文字、任务目标和计划模式，不恢复附件与工程授权。
const restored=new Map<string,string>()
const draftId=(group:string,key:string)=>"next.unsent.v1."+group+"."+key
function loadDraft(group:string,key:string,task?:AgentTask){
  const id=draftId(group,key)
  try{
    const item=JSON.parse(localStorage.getItem(id)||"null")
    if(typeof item?.text!=="string")return
    const d=emptyDraft(task)
    d.text=item.text
    if(task && typeof item.supplementFor==="string")d.supplementFor=item.supplementFor
    if(!task && item.goal && typeof item.goal.title==="string" && Array.isArray(item.goal.checks) && item.goal.checks.every((x:unknown)=>x&&typeof x==="object"&&"text" in x&&typeof x.text==="string"))d.goal=item.goal
    d.options={...d.options,review:!!item.review}
    restored.set(id,item.context?"已恢复草稿 · 附件、引用和任务上下文需重新添加，请确认后再发送":"已恢复草稿")
    return d
  } catch {return}
}
function forget(group:string,key:string){
  const id=draftId(group,key)
  restored.delete(id)
  localStorage.removeItem(id)
}
function persist(){
  const s=current(),d=s.draft
  const id=s.task?draftId("task",s.task.id):draftId(s.assistant?"assistant":"new",draftKey(s.returnTo?s.returnTo.project:get().p))
  const context=!!(d.attachments.length||d.selections.length||(d.annotations?.length||0)||d.refs.length||d.memory||d.evidence||d.steps||d.skill||s.restored?.includes("重新添加"))
  try{
    if(!d.text&&!context&&!d.goal){localStorage.removeItem(id);restored.delete(id)}
    else localStorage.setItem(id,JSON.stringify({text:d.text,review:d.options.review,context,goal:d.goal,supplementFor:s.task?d.supplementFor:undefined}))
  } catch {inform("本机空间不足，草稿未保存。")}
}
export function dismissDraft(discard=false){
  const s=current()
  const key=draftKey(get().p)
  const map=s.task?drafts:s.assistant?assistantDrafts:projectDrafts
  const group=s.task?"task":s.assistant?"assistant":"new"
  forget(group,s.task?.id||key)
  if(discard)map.delete(s.task?.id||key)
  update({restored:undefined,...(discard?{draft:{...emptyDraft(),options:s.draft.options}}:{})})
  persist()
}
const drafts = new Map<string, AgentDraft>()
const projectDrafts = new Map<string, AgentDraft>()
const draftKey = (p?: AgentProject) => JSON.stringify([p?.uid, p?.root, p?.entry, p?.active])
// 助理只保存会话指针和模型偏好。草稿、引用和附件不复制到其他会话。
const assistantDrafts = new Map<string, AgentDraft>()
const assistantKey = (p?:AgentProject) => "ambai.companion.v1."+draftKey(p)
function rememberDraft() {
  const s = current()
  if (s.task) drafts.set(s.task.id, s.draft)
  else {
    const key=draftKey(s.returnTo ? s.returnTo.project : get().p)
    ;(s.assistant ? assistantDrafts : projectDrafts).set(key,s.draft)
  }
}
let revision = 0
function format(e: unknown) {
  return String(e)
    .replace(/^Error: Error invoking remote method '[^']+': (Error: )?/, "")
    .replace(/^Error: /, "")
}
export function inform(e: unknown) {
  update({ error: format(e) })
}
export function perform(work: () => unknown) {
  try {
    Promise.resolve(work()).catch(inform)
  } catch (e) {
    inform(e)
  }
}
export function change(patch: Partial<AgentDraft>) {
  update((s) => {
    const draft={...s.draft,...patch}
    // 补充草稿始终跟随原任务，用户移除前缀后才恢复为普通消息。
    if(draft.supplementFor&&!draft.text.trimStart().startsWith("补充「"))delete draft.supplementFor
    return {draft,error:""}
  })
  persist()
  const t = current().task,
    options = patch.options
  if(current().assistant && !current().page && options) {
    localStorage.setItem(assistantKey(get().p)+".choice",JSON.stringify([options.model,options.effort]))
  }
  if (t && options) perform(() => invoke("agentOptions", { id: t.id, options }))
}
function matchModel(draft: AgentDraft, catalog = current().catalog) {
  if (!catalog?.account || !catalog.models.length) return draft
  const { model, effort } = draft.options
  const active = catalog.models.find((m) => m.id === (model || catalog.defaultModel))
  if (!active || (effort && !active.efforts.includes(effort)))
    return { ...draft, options: { ...draft.options, model: active ? model : "", effort: "" } }
  return draft
}
function activate(task?: AgentTask, from?: string) {
  const key=draftKey(get().p)
  const draft = (task ? drafts.get(task.id) || loadDraft("task",task.id,task) : projectDrafts.get(key)||loadDraft("new",key)) || emptyDraft(task)
  if (
    !task &&
    from &&
    from !== draftKey(get().p) &&
    !draft.text &&
    !draft.memory && !draft.steps && !draft.evidence &&
    !draft.attachments.length &&
    !draft.refs.length &&
    !draft.selections.length
  ) {
    const initial = projectDrafts.get(from)
    if (initial && !initial.memory && !initial.steps && !initial.evidence && !initial.refs.length && !initial.selections.length && !restored.get(draftId("new",from))?.includes("重新添加")) {
      draft.text = initial.text
      draft.options = initial.options
      draft.attachments = initial.attachments
      projectDrafts.delete(from)
      forget("new",from)
    }
  }
  update({
    restored:restored.get(task?draftId("task",task.id):draftId("new",key)),
    assistant:false, page: "", returnTo: undefined, task, key: task?.id || crypto.randomUUID(), draft: matchModel(draft), error: "",
    sending: false, dialog: "", settings: "", lastPanel: "", deskHidden:false, deskTabs: [], deskActive: ""
  })
  if(from)persist()
}
export function newChat() {
  if (current().opening || current().sending) return
  if (current().page === "globalAssistant") {
    perform(() => selectProject({ source: "none" }))
    return
  }
  if (current().page) {
    perform(() => startInProject())
    return
  }
  if (current().task || current().assistant) rememberDraft()
  else {projectDrafts.delete(draftKey(get().p));forget("new",draftKey(get().p))}
  activate()
  update({ maximized: false, panel: "", after: undefined, transfer: undefined })
}
let catalogRevision = 0
export function openAccount(accountOpen: State["accountOpen"]) {
  update({ accountOpen,welcome:false })
}
export function openSettings(settings: SettingsPage = "reply") {
  update({ settings, dialog: "" })
}
export function closeSettings() {
  update({ settings: "" })
}
export async function company(input: AccountAction) {
  check()
  try {
    return await invoke("agentAccount", input)
  } catch (error) {
    throw Error(format(error))
  } finally {
    await reloadCatalog()
  }
}
export async function reloadCatalog() {
  const ticket = ++catalogRevision
  const token = get().p?.token
  const catalog = await invoke("agentCatalog", {})
  const favorites=personal().favorites
  if(favorites.length)catalog.models.sort((a,b)=>(favorites.indexOf(a.id)+1||Infinity)-(favorites.indexOf(b.id)+1||Infinity))
  if (ticket === catalogRevision && token === get().p?.token) update({ catalog, draft: matchModel(current().draft, catalog) })
}
// 接待模型可能在发送返回后才派发，索引和正文也可能分两次到达。
// 只在本对话首次同时看到派发卡和对应任务时预览，历史、回传或重复通知不抢回页签。
function receiveTask(task: AgentTask, patch: Partial<State>) {
  const before=current()
  update({...patch,task})
  const s=current(), p=get().p
  if(!s.assistant || s.opening || s.page || s.dialog || s.settings || s.deskHidden ||
     (s.panel && s.panel!=="desk") || task.archived || !taskInProject(task,p) || task.target!==(p?.active||""))return
  const previous=new Set(before.task?.messages.flatMap(m=>m.dispatch?[m.dispatch]:[]))
  const known=new Set(before.index.tasks.map(t=>t.id))
  for(const {dispatch,topicRevoked} of task.messages){
    if(!dispatch || topicRevoked || (previous.has(dispatch)&&known.has(dispatch)))continue
    const child=s.index.tasks.find(t=>t.id===dispatch)
    if(child && !child.archived && dispatchedFrom(child,task))
      previewTask(dispatch,true)
  }
}
async function refresh() {
  const ticket = ++revision
  const taskId = current().task?.id
  const [index, task] = await Promise.all([
    invoke("agentIndex", {}),
    // 相邻的主会话和后台任务通知会合并，最后一次刷新也要读取前台正文。
    taskId ? invoke("agentTask", { id: taskId }) : undefined
  ])
  if (ticket !== revision) return
  const s=current()
  if (!task || s.task?.id !== task.id) return update({index})
  const pending=(t:AgentTask)=>["waiting","copy","interrupted"].includes(t.status)&&t.changes.some(c=>!c.written)
  const reveal=!s.page&&!s.panel&&!s.dialog&&!s.settings&&!s.deskHidden&&pending(task)&&!pending(s.task)
  receiveTask(task,{index})
  if(reveal) previewTask("",true)
}
async function surface(start = false) {
  const state = await invoke("surface", {})
  update({ detached: state.detached, ...(start && state.welcome && !localStorage.getItem("next.localFirst") ? { accountOpen: true,welcome:true } : {}) })
  return state
}
export function closeDialog() {
  update({ dialog: "", after: undefined, transfer: undefined })
}
export function chooseProject(after?: string) {
  update({ settings: "", dialog: "projects", after, error: "" })
}
function destination() {
  const s=current()
  if(s.returnTo) return s.returnTo
  const p=get().p
  const project=p && {uid:p.uid,entry:p.entry,root:p.root,title:p.title,active:p.active}
  return {project,panel:s.panel,maximized:s.maximized,lastPanel:s.lastPanel}
}
export function showInbox(){rememberDraft();update(pageState("inbox"))}
function pageState(page:string) {
  return {page,returnTo:destination(),settings:"" as const,panel:"",maximized:false,dialog:"",after:undefined,error:""}
}
export function assistantIndex(global=false) {
  rememberDraft()
  update(pageState(!global && get().p ? "projectAssistant" : "globalAssistant"))
}

export async function openAssistant(page: "globalAssistant" | "projectAssistant",entry?:string) {
  check()
  const global=page==="globalAssistant"
  if(global) await selectProject({source:"none"})
  else if(entry && entry!==get().p?.entry) {
    await selectProject({source:"recent",entry})
    if(get().p?.entry!==entry || current().dialog)return
  } else if(!get().p) return chooseProject()
  else if(current().page) await startInProject()
  else rememberDraft()
  const p=get().p
  if(!global && !p)return
  if(p&&!p.active&&p.targets.length)return chooseProject()
  await resumeAssistant(p)
}
async function resumeAssistant(p?:Project){
  const key=assistantKey(p)
  const id=localStorage.getItem(key)
  const last=current().index.tasks.find(t=>t.id===id && !t.archived && taskInProject(t,p) && t.target===(p?.active||""))
  update({opening:true})
  try {
    const task=last ? await invoke("agentTask",{id:last.id}) : undefined
    if(get().p?.token!==p?.token || (task && (!taskInProject(task,p)||task.target!==(p?.active||""))))
      throw Error("项目已切换，请重新打开助理。")
    const draft=(task?drafts.get(task.id)||loadDraft("task",task.id,task):assistantDrafts.get(draftKey(p))||loadDraft("assistant",draftKey(p)))||emptyDraft(task)
    if(!task){
      try {
        const choice=JSON.parse(localStorage.getItem(key+".choice")||"null")
        if(Array.isArray(choice)&&choice.length===2&&choice.every(v=>typeof v==="string"))
          draft.options={...draft.options,model:choice[0],effort:choice[1]}
      } catch {localStorage.removeItem(key+".choice")}
    }
    update({assistant:true,task,restored:restored.get(task?draftId("task",task.id):draftId("assistant",draftKey(p))),key:task?.id||crypto.randomUUID(),draft:matchModel(draft),
      page:"",returnTo:undefined,dialog:"",settings:"",after:undefined,transfer:undefined,
      panel:window.innerWidth>820?"desk":"",lastPanel:"desk",maximized:false,deskHidden:false,deskTabs:[],deskActive:"",error:""})
  } finally {update({opening:false})}
}

// 临时查看另一个项目或目标时，不能用返回对话的执行选项标注新提问。
export function assistantDraft(project?: AgentProject) {
  return projectDrafts.get(draftKey(project))
}
// 从管理页返回时按工程身份和原目标恢复，草稿、任务和排队消息保持原绑定。
export async function returnToChat() {
  const saved=current().returnTo
  if(!saved)return
  check()
  update({opening:true,error:""})
  try{
    const p=get().p, original=saved.project
    if(original && (!sameProject(original,p)||original.active!==p?.active)) {
      await showProject(await invoke("manageProject",original))
    }else if(!original&&p){
      await invoke("closeProject",{})
      await showProject()
    }
    update({page:"",returnTo:undefined,panel:saved.panel,maximized:saved.maximized,lastPanel:saved.lastPanel,dialog:"",settings:""})
  }finally{update({opening:false})}
}
export async function manageProject(item:AgentProject,tool="standard"){
  check()
  const next=pageState(tool)
  update({opening:true,error:""})
  try{
    if(!sameProject(item,get().p)){
      const p=await invoke("manageProject",item)
      update(next)
      await showProject(p)
    }else update(next)
  }finally{update({opening:false})}
}
export async function startInProject(question?:{title:string;detail:string;evidence?:AgentDraft["evidence"]}){
  check()
  const p=get().p
  if(question && !p)throw Error("请先打开对应项目。")
  rememberDraft()
  const previous=current().returnTo?.project
  if(p && (!previous||!sameProject(previous,p)||previous.active!==p.active)){
    update({opening:true})
    try {
      const {uid,entry,title,root,active}=p
      await showProject(await invoke("manageProject",{uid,entry,title,root,active,enter:true}))
      await refresh()
    }finally{update({opening:false})}
  }
  activate()
  update({panel:"",maximized:false,after:undefined,transfer:undefined})
  if(question) {
    const snippet=["请帮我分析「"+question.title+"」，用大白话说说有没有问题、需不需要改，再给出关键依据。",question.detail].filter(Boolean).join("\n")
    change({text:[current().draft.text,snippet].filter(Boolean).join("\n\n"),evidence:question.evidence})
  }
}
export function askAgent(title:string,detail:string,evidence?:AgentDraft["evidence"]){perform(()=>startInProject({title,detail,evidence}))}
// 检查页可以临时查看另一个项目。独立发起任务，不拼入原会话的草稿、引用或附件。
export async function submitFinding(p:Project, build:()=>Promise<string>){
  check()
  if(current().page!=="checks" || get().p?.token!==p.token) throw Error("请重新打开对应工程的检查结果。")
  const {catalog,returnTo,draft}=current()
  if(catalog?.company && !catalog.account?.models.length){
    openAccount(true)
    return false
  }
  const options=returnTo?.project && sameProject(returnTo.project,p) && returnTo.project.active===p.active
    ? draft.options : assistantDraft(p)?.options || defaultOptions
  rememberDraft()
  update({opening:true,error:""})
  try {
    const text=await build()
    if(current().page!=="checks" || get().p?.token!==p.token) throw Error("工程已切换，请重新核对。")
    const request=matchModel({...emptyDraft(),text,options:{...options,isolated:false}})
    const result=await invoke("agentSend",request,p.token)
    if(get().p?.token===p.token && current().page==="checks"){
      activate(result)
      update({panel:"",maximized:false,after:undefined,transfer:undefined})
    }
    await refresh()
    return true
  } finally {update({opening:false})}
}
export function openTool(tool: string) {
  if (tool === "settings") return openSettings("paths")
  if (["extensions", "transfer", "reference"].includes(tool)) {
    update({ settings: "", dialog: tool, error: "" })
    return
  }
  const item = toolItems.find((x) => x.id === tool)
  if (!item || (item.task && !current().task)) return
  if(item.task&&current().page) {
    perform(async()=>{await returnToChat();openTool(tool)})
    return
  }
  if (item.project && !get().p) return chooseProject(tool)
  if(!item.task){
    set({error:""})
    update(pageState(tool))
    return
  }
  set({ error: "" })
  update({ settings: "", panel: tool, lastPanel: tool, dialog: "", after: undefined, error: "" })
}
export function closePanel() {
  update({ panel: "", maximized: false, ...(current().panel==="desk"?{deskHidden:true}:{}) })
}
export function previewTask(id = "", automatic = false) {
  update(s=>({
    deskTabs: id && !s.deskTabs.includes(id) ? [...s.deskTabs,id] : s.deskTabs,
    deskActive:id, ...(automatic && (s.deskHidden || (s.panel && s.panel!=="desk") || s.page) ? {} :
      {panel:"desk",lastPanel:"desk",deskHidden:false,error:""})
  }))
}
export function togglePanel() {
  const { panel, lastPanel, task } = current()
  if(((!task||current().assistant) && !current().page)||current().page==="globalAssistant") return panel ? closePanel() : previewTask(current().deskActive)
  if (current().page || !task) return
  if (panel) return closePanel()
  if(lastPanel==="desk") previewTask(current().deskActive)
  else openTool(lastPanel || "summary")
}
function check() {
  if (get().busy || get().confirm || get().modal || current().opening || current().sending)
    throw Error("请先处理当前对话框，或等待正在进行的工具操作结束。")
}
async function showProject(p?: Project) {
  await useToolProject(p)
  update({ catalog: undefined })
  perform(reloadCatalog)
}
export type PickProject =
  | { source: "checkout"; url: string; name: string; revision?: number }
  | { source: "drop" | "file" | "folder" | "recent"; entry?: string }
  | { source: "none" }
  | { source: "target"; target: string }
export async function selectProject(args: PickProject) {
  check()
  const { after, transfer, task, page,dialog,assistant } = current()
  const pickAssistant=(dialog==="projects"||args.source==="drop")&&!transfer&&!after&&(args.source!=="target"||assistant||!get().p?.active)
  if(page && args.source==="target" && current().dialog!=="projects"){
    update({opening:true,error:""})
    try{
      await showProject(await invoke("select",{target:args.target,temporary:true}))
      update({dialog:"",after:undefined})
      if(after)openTool(after)
      await refresh()
    }finally{update({opening:false})}
    return
  }
  const original = get().p
  // 仅将当前未绑定的输入交给用户刚选择的工程或首个目标，切换已有工程和目标时各取自己的草稿。
  const from =
    !page && !task && !current().assistant && current().dialog === "projects" &&
    (!original || (!original.active && args.source === "target")) ? draftKey(original) : undefined
  rememberDraft()
  update({ opening: true, error: "" })
  try {
    let p: Project | undefined
    if (args.source === "none") {
      if (get().p) await invoke("closeProject", {})
    } else if (args.source === "target") p = await invoke("select", { target: args.target })
    else if (args.source === "checkout") {
      const { url, name, revision } = args
      const entry = await invoke("svnCheckout", { url, name, revision }, original?.token || "")
      if (!entry) return
      p = await invoke("open", { source: "recent", entry }) ?? undefined
      if (!p) return
    }
    else {
      const selected = await invoke("open", args)
      if (!selected) return
      p = selected
    }
    await showProject(p)
    if (p && !p.active && p.targets.length && args.source !== "target" && after !== "standard" && after !== "rules") {
      activate(undefined, from)
      update({ dialog: "projects" })
      return
    }
    if (transfer && p) {
      activate(await invoke("agentTransfer", transfer))
    } else {
      activate(undefined, p ? from : undefined)
    }
    update({ transfer: undefined, after: undefined, panel: "", maximized: false })
    if (after && p) {
      if(after.startsWith("prompt:"))change({text:[current().draft.text,after.slice(7)].filter(Boolean).join("\n")})
      else openTool(after)
    }
    await refresh()
    // 新开工程直达助理。若带入普通草稿，仍停在该草稿，避免覆盖历史会话。
    const d=current().draft
    if(p&&pickAssistant&&!d.text&&!d.refs.length&&!d.attachments.length&&!d.selections.length&&!d.memory&&!d.steps&&!d.evidence)
      await resumeAssistant(p)
  } finally {
    update({ opening: false })
  }
}
export async function openTask(item: TaskSummary, recheck=false) {
  check()
  rememberDraft()
  if (
    !recheck && item.id === current().task?.id &&
    taskInProject(item, get().p) &&
    (get().p?.active || "") === item.target
  ) {
    update({ page:"",returnTo:undefined,panel:"",maximized: false })
    return
  }
  update({ opening: true, error: "" })
  try {
    const task = await invoke("agentTask", { id: item.id })
    let problem = ""
    try {
      if (!task.entry) {
        if (get().p) {
          await invoke("closeProject", {})
          await showProject()
        }
      } else if (recheck || !sameProject(task, get().p) || get().p?.active !== task.target) {
        const p = await invoke("agentOpenTask", { id: task.id })
        await showProject(p)
      }
    } catch (e) {
      problem = format(e) + " 仍可查看历史记录。"
      if (get().p) await invoke("closeProject", {})
      await showProject()
    }
    if(!problem && localStorage.getItem(assistantKey(get().p))===task.id){
      await resumeAssistant(get().p)
      return
    }
    activate(task)
    update({ panel: "", maximized: false, error: problem })
    await refresh()
  } finally {
    update({ opening: false })
  }
}
export async function branchFromMessage(taskId:string,index:number,time:string){
  const result=await invoke("agentOrganize",{id:taskId,action:"branch",round:{index,time}})
  await openTask(result as TaskSummary)
}
async function receive() {
  const data = await invoke("handoff", {})
  if (!data) return
  if(!data.entry && data.tool==="wizard")return openTool("wizard")
  return handle(data)
}
async function handle(data: Handoff) {
  check()
  update({ opening: true, error: "" })
  try {
    const p = get().p
    const origin = current().returnTo
    const switching = origin && (!sameProject(data,origin.project) || origin.project?.active!==data.target)
    if (!sameProject(data, p) || p?.active !== data.target || (switching && data.selection)) {
      rememberDraft()
      const { entry, root, uid, target } = data
      const next = await invoke("openHandoff", { entry, root, uid, target })
      await showProject(next)
      activate()
      update({ panel: "", maximized: false })
    }
    if (data.selection) {
      update({ page:"",returnTo:undefined,settings: "", maximized: false, panel: "" })
      const s=data.selection
      if (data.tool==="sideSelection") {
        const ref="【IDE 选区 · "+s.file+" · L"+s.start+"–"+s.end+(s.dirty?" · 未保存":"")+"】\n> "+
          s.text.replace(/\r\n?|\n/g,"\n> ")+"\n\n"
        if(ref.length>64000)throw Error("选区过长，请缩短到 64,000 字以内。")
        const { appendSide }=await import("./SideChat")
        const task=current().task || await invoke("agentSideStart",{})
        if(!taskInProject(task,get().p) || task.target!==get().p?.active) throw Error("工程已切换，请重新选择代码。")
        const problem=appendSide(task.id,ref)
        if(problem)throw Error(problem)
        update({ task,key:task.id,panel:"sideChat",lastPanel:"sideChat" })
        return
      }
      const prompt=data.tool==="explainSelection"?"请用大白话解释选区的作用、输入输出和调用顺序。":
        data.tool==="relatedSelection"?"请查找与选区相关的定义、调用方和数据来源，标明文件和位置。":
        data.tool==="checkSelection"?"请检查选区的潜在问题，说明触发条件、影响和修复建议。":""
      change({ selections: [...current().draft.selections, s],
        text:[current().draft.text,prompt].filter(Boolean).join("\n\n") })
      return
    }
    if (data.tool) openTool(data.tool)
  } finally {
    update({ opening: false })
  }
}
// 未保存的编辑只随当前计划版本留在本窗口，不能拿旧版本启动执行。
export const planEdits=new Map<string,string>()
// 追问可能省略对象，只有最后一轮仍然保留原本的指代。晚到的后台回传不改变提问。
export function cacheQuestion(task:AgentTask|undefined,item:AgentMessage){
  if(!task?.root || task.archived || task.status!=="done" || task.plan || task.goal?.state==="active" ||
    task.queued || !item.cacheHit || item.topicRevoked || item.role!=="主助手" || item.reportFor ||
    task.messages.findLast(m=>!m.evidence&&!m.reportFor)!==item)return
  const question=task.messages.findLast(m=>m.role==="用户"&&!m.evidence)
  if(question&&!question.topicRevoked&&question.topicId===item.topicId)return question.text
}

export function recheckCache(item:AgentMessage){
  const {task,draft,sending,opening,page,key,assistant,assistantName,catalog}=current()
  const p=get().p
  const text=cacheQuestion(task,item)
  if(!task||!text||!assistant||sending||opening||page||draft.options.review||
    !p||!taskInProject(task,p)||task.target!==p.active)return
  if(catalog?.company&&!catalog.account?.models.length)return openAccount(true)
  // 不走普通发送的清空草稿流程，更不能把用户新选的附件、引用或目标夹带进去。
  const request={...emptyDraft(task),id:task.id,companion:true,recheck:true,text,options:draft.options,
    autoTitle:false,expression:personality(text,false,assistantName)}
  const active=()=>current().task?.id===task.id&&current().key===key&&get().p?.token===p.token
  update({error:"",sending:true})
  perform(async()=>{
    try{
      const result=await invoke("agentSend",request,p.token)
      if(!active())return
      receiveTask(result,{})
      await refresh()
    }catch(e){
      if(active())inform(e)
    }finally{
      update({sending:false})
    }
  })
}
export function send(correct: boolean) {
  const { task, draft, sending, opening } = current()
  if (current().page || sending || opening || (!draft.text.trim() && !draft.attachments.length)) return
  if(draft.supplementFor){
    if(!current().assistant||!task||!task.messages.some(m=>m.dispatch===draft.supplementFor&&!m.topicRevoked))
      return inform("原派发任务已不可用，请移除补充前缀后重新提问。")
    if(draft.options.review||task.plan)return inform("请先处理当前计划，再补充执行要求。")
  }
  if(task?.plan && planEdits.has(task.plan.revision)){update({panel:"planning"});return inform("请先保存右侧计划书的修改，再继续讨论。")}
  if(!draft.options.review&&!correct&&!draft.refs.length&&!draft.attachments.length&&!draft.selections.length&&!draft.memory&&!draft.evidence&&!draft.steps&&!draft.skill&&natural(draft.text)){
    change({text:""});return
  }
  if(!draft.options.review&&!correct&&current().assistant&&!draft.refs.length&&!draft.attachments.length&&!draft.selections.length&&
     !draft.memory&&!draft.evidence&&!draft.steps&&/^(?:请|帮我|请帮我)?(?:整理|看看|查查|查询)?(?:今天有哪些事(?:情)?(?:要处理)?|昨天还有什么(?:没有|没)做完|哪些项目正在等待实物验证|最近应用人员反馈了哪些问题|哪些需求已经超过预计完成时间|本周研发工作|我的待办)[？?。]*$/.test(draft.text.trim())){
    window.dispatchEvent(new CustomEvent("ambai-mail-query",{detail:draft.text.trim()}))
    return
  }
  if(current().restored?.includes("重新添加"))return inform("请先确认恢复的草稿上下文。")
  const catalog = current().catalog
  if (
    catalog?.company &&
    (!catalog.account || !catalog.account.models.length) &&
    !/^\/mdk_guide(?:\s|$)/.test(draft.text.trim())
  )
    return openAccount(true)
  const text = draft.text
  const {assistant,key}=current()
  const token=get().p?.token
  update({ error: "", sending: true })
  perform(async () => {
    try {
      const result = await invoke("agentSend", { ...draft, companion:assistant, id: task?.id, correct, autoTitle:personal().autoTitle,expression:personality(draft.text,draft.options.review,current().assistantName) })
      if (task?.id !== current().task?.id || current().key!==key || get().p?.token!==token) return
      if (!task && current().assistant) {
        assistantDrafts.delete(draftKey(get().p))
        localStorage.setItem(assistantKey(get().p),result.id)
      } else if (!task) projectDrafts.delete(draftKey(get().p))
      forget(task?"task":current().assistant?"assistant":"new",task?.id||draftKey(get().p))
      drafts.delete(result.id)
      const next = emptyDraft()
      next.options = draft.options
      if (current().draft.text !== text){
        next.text = current().draft.text
        next.supplementFor=current().draft.supplementFor
      }
      receiveTask(result,{ key: result.id, draft: next, restored:undefined })
      persist()
      await refresh()
    } finally {
      update({ sending: false })
    }
  })
}
export function act(action: TaskAction) {
  const task = current().task
  const id = task?.id
  if (!id) return
  if(action==="approve"&&task.plan&&planEdits.has(task.plan.revision))return inform("计划已编辑，请先保存并评审。")
  perform(async () => {
    const result = await invoke("agentAction", { id, action, ticket: action === "approve" ? task.plan?.revision : action === "apply" ? task.trial?.ticket : undefined })
    if (current().task?.id === id) update({ task: result, error: "" })
    await refresh()
  })
}
export function saveExtensions(e: AgentExtensions) {
  perform(async () => {
    await invoke("agentExtensions", e)
    await reloadCatalog()
    closeDialog()
  })
}
export function transfer(summary: string, attachments: string[]) {
  const t = current().task
  if (!t || t.entry) return
  update({ dialog: "projects", transfer: { id: t.id, summary, attachments }, error: "" })
}
// 只记录工作位置，草稿、附件与授权继续走各自的恢复规则。
const workspaceKey="next.agent.lastWorkspace"
function trackWorkspace(){
  let previous=""
  function remember(){
    const s=current()
    if(s.opening)return
    const project=s.returnTo?s.returnTo.project:get().p
    const value=JSON.stringify({project:draftKey(project),id:s.task?.id,assistant:s.assistant})
    if(value===previous)return
    previous=value
    try{localStorage.setItem(workspaceKey,value)}catch{inform("无法保存上次工作位置。")}
  }
  remember()
  return useAgent.subscribe(remember)
}
async function restoreChat(){
  const saved=localStorage.getItem(workspaceKey)
  if(!saved)return activate()
  const {project,id,assistant}=JSON.parse(saved)
  const {projects,tasks}=current().index
  const p=projects.find(item=>!item.archived&&draftKey(item)===project)
  if(!p&&project!==draftKey())throw Error("上次项目不可用或目标已变化，请从项目列表重新打开。")
  const task=id&&tasks.find(t=>t.id===id&&!t.archived&&taskInProject(t,p)&&t.target===(p?.active||""))
  if(p){
    update({opening:true})
    try{await showProject(await invoke("manageProject",p))}
    finally{update({opening:false})}
  }
  if(assistant)await resumeAssistant(get().p)
  else if(task)await openTask(task)
  else activate()
}
export function connect() {
  update({ assistantName: localStorage.getItem(assistantNameKey) || defaultAssistantName })
  const unsubscribe = events()
  let starting = true,disposed=false
  let untrack:(()=>void)|undefined
  const listen = window.ambai.subscribe((e) => {
    if (e.type === "agent") perform(() => refresh())
    if (e.type === "handoff" && !starting) perform(receive)
    if (e.type === "surface")
      perform(async () => {
        await surface()
        await records()
      })
    if (e.type === "tools") perform(reloadCatalog)
  })
  perform(async () => {
    const host = await invoke("host", {})
    set({ host })
    const [,state]=await Promise.all([refresh(), surface(true)])
    if(disposed)return
    starting = false
    const data=await invoke("handoff",{})
    try{
      if(data){
        if(!data.entry&&data.tool==="wizard")openTool("wizard")
        else await handle(data)
      }else if(state.resume&&!current().welcome&&!current().draft.text&&!current().opening&&!get().p){
        await restoreChat()
      }
    }catch(e){inform(e)}
    if(!disposed)untrack=trackWorkspace()
    if (!get().p) await reloadCatalog()
  })
  return () => {
    disposed=true
    untrack?.()
    unsubscribe()
    listen()
  }
}
