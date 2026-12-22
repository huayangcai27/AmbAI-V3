import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import type { KeyboardEvent, ReactNode } from "react"
import type { AgentDraft, AgentExtensionsState } from "../../shared/agent"
import type { AgentCatalog } from "../../shared/agentCli"
import { attachmentLimits, type Attachment, type AttachmentInput } from "../../shared/attachments"
import type { CaptureWindow } from "../../shared/capture"
import { invoke, nameOf, target, useIDE } from "../store"
import { Glyph, type GlyphName } from "./ComposerIcon"
import { modelChoice } from "./AssistantModel"
import { cacheText } from "./taskInsights"
import { toolItems } from "./toolItems"
import { roleLabel } from "../../shared/product"
import {usePersonal} from "./personal"
import { chooseProject,dismissDraft,openAccount,useAgent } from "./session"
import "./composer.css"
import {showPlan} from "./Planning"
import {PlusDialog,type Extra} from "./PlusDialog"
import { readClipboard, writeClipboard } from "../clipboard"

type Props = {
  retryText?: string
  draft: AgentDraft
  change: (patch: Partial<AgentDraft>) => void
  send: (correct: boolean) => void
  open: (id: string) => void
  selectProject: () => void
  empty: boolean
  running: boolean
  catalog?: AgentCatalog & AgentExtensionsState
  loading: boolean
  error: (message: string) => void
  stop: () => void
}
const labels = {
  add:"添加",
  refs: "引用上下文",
  commands: "命令和技能",
  review: "执行方式",
  model: "模型",
  effort: "思考深度"
}
type MenuName = keyof typeof labels
type Popup = {
  kind: MenuName
  anchor: HTMLElement
  search: string
  range?: [number, number]
}
type Choice = {
  group?:string
  label: string
  detail?: string
  icon?: GlyphName
  checked?: boolean
  insertsText?: boolean
  choose: (cleaned: Partial<AgentDraft>) => void
}
type Preview = { title: string; text?: string; image?: string; note?: string; warning?: string; edit?:()=>void }
import { rateText } from "../../shared/modelRates"
const effortLabels: Record<string, string> = {
  none: "关闭",
  minimal: "最低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最高",
  ultra: "超强",
  persistent: "持续"
}
export const describe = (value: string) => effortLabels[value] || value
const byIndex = <T,>(list: T[], index: number) => list.filter((_, i) => i !== index)
const chevron = <Glyph icon="down" size={11} />

const usageLabels={system:"指令、工具和技能",material:"工程、引用和附件",history:"历史和交接",steps:"计划与分项结果",request:"本轮要求及其他"}
function ContextMeter(){
  const id=useId()
  const item=useAgent(s=>s.task?.contextUsage)
  if(!item)return null
  const used=item.measured??item.estimate
  const percent=item.available?Math.round(100*used/item.available):undefined
  const count=(n:number)=>n.toLocaleString("zh-CN")
  const label=percent==null?(used>999?(used/1000).toFixed(1)+"k":count(used)):
    percent+"%"+(item.total?" · "+(used>999?(used/1000).toFixed(1)+"k":count(used))+"/"+(item.total>999?(item.total/1000).toFixed(0)+"k":count(item.total)):"")
  return <>
    <button type="button" className="ac-context-meter" popoverTarget={id} aria-label="上下文使用情况"
      title={"最近一次请求 · "+(item.measured==null?"估算 ":"")+count(used)+" 输入 Token，点击查看明细"}>
      <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none" strokeWidth="2.5">
        <circle cx="10" cy="10" r="8" stroke="var(--line)"/>
        <circle cx="10" cy="10" r="8" stroke={percent==null?"var(--subtle)":percent>=85?"var(--caution)":"var(--brand)"}
          transform="rotate(-90 10 10)" pathLength="100" strokeDasharray={percent==null?"4 6":Math.min(100,percent)+" 100"}/>
      </svg>
      <small>{item.measured==null||percent!=null?"约 ":""}{label}</small>
    </button>
    <section id={id} className="ac-context-detail" popover="auto" aria-label="最近一次请求的上下文">
      <header><strong>上下文使用情况</strong><button type="button" popoverTarget={id} popoverTargetAction="hide" aria-label="关闭上下文使用情况">×</button></header>
      <small>最近一次请求 · {item.model} · Token</small>
      <p><b>{item.measured==null?"估算输入":"实报输入"}</b><b>{count(used)}{item.available?" / "+count(item.available)+"（约 "+percent+"%）":""}</b></p>
      {item.available?<><progress max={item.available} value={Math.min(used,item.available)}/>
        <small>按窗口 {count(item.total!)} 扣除预计回答 {count(item.outputReserve!)} 和余量 {count(item.safety!)} 计算。</small></>:
        <small>服务未提供窗口容量，无法计算占比。</small>}
      <p>缓存命中<span>{cacheText(item.cached,item.measured)}</span></p>
      <hr/>
      <strong>文字分类估算</strong>
      {Object.entries(usageLabels).map(([key,label])=><p key={key}>{label}<span>{count(item.sections[key as keyof typeof usageLabels])}</span></p>)}
      <small>按中英文长度估算，不含{item.images?item.images+" 张":""}图片和执行器内部开销，可能与实报不同。</small>
    </section>
  </>
}

function Chip({
  title,
  children,
  remove,
  preview
}: {
  title: string
  children: ReactNode
  remove: () => void
  preview?: () => void
}) {
  return (
    <div className="ac-chip" title={title}>
      {preview ? (
        <button type="button" onClick={preview}>
          {children}
        </button>
      ) : (
        <span>{children}</span>
      )}
      <button type="button" aria-label={"移除 " + title} title="移除" onClick={remove}>
        <Glyph icon="close" size={13} />
      </button>
    </div>
  )
}

function PreviewDialog({ item, close }: { item: Preview; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    dialog.current?.showModal()
  }, [])
  return (
    <dialog
      className="ac-preview"
      ref={dialog}
      onClose={close}
      aria-label="引用预览"
      onClick={(e) => {
        if (e.target === dialog.current) dialog.current.close()
      }}
    >
      <div>
        <div className="ac-preview-title">
          <strong>{item.title}</strong>
          <button type="button" title="关闭预览" onClick={() => dialog.current?.close()}>
            <Glyph icon="close" />
          </button>
        </div>
        {item.note && <small>{item.note}</small>}
        {item.warning && <div className="ac-warning">{item.warning}</div>}
        {item.image ? <img src={item.image} alt={item.title} /> : <pre>{item.text}</pre>}
        {item.edit && <button className="ac-edit-image" type="button" onClick={item.edit}>继续编辑原图</button>}
      </div>
    </dialog>
  )
}

function attachmentPreview(file: Attachment): Preview {
  const size = file.size < 1024 ? file.size + " 字节" : Math.ceil(file.size / 1024) + " KB"
  return {
    title: file.name,
    warning: file.warning,
    ...(file.kind === "image"
      ? { image: file.preview, note: "缩略图 · " + size }
      : {
          text: file.preview,
          note:
            file.preview.length >= attachmentLimits.preview
              ? "仅预览前 " + attachmentLimits.preview + " 个字符 · " + size
              : "正文预览 · " + size
        })
  }
}

export function Composer({
  retryText,
  draft,
  change,
  send,
  open,
  selectProject,
  empty,
  running,
  catalog,
  loading,
  error,
  stop
}: Props) {
  const p = useIDE((s) => s.p)
  const { options, text, attachments, refs, selections, annotations = [], skill } = draft
  const field = useRef<HTMLTextAreaElement>(null)
  const modelButton = useRef<HTMLButtonElement>(null)
  const files = useRef<HTMLInputElement>(null)
  const [extra,showExtra]=useState<Extra>()
  const inAssistant=useAgent(s=>s.assistant)
  const reviewing=useAgent(s=>s.task?.status==="waiting")
  function enterPlanning(){
    if(draft.evidence||draft.memory)return error("请先移除本轮只读材料，再进入计划模式。")
    change({options:{...options,review:true}})
    showPlan()
    field.current?.focus()
  }
  const popup = useRef<HTMLDivElement>(null)
  const [preview, setPreview] = useState<Preview>()
  const [menu, setMenu] = useState<Popup>()
  const [editMenu,setEditMenu]=useState<{x:number;y:number}>()
  const editPopup=useRef<HTMLDivElement>(null)
  const [cursor, setCursor] = useState(0)
  const [drag, setDrag] = useState(false)
  const accountOpen=useAgent(s=>s.accountOpen)
  const wasOpen=useRef(!!accountOpen)
  useLayoutEffect(()=>{
    if(wasOpen.current&&!accountOpen&&!document.querySelector(".aw-overlay"))field.current?.focus({preventScroll:true})
    wasOpen.current=!!accountOpen
  },[accountOpen])
  const restored=useAgent(s=>s.restored)
  const restricted=!!(draft.evidence||draft.memory)
  const [importing, setImporting] = useState(false)
  const mounted = useRef(true)
  const attaching = useRef(false)
  const suggested = useRef(false)
  const latest = useRef(draft)
  const composing = useRef(false)
  const id = useId()
  const showUsage=usePersonal(s=>s.value.usage)
  const active = target(p)
  const projectName = p
    ? p.title + " / " + (active ? roleLabel(p.product, active) + " · " + active.backend : "选择目标")
    : "选择项目"
  const needsLogin = catalog?.company && !catalog.models.length
  const service = catalog?.account
  const provider = service?.external && service.baseUrl ? "外网 · " + new URL(service.baseUrl).host : service ? "内网" : ""
  const model = needsLogin ? "" : options.model || catalog?.defaultModel || ""
  const efforts = catalog?.models.find((m) => m.id === model)?.efforts || []
  const effort =
    options.effort || (efforts.includes(catalog?.defaultEffort || "") ? catalog?.defaultEffort : "")
  const hasImages = attachments.some(a=>a.kind==="image")
  const imageInput = catalog?.models.find(m=>m.id===model)?.imageInput
  const ready = (!!text.trim() || attachments.length > 0) && !importing && !loading && !restored?.includes("重新添加") && !(hasImages && imageInput===false)
  const searchable = menu?.kind === "refs" || menu?.kind === "commands"
  const issues = attachments.filter((a) => a.warning)
  useLayoutEffect(() => {
    latest.current = draft
    // 等 React 写入新草稿即定位，避免下一帧覆盖用户刚做的全选。
    if(suggested.current){
      suggested.current=false
      const input=field.current
      input?.focus()
      input?.setSelectionRange(input.value.length,input.value.length)
    }
  }, [draft])
  useLayoutEffect(() => {
    mounted.current = true
    if (!document.querySelector("dialog[open],.aw-overlay")) field.current?.focus({ preventScroll: true })
    return () => {
      mounted.current = false
    }
  }, [])

  async function addToDraft(data: AttachmentInput[], token: string, key: string, replace?:string) {
    // 同一工程下也可以切换对话。入库前后均检查发起草稿，不能把迟到的图片带入新任务。
    const current = () => mounted.current && useAgent.getState().key === key &&
      (useIDE.getState().p?.token || "") === token && (!replace || latest.current.attachments.some(file=>file.id===replace))
    if (!current()) return
    const added = await invoke("agentAttachments", { files: data }, token)
    if (!current()) return
    const files=latest.current.attachments
    change({ attachments: replace ? files.flatMap(file=>file.id===replace ? added : [file]) : [...files,...added] })
    field.current?.focus()
  }

  async function attach(input: FileList | File[]) {
    const list = Array.from(input)
    if (!list.length) return
    if (attaching.current) return error("请等待当前附件读取完成。")
    if (list.length + attachments.length > attachmentLimits.count)
      return error("每条消息最多附加 " + attachmentLimits.count + " 个文件。")
    const large = list.find((f) => f.size > attachmentLimits.bytes)
    if (large) return error(large.name + " 超过单个文件 20 MiB 的限制。")
    if ([...list, ...attachments].reduce((sum, file) => sum + file.size, 0) > attachmentLimits.total)
      return error("每条消息的附件总大小不能超过 40 MiB。")
    const token = p?.token || "", key = useAgent.getState().key
    attaching.current = true
    setImporting(true)
    setMenu(undefined)
    try {
      const data = await Promise.all(
        list.map(async (file) => ({
          name: file.name,
          data: new Uint8Array(await file.arrayBuffer())
        }))
      )
      await addToDraft(data,token,key)
    } catch (cause) {
      if (mounted.current)
        error(String(cause).replace(/^Error: (?:Error invoking remote method '[^']+': (?:Error: )?)?/, ""))
    } finally {
      attaching.current = false
      if (mounted.current) setImporting(false)
    }
  }

  async function capture(source?: CaptureWindow & {kind:"keil"|"window"},replace?:string) {
    if (attaching.current) return error("请等待当前附件读取完成。")
    const retained = attachments.filter(file=>file.id!==replace)
    if (retained.length >= attachmentLimits.count)
      return error("每条消息最多附加 " + attachmentLimits.count + " 个文件。")
    const token = p?.token || "", key = useAgent.getState().key
    const budget = {
      slots: attachmentLimits.count - retained.length,
      bytes: attachmentLimits.total - retained.reduce((n,a) => n+a.size,0)
    }
    if (budget.bytes <= 0) return error("附件已达 40 MiB，请先移除部分附件。")
    attaching.current = true
    setImporting(true)
    setMenu(undefined)
    try {
      const result = replace ? await invoke("agentEditCapture",{...budget,attachmentId:replace},token) : source
        ? await invoke(source.kind === "keil" ? "agentKeilSnapshot" : "agentSnapshot",
          {id: source.id, title: source.title, ...budget},token)
        : await invoke("agentCapture",budget,token)
      if (result) await addToDraft(result,token,key,replace)
      else if (mounted.current) field.current?.focus()
    } catch (cause) {
      if (mounted.current)
        error(String(cause).replace(/^Error: (?:Error invoking remote method '[^']+': (?:Error: )?)?/, ""))
    } finally {
      attaching.current = false
      if (mounted.current) setImporting(false)
    }
  }

  function closeExtra() {
    showExtra(undefined)
  }

  function toggle(kind: MenuName, anchor: HTMLElement) {
    if (kind === "model" && needsLogin) return openAccount(true)
    setCursor(0)
    setMenu(menu?.kind === kind ? undefined : { kind, anchor, search: "" })
  }

  // 仅替换光标前的 @ 或 / 查询，保留原段落其余内容。
  function complete(input: HTMLTextAreaElement) {
    const end = input.selectionStart
    const typed = input.value.slice(0, end).match(/(?:^|[\s，。；：！？（])(@[^\s@]*|\/[^\s@/]*)$/u)
    setCursor(0)
    setMenu(
      typed && input.selectionEnd === end
        ? {
            kind: typed[1][0] === "@" ? "refs" : "commands",
            anchor: input,
            search: typed[1].slice(1),
            range: [end - typed[1].length, end]
          }
        : undefined
    )
  }

  function listChoices(): Choice[] {
    if (!menu) return []
    const choices: Choice[] = []
    const update = (patch: Partial<AgentDraft["options"]>) => change({ options: { ...options, ...patch } })
    switch (menu.kind) {
      case "add":{
        const items:Choice[]=[
          {label:"文件和文件夹",detail:"Ctrl+U",icon:"folder",choose:()=>showExtra("files")},
          {label:"选区截图",detail:"Ctrl+Alt+S · 长截图、标注和打码",icon:"capture",choose:()=>void capture()},
          {label:"附加窗口",detail:"选择窗口后裁剪或标注",icon:"computer",choose:()=>showExtra("window")},
          {label:"Keil 窗口截图",detail:"按标题选择 UV4 / µVision 窗口",icon:"computer",choose:()=>showExtra("keil")},
          {label:"目标",detail:"跟进当前任务的完成条件",icon:"verification",choose:()=>showPlan(true)},
          {label:"计划",detail:"讨论需求与工程设计评审",icon:"review",checked:options.review,choose:enterPlanning},
          {label:"绘图",detail:"画草图或标注图片",icon:"pencil",choose:()=>showExtra("draw")},
          {group:"工程资料",label:p?"切换项目或目标":"选择项目",detail:projectName,icon:"chip",choose:()=>{setMenu(undefined);selectProject()}},
          {label:"Excel 地址表",icon:"overview",choose:()=>p?showExtra("table"):selectProject()},
          {label:"原理图",icon:"chip",choose:()=>p?showExtra("drawing"):selectProject()},
          {label:"芯片与器件手册",icon:"library",choose:()=>showExtra("manual")},
          {label:"编译与调试日志",icon:"code",choose:()=>p?showExtra("logs"):selectProject()}
        ]
        const tools:Choice[]=(catalog?.skills||[]).filter(x=>!x.disabled&&catalog?.enabled.skills.includes(x.id)).map(x=>({
          icon:"skill",label:x.name,detail:x.description,checked:skill===x.id,choose:()=>change({skill:skill===x.id?undefined:x.id})
        }))
        for(const x of catalog?.mcp||[])if(!x.disabled&&catalog?.enabled.mcp.includes(x.id))
          tools.push({icon:"layers",label:x.id,detail:"MCP",choose:()=>x.id==="mdkdebug"?change({text:"/mdk_guide "+text}):open("extensions")})
        const prompt=(value:string)=>{change({text:[text,value].filter(Boolean).join("\n")});field.current?.focus()}
        tools.unshift({icon:"review",label:"工程设计评审",detail:"计划模式",choose:enterPlanning})
        if(!tools.some(x=>/engineering-code-review|代码审查/.test(x.label)))
          tools.push({icon:"code",label:"代码审查",detail:"只读提问",choose:()=>prompt("只读审查所选代码，按影响列出问题、证据和修复建议。")})
        if(!tools.some(x=>/engineering-diagnosis|故障诊断/.test(x.label)))
          tools.push({icon:"trace",label:"故障诊断",detail:"只读提问",choose:()=>prompt("只读分析故障现象和资料，列出最可能的原因及验证方法。")})
        tools.push({icon:"more",label:"查看全部技能与工具",choose:()=>toggle("commands",menu.anchor)})
        tools[0].group="技能与工具"
        return [...items,...tools]
      }
      case "review":
        return [
          {
            label: "执行模式",
            detail: "按权限执行和验证，硬件操作另行授权",
            icon: "shield",
            checked: !options.review,
            choose: () => reviewing?error("请先在计划书中处理当前方案。"):update({ review: false })
          },
          {
            label: "计划模式",
            detail: "只读工程评审，确认后再实施",
            icon: "review",
            checked: options.review,
            choose: enterPlanning
          }
        ]
      case "model":
        return ["", ...(catalog?.models.map((m) => m.id) || [])].map((value) => ({
          label: value || "Auto · 服务默认模型",
          detail: value ? showUsage&&rateText(catalog?.account?.rates,value)||undefined : catalog?.defaultModel,
          checked: value === options.model,
          choose: () => update(modelChoice(catalog, options, value))
        }))
      case "effort":
        return ["", ...efforts].map((value) => ({
          label: value ? describe(value) : "默认思考深度",
          checked: value === options.effort,
          choose: () => update({ effort: value })
        }))
      case "refs": {
        const query = menu.search.toLowerCase().replaceAll("\\", "/")
        if (p) {
          for (const file of p.files) {
            if (!file.toLowerCase().replaceAll("\\", "/").includes(query)) continue
            const path = p.root.replace(/[\\/]+$/, "") + "\\" + file.replaceAll("/", "\\")
            const checked = refs.includes(path)
            choices.push({
              label: nameOf(file),
              detail: file === nameOf(file) ? undefined : file,
              checked,
              icon: "file",
              choose: (cleaned) =>
                change({ ...cleaned, refs: checked ? refs.filter((f) => f !== path) : [...refs, path] })
            })
            if (choices.length >= 60) break
          }
        } else if ("选择项目".includes(query)) {
          choices.push({
            label: "选择项目",
            icon: "folder",
            choose: (cleaned) => {
              change(cleaned)
              selectProject()
            }
          })
        }
        if ("引用其他任务".includes(query))
          choices.push({
            label: "引用其他任务",
            icon: "clock",
            choose: (cleaned) => {
              change(cleaned)
              open("reference")
            }
          })
        if (p && "管理资料授权".includes(query))
          choices.push({
            label: "管理资料授权",
            icon: "review",
            choose: (cleaned) => {
              change(cleaned)
              open("permissions")
            }
          })
        return choices
      }
      case "commands": {
        const query = menu.search.toLowerCase()
        if (
          catalog?.enabled.mcp.includes("mdkdebug") &&
          catalog.mcp.some((x) => x.id === "mdkdebug" && !x.disabled) &&
          "mdk_guide 离线工具说明".includes(query)
        )
          choices.push({
            label: "/mdk_guide",
            insertsText: true,
            icon: "code",
            detail: "离线工具说明，可在空格后输入工具名。仅在本机查询。",
            choose: (cleaned) => change({ text: "/mdk_guide " + (cleaned.text ?? text).trim() })
          })
        const available = toolItems.filter((item) => (!item.task || !empty) && (!item.project || !!p))
        if (p)
          available.push({ id: "extensions", label: "管理技能和 MCP" })
        for (const item of available) {
          if (!(item.id + " " + item.label).toLowerCase().includes(query)) continue
          choices.push({
            label: item.label,
            icon: "slash",
            choose: (cleaned) => {
              change(cleaned)
              open(item.id)
            }
          })
        }
        for (const item of catalog?.skills || []) {
          if (
            !catalog?.enabled.skills.includes(item.id) ||
            item.disabled ||
            !item.name.toLowerCase().includes(query)
          )
            continue
          choices.push({
            label: item.name,
            icon: "skill",
            detail: item.description,
            checked: item.id === skill,
            choose: (cleaned) => change({ ...cleaned, skill: item.id === skill ? undefined : item.id })
          })
        }
        return choices
      }
    }
  }

  const choices = listChoices()
  function choose(item: Choice) {
    const [start, end] = menu?.range || [0, 0]
    const cleaned = menu?.range ? { text: text.slice(0, start) + text.slice(end) } : {}
    setMenu(undefined)
    field.current?.focus()
    item.choose(cleaned)
    // 插入可继续输入的命令时保留新文本末尾的光标，只有移除触发词才需要回到原位。
    if (menu?.range && !item.insertsText)
      requestAnimationFrame(() => field.current?.setSelectionRange(start, start))
  }
  // 原生浮层不受窄工具面板及对话滚动区域裁切，窗口缩小时跟随输入框。
  useLayoutEffect(() => {
    const el = popup.current,
      anchor = menu?.anchor
    if (!el || !anchor) return
    const position = () => {
      const rect=anchor.closest(".ac-card")?.getBoundingClientRect()
      const a = menu.kind==="add"&&rect&&rect.top>310?rect:anchor.getBoundingClientRect()
      const up = a.top - 16,
        down = window.innerHeight - a.bottom - 16
      const above = up >= 300 || up > down
      el.style.maxHeight = Math.max(80, above ? up : down) + "px"
      el.style.left = Math.max(8, Math.min(a.left, window.innerWidth - el.offsetWidth - 8)) + "px"
      el.style.top = Math.max(8, above ? a.top - el.offsetHeight - 7 : a.bottom + 7) + "px"
    }
    const dismiss = (e: Event) => {
      if (!el.contains(e.target as Node) && !anchor.contains(e.target as Node)) setMenu(undefined)
    }
    el.showPopover()
    position()
    const observer = new ResizeObserver(position)
    observer.observe(anchor)
    observer.observe(el)
    window.addEventListener("resize", position)
    document.addEventListener("scroll", position, true)
    document.addEventListener("pointerdown", dismiss, true)
    document.addEventListener("focusin", dismiss, true)
    el.querySelector("input")?.focus()
    return () => {
      observer.disconnect()
      window.removeEventListener("resize", position)
      document.removeEventListener("scroll", position, true)
      document.removeEventListener("pointerdown", dismiss, true)
      document.removeEventListener("focusin", dismiss, true)
      if (el.matches(":popover-open")) el.hidePopover()
    }
  }, [menu?.anchor,menu?.kind])
  useEffect(() => {
    popup.current?.querySelector(".ac-current")?.scrollIntoView({ block: "nearest" })
  }, [cursor, menu?.search])
  useEffect(()=>{
    if(!editMenu)return
    const close=(e:Event)=>{if(!editPopup.current?.contains(e.target as Node))setEditMenu(undefined)}
    const keydown=(e:Event)=>{if((e as unknown as KeyboardEvent).key==="Escape")setEditMenu(undefined)}
    document.addEventListener("pointerdown",close,true); document.addEventListener("keydown",keydown)
    return()=>{document.removeEventListener("pointerdown",close,true);document.removeEventListener("keydown",keydown)}
  },[editMenu])
  async function editAction(action:"cut"|"copy"|"paste"|"selectAll"){
    const el=field.current;if(!el)return
    if(action==="selectAll"){
      el.focus()
      el.setSelectionRange(0,el.value.length)
      setEditMenu(undefined)
      return
    }
    const start=el.selectionStart,end=el.selectionEnd
    if(action==="paste"){
      const value=await readClipboard()
      if(value){const next=text.slice(0,start)+value+text.slice(end);change({text:next});requestAnimationFrame(()=>el.setSelectionRange(start+value.length,start+value.length))}
    }else if(start!==end){
      const selected=text.slice(start,end); await writeClipboard(selected)
      if(action==="cut"){const next=text.slice(0,start)+text.slice(end);change({text:next});requestAnimationFrame(()=>el.setSelectionRange(start,start))}
    }
    setEditMenu(undefined);el.focus()
  }

  function key(e: KeyboardEvent) {
    if (composing.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
    if (e.ctrlKey && e.altKey && e.key.toLowerCase()==="s" && !e.shiftKey && !extra) {
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) void capture()
      return
    }
    if(e.ctrlKey&&e.key.toLowerCase()==="u"&&e.target===field.current){e.preventDefault();e.stopPropagation();setMenu(undefined);showExtra("files");return}
    if (menu && e.key === "Escape") {
      e.preventDefault()
      e.stopPropagation()
      setMenu(undefined)
      menu.anchor.focus()
      return
    }
    if (menu && !e.ctrlKey && !e.shiftKey) {
      if (["ArrowDown", "ArrowUp"].includes(e.key) && choices.length) {
        e.preventDefault()
        setCursor((cursor + (e.key === "ArrowUp" ? -1 : 1) + choices.length) % choices.length)
        return
      }
      if (
        e.key === "Enter" &&
        !(e.target instanceof HTMLButtonElement && popup.current?.contains(e.target))
      ) {
        e.preventDefault()
        if (choices[cursor]) choose(choices[cursor])
        return
      }
    }
    if (e.target !== field.current || e.key !== "Enter" || e.shiftKey || e.altKey) return
    e.preventDefault()
    if (ready) {
      setMenu(undefined)
      send(running && e.ctrlKey)
    }
  }

  function suggest(prompt: string) {
    if(!p||!p.active)return chooseProject("prompt:"+prompt)
    setMenu(undefined)
    suggested.current=true
    change({ text: text + (text && !text.endsWith("\n") ? "\n" : "") + prompt })
  }

  function button(kind: MenuName, content: ReactNode, title: string = labels[kind]) {
    return (
      <button
        type="button"
        className={"ac-" + kind}
        ref={kind==="model" ? modelButton : undefined}
        aria-label={labels[kind]}
        title={title}
        aria-expanded={menu?.kind === kind}
        aria-haspopup="listbox"
        onClick={(event) => toggle(kind, event.currentTarget)}
      >
        {content}
      </button>
    )
  }

  const sendLabel = running ? "排队发送" : "发送"
  return (
    <div
      className="ac-compose"
      onKeyDown={key}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault()
          e.dataTransfer.dropEffect = "copy"
          setDrag(true)
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false)
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return
        e.preventDefault()
        setDrag(false)
        void attach(e.dataTransfer.files)
      }}
      onPaste={(e) => {
        if (e.clipboardData.files.length) {
          e.preventDefault()
          void attach(e.clipboardData.files)
        }
      }}
    >
      {extra&&<PlusDialog kind={extra} capture={capture} close={closeExtra} attach={attach} pick={()=>files.current?.click()} open={open}/>}
      {restored&&<div className="ac-recover" role="status">{restored}<button type="button" onClick={()=>dismissDraft()}>确认</button><button type="button" onClick={()=>dismissDraft(true)}>丢弃草稿</button></div>}
      {retryText && !text && !loading && <div className="ac-recover">
        <button type="button" onClick={()=>{
          change({text:retryText})
          if(modelButton.current) toggle("model",modelButton.current)
        }}><Glyph icon="refresh" size={14}/>取回问题并选模型</button>
        <span>只取回文字，附件和引用需重新选择。确认后再发送。</span>
      </div>}
      <div className="ac-strip">
        <div className={"ac-card" + (drag ? " ac-dragging" : "")}>
          <div className="ac-chips">
            {draft.memory && <Chip title="本轮记忆 · 只读" remove={()=>change({memory:undefined})}
              preview={()=>setPreview({title:draft.memory?.title || "记忆",text:draft.memory?.text || "",note:"仅本轮引用 · 发送前复查"})}>
              <Glyph icon="memory" size={14}/><span>{draft.memory.title} · 只读</span>
            </Chip>}
            {draft.evidence && <Chip title="工程核对摘要 · 本轮只读"
              remove={()=>change({evidence:undefined})}
              preview={()=>setPreview({title:"工程核对摘要",text:draft.evidence?.text || "",note:"发送前重新核对 · 本轮只读"})}>
              <Glyph icon="layers" size={14}/><span>工程核对摘要 · 只读</span>
            </Chip>}
            {skill && (
              <Chip title={skill} remove={() => change({ skill: undefined })}>
                <Glyph icon="skill" size={14} />
                <span>{catalog?.skills.find((s) => s.id === skill)?.name || skill}</span>
              </Chip>
            )}
            {selections.map((s, i) => {
              const label = nameOf(s.file) + " " + s.start + "–" + s.end + " 行" + (s.dirty ? " · 草稿" : "")
              return (
                <Chip
                  key={i}
                  title={s.file}
                  remove={() => change({ selections: byIndex(selections, i) })}
                  preview={() => setPreview({ title: label, text: s.text, note: s.file + " · 选区快照" })}
                >
                  <Glyph icon="code" size={14} />
                  <span>{label}</span>
                </Chip>
              )
            })}
            {annotations.map((a,i)=><Chip key={"annotation"+i} title="对话引用" remove={()=>change({annotations:byIndex(annotations,i)})} preview={()=>setPreview({title:"对话引用",text:a.text,note:a.source||"来自当前对话"})}><Glyph icon="copy" size={14}/><span>对话引用 · {a.text.slice(0,24)}{a.text.length>24?"…":""}</span></Chip>)}
            {refs.map((file, i) => (
              <Chip key={file} title={file} remove={() => change({ refs: byIndex(refs, i) })}>
                <Glyph icon="file" size={14} />
                <span>{nameOf(file)}</span>
              </Chip>
            ))}
            {attachments.map((file, i) => (
              <Chip
                key={file.id + i}
                title={file.name}
                remove={() => change({ attachments: byIndex(attachments, i) })}
                preview={() => setPreview({...attachmentPreview(file),
                  ...(file.kind==="image" && /\.png$/i.test(file.name) ? {edit:()=>{
                    setPreview(undefined)
                    void capture(undefined,file.id)
                  }}:{})})}
              >
                {file.kind === "image" ? <img src={file.preview} alt="" /> : <Glyph icon="file" size={14} />}
                <span>{file.name}</span>
              </Chip>
            ))}
            {importing && <small role="status">正在读取附件…</small>}
          </div>
          {hasImages && <small className={imageInput===false ? "ac-warning":"ac-vision"} role="note">
            {imageInput===false ? "当前模型不支持图片，请切换模型或移除图片。" :
              imageInput===true ? "当前模型支持图片输入" : "模型未声明图片能力，发送后由服务确认。"}
          </small>}
          {issues.length > 0 && (
            <div className="ac-warning" role="status">
              {issues.map((a, i) => (
                <div key={i}>
                  {a.name} · {a.warning}
                </div>
              ))}
            </div>
          )}
          <textarea
            ref={field}
            aria-label="输入任务"
            rows={inAssistant?1:3}
            value={text}
            placeholder={inAssistant?"想做什么，直接告诉我":empty?"描述你的需求，或直接拖入文件…":"继续提问，或输入修改意见…"}
            aria-keyshortcuts="Enter Shift+Enter Control+Enter"
            aria-controls={menu?.range ? id : undefined}
            aria-activedescendant={menu?.range && choices[cursor] ? id + cursor : undefined}
            onCompositionStart={() => {
              composing.current = true
              setMenu(undefined)
            }}
            onCompositionEnd={(e) => {
              composing.current = false
              complete(e.currentTarget)
            }}
            onSelect={(e) => {
              if (menu?.range && e.currentTarget.selectionStart !== menu.range[1]) setMenu(undefined)
            }}
            onChange={(e) => {
              change({ text: e.target.value })
              if (!composing.current) complete(e.currentTarget)
            }}
            onContextMenu={(e)=>{e.preventDefault();setMenu(undefined);setEditMenu({x:e.clientX,y:e.clientY})}}
          />
          <div className="ac-controls">
            <input
              hidden
              type="file"
              multiple
              ref={files}
              aria-label="选择附件"
              onChange={(e) => {
                if (e.target.files) void attach(e.target.files)
                e.target.value = ""
              }}
            />
            <button
              type="button"
              title="添加附件"
              aria-label="添加附件"
              disabled={importing}
              aria-expanded={menu?.kind==="add"} onClick={e=>toggle("add",e.currentTarget)}
            >
              <Glyph icon="add" size={17} />
            </button>
            <button type="button" aria-label="截图" title="截图与标注 · Ctrl+Alt+S" disabled={importing}
              onClick={()=>void capture()}>
              <Glyph icon="capture" size={17}/>
            </button>
            {restricted?<span className="round-locked" title={draft.evidence?"工程核对摘要只供分析":"本轮引用记忆，仅供分析"}><Glyph icon="shield" size={15}/>本轮只读 · 不修改文件</span>:button(
              "review",
              <>
                <Glyph icon={options.review ? "review" : "shield"} size={15} />
                {options.review ? "计划模式" : "执行模式"}
                {chevron}
              </>,
              "执行方式 · " + (options.review ? "计划模式" : "执行模式")
            )}
            <div className="ac-space" />
            {showUsage&&<ContextMeter/>}
            {button(
              "model",
              <>
                {provider && <span className={"ac-provider" + (service?.external ? " external" : "")}>{provider}</span>}
                <span>{model || (needsLogin ? "选择模型" : "默认模型")}</span>
                {chevron}
              </>,
              [provider, "模型", model || "沿用默认设置"].filter(Boolean).join(" · ")
            )}
            {button(
              "effort",
              <>
                <span>{effort ? describe(effort) : "默认深度"}</span>
                {chevron}
              </>,
              "思考深度 · " + (effort ? describe(effort) : "沿用默认设置")
            )}
            {running && (
              <button
                type="button"
                className="ac-stop"
                title="停止当前任务"
                aria-label="停止当前任务"
                onClick={stop}
              >
                <Glyph icon="stop" size={15} />
              </button>
            )}
            <button
              type="button"
              className="ac-send"
              aria-label={sendLabel}
              disabled={!ready}
              title={running ? "Enter 排队发送，Ctrl+Enter 立即纠正" : "Enter 发送，Shift+Enter 换行"}
              onClick={(e) => {
                setMenu(undefined)
                send(running && e.ctrlKey)
              }}
            >
              <Glyph icon="send" size={16} />
            </button>
          </div>
        </div>
        {((p&&!active)||running)&&<div className="ac-projects">
          {p&&!active&&!p.targets.length && <small>未找到 Keil AC5 目标，当前工程仅可浏览。</small>}
          {p&&!active&&p.targets.length>0&&<button type="button" data-agent-action="composer-project" className="ac-choose"
            onClick={selectProject} title={projectName}><Glyph icon="folder" size={15}/>选择目标{chevron}</button>}
          {running && <small>Enter 排队 · Ctrl+Enter 立即纠正</small>}
        </div>}
      </div>
      {editMenu&&<div ref={editPopup} className="ac-menu ac-edit-menu" style={{left:editMenu.x,top:editMenu.y}} role="menu">
        <button type="button" role="menuitem" disabled={field.current?.selectionStart===field.current?.selectionEnd} onClick={()=>void editAction("cut")}><span>剪切</span><small>Ctrl + X</small></button>
        <button type="button" role="menuitem" disabled={field.current?.selectionStart===field.current?.selectionEnd} onClick={()=>void editAction("copy")}><span>复制</span><small>Ctrl + C</small></button>
        <button type="button" role="menuitem" onClick={()=>void editAction("paste")}><span>粘贴</span><small>Ctrl + V</small></button>
        <button type="button" role="menuitem" disabled={!field.current?.value} onClick={()=>void editAction("selectAll")}><span>全选</span><small>Ctrl + A</small></button>
      </div>}
      {empty && !inAssistant && (
        <div className="ac-suggestions">
          <button type="button" onClick={() => suggest("请帮我分析当前工程的目录结构、启动流程和关键模块。")}>
            <Glyph icon="overview" size={16}/>分析工程
          </button>
          <button type="button" onClick={() => suggest("请帮我排查以下问题，先定位原因并给出验证方法。\n")}>
            <Glyph icon="trace" size={16}/>排查问题
          </button>
          <button type="button" onClick={() => suggest("请帮我开发以下功能，先确认需求和影响范围。\n")}>
            <Glyph icon="code" size={16}/>开发功能
          </button>
        </div>
      )}

      {menu && (
        <div className={menu.kind==="add"?"ac-menu ac-plus":"ac-menu"} ref={popup} popover="manual">
          <div className="ac-menu-label">{labels[menu.kind]}</div>
          {searchable && !menu.range && (
            <input
              type="search"
              placeholder={menu.kind === "refs" ? "筛选文件" : "搜索命令和技能"}
              aria-controls={id}
              aria-activedescendant={choices[cursor] ? id + cursor : undefined}
              value={menu.search}
              onChange={(e) => {
                setCursor(0)
                setMenu({ ...menu, search: e.target.value })
              }}
            />
          )}
          <div id={id} role="listbox" aria-label={labels[menu.kind]}>
            {choices.map((item, i) => (
              <Fragment key={i}>{item.group&&<div className="ac-menu-label">{item.group}</div>}
              <button
                type="button"
                id={id + i}
                key={i}
                role="option"
                aria-selected={item.checked ?? false}
                className={cursor === i ? "ac-current" : ""}
                title={item.detail || item.label}
                onClick={() => choose(item)}
                onPointerMove={() => setCursor(i)}
              >
                {item.icon && <Glyph icon={item.icon} />}
                <span>
                  {item.label}
                  {item.detail && <small>{item.detail}</small>}
                </span>
                {item.checked && <Glyph icon="check" size={15} />}
              </button></Fragment>
            ))}
            {!choices.length && (
              <small>{menu.kind === "refs" ? "未找到可引用的文件或任务" : "没有匹配的命令或技能"}</small>
            )}
          </div>
          {menu.kind === "model" && catalog?.warning && (
            <small className="ac-warning">{catalog.warning}</small>
          )}
          {menu.kind === "effort" && !efforts.length && (
            <small>{model ? "暂未确认该模型支持的档位，沿用服务默认设置。" : "选择模型后可查看可用档位。"}</small>
          )}
          {menu.kind === "refs" && choices.length >= 60 && (
            <small>最多显示 60 个文件，请输入文件名筛选。</small>
          )}
        </div>
      )}
      {preview && <PreviewDialog item={preview} close={() => setPreview(undefined)} />}
    </div>
  )
}
