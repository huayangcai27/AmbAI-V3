import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react"
import { ToolPaths } from "../Dialogs"
import { invoke, set, useIDE, put, readLocal } from "../store"
import { AccountLabel, accountName } from "./Account"
import { Glyph } from "./ComposerIcon"
import { openTool,chooseProject, closeSettings, openAccount, openSettings, useAgent } from "./session"
import "./preferences.css"
import { LearningSettings } from "./Learning"
import { categories, type Submission, kinds, type Channel, type Feedback, type SupportView, type SupportCommand } from "../../shared/support"
import {choices,choose,useSkin,type Choice} from "../skin"
import {defaultAssistantName,renameAssistant,perform,reloadCatalog} from "./session"
import {Art,symbols} from "./SettingsArt"
import {byPage,initial,pages,groups,usePersonal,setPersonal,type SettingsPage} from "./personal"
import {chord,Controls,Models,useDesktop,loadDesktop} from "./SettingsControls"
import "./settingsCenter.css"

const marks = {
  account: "M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-2q0-5 8-5t8 5v2",
  switch: "M3 8h17l-4-4M21 16H4l4 4",
  logout: "M10 4H5q-2 0-2 2v12q0 2 2 2h5m-1-8h12m-5-5 5 5-5 5",
  settings: "M10 3h4l1 2 2 1 2-.5L21 9l-1.5 2v2l1.5 2-2 3.5-2-.5-2 1-1 2h-4l-1-2-2-1-2 .5L3 15l1.5-2v-2L3 9l2-3.5 2 .5 2-1ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  support:"M4 4h16v13H9l-5 4ZM8 9h8M8 12h5",
  learning:"M4 5h16v14H4ZM12 6v12M7 9h2m6 0h2M7 12h2m6 0h2",
  appearance:"M12 3a9 9 0 1 0 0 18q3 0 2-3t3-4q5 1 4-4t-9-7ZM7 12h.5M11 8h.5M16 9h.5",
  keys: "M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2ZM6 9h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M8 15h8",
  back: "M20 12H4m7-7-7 7 7 7",
  paths: "m14 5 2 2 4-4a6 6 0 0 1-7.4 7.8L5 19a2 2 0 0 1-3-3l8.1-7.4A6 6 0 0 1 18 1l-4 4Z",
  search: "M20 20l-4.8-4.8M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0"
}
function Mark({ id }: { id: keyof typeof marks }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={marks[id]} />
    </svg>
  )
}

function Logo() {
  return (
    <span className="aw-logo" aria-hidden="true">
      <svg viewBox="0 0 32 32">
        <path d="M4 24 14 6h5L9 24Z" fill="currentColor" />
        <path d="m15 21 6-11 7 14h-5l-2-5-1 2Z" fill="#92e7cb" />
      </svg>
    </span>
  )
}

function Identity() {
  const account = useAgent((s) => s.catalog?.account)
  const retry = useAgent((s) => s.catalog?.retryLogin)
  const name = account ? accountName(account) : "AmbAI"
  return (
    <div className="ap-identity">
      <Logo />
      <div>
        <b title={name}>{name}</b>
        <span>{account ? account.external ? "外网自定义 API" : "内网账号 · New API" : retry ? "等待重新连接" : "未登录"}</span>
      </div>
      {account && !account.external && <small title={"剩余额度 " + account.quota}>{account.quota}</small>}
    </div>
  )
}

function ThemeMenu(){
  const choice=useSkin(s=>s.choice)
  const panel=useRef<HTMLDivElement>(null)
  const trigger=useRef<HTMLButtonElement>(null)
  const [visible,show]=useState(false)
  function reveal(focus=false){
    const el=panel.current!,rect=trigger.current!.getBoundingClientRect()
    if(!el.matches(":popover-open"))el.showPopover()
    el.style.left=Math.min(window.innerWidth-el.offsetWidth-8,rect.right)+"px"
    el.style.top=Math.max(8,Math.min(rect.top-6,window.innerHeight-el.offsetHeight-8))+"px"
    show(true)
    if(focus)el.querySelector<HTMLButtonElement>('[aria-checked=true]')?.focus()
  }
  function hide(){panel.current?.hidePopover();show(false)}
  return <div className="theme-root" onMouseLeave={()=>{if(!panel.current?.contains(document.activeElement))hide()}} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))hide()}}
    onKeyDown={e=>{
      if(e.key==="ArrowRight"){e.stopPropagation();reveal(true);return}
      if(!visible)return
      if(e.key==="ArrowLeft"||e.key==="Escape"){
        e.stopPropagation();e.preventDefault();hide();trigger.current?.focus()
      }else if(["ArrowDown","ArrowUp","Home","End"].includes(e.key)){
        e.stopPropagation();e.preventDefault()
        const list=Array.from(panel.current!.querySelectorAll("button"))
        const i=list.indexOf(document.activeElement as HTMLButtonElement)
        list[e.key==="Home"?0:e.key==="End"?list.length-1:(i+list.length+(e.key==="ArrowDown"?1:-1))%list.length]?.focus()
      }
    }}>
    <button role="menuitem" data-account="theme" ref={trigger} aria-haspopup="menu" aria-expanded={visible}
      onMouseEnter={()=>reveal()} onClick={e=>{e.stopPropagation();reveal(e.detail===0)}}>
      <Mark id="appearance"/>主题<kbd>{choices[choice]}　›</kbd>
    </button>
    <div ref={panel} className="theme-flyout" popover="manual" role="menu" aria-label="选择主题">
      {(Object.keys(choices) as Choice[]).map(id=><button key={id} role="menuitemradio" data-theme={id}
        aria-checked={choice===id} onClick={()=>choose(id)}><i/>{choices[id]}{choice===id&&<Glyph icon="check" size={15}/>}</button>)}
    </div>
  </div>
}

export function ProfileMenu() {
  const person=usePersonal(s=>s.value)
  const catalog = useAgent((s) => s.catalog)
  const blocked = useAgent((s) => !!(s.settings || s.dialog || s.accountOpen))
  const [visible, show] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const menu = useId()
  const logged = !!(catalog?.account || catalog?.retryLogin)
  const manage = catalog?.account ? "账号管理" : catalog?.retryLogin ? "重新连接" : "登录模型服务"

  useLayoutEffect(() => {
    if (!visible) return
    if (blocked) {
      show(false)
      return
    }
    const root = wrap.current!
    root.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true })
    const outside = (e: Event) => {
      if (!root.contains(e.target as Node)) show(false)
    }
    document.addEventListener("pointerdown", outside)
    document.addEventListener("focusin", outside)
    return () => {
      document.removeEventListener("pointerdown", outside)
      document.removeEventListener("focusin", outside)
    }
  }, [visible, blocked])

  function dismiss() {
    show(false)
    trigger.current?.focus({ preventScroll: true })
  }
  function key(e: KeyboardEvent<HTMLDivElement>) {
    if (e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.shiftKey) return
    if (!visible && e.key !== "ArrowUp" && e.key !== "ArrowDown") return
    if (!["ArrowDown", "ArrowUp", "Home", "End", "Escape"].includes(e.key)) return
    e.preventDefault()
    e.stopPropagation()
    if (e.key === "Escape") return dismiss()
    if (!visible) return show(true)
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    const index = items.findIndex((item) => item === document.activeElement)
    const next = index + (e.key === "ArrowUp" ? -1 : 1)
    items[e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : (next + items.length) % items.length]?.focus()
  }
  return (
    <div className="aw-local ap-profile" ref={wrap} onKeyDown={key}>
      <button
        className="aw-row"
        ref={trigger}
        data-account="open"
        aria-haspopup="menu"
        aria-controls={visible ? menu : undefined}
        aria-expanded={visible}
        title="账号与设置"
        onClick={() => show(!visible)}
      >
        {person.avatar?<img className="gs-profile" src={person.avatar} alt="头像"/>:<Logo />}
        {person.name?<span>{person.name}</span>:<AccountLabel />}
        <Glyph icon="down" size={13} />
      </button>
      <button className="gs-gear" title="设置中心" aria-label="设置中心" onClick={()=>openSettings()}><Mark id="settings"/></button>
      {visible && (
        <div className="ap-profile-menu" id={menu} role="menu" aria-label="账号与设置" onClick={(e) => {
          if ((e.target as Element).closest("button")) dismiss()
        }}>
          <Identity />
          <hr />
          <button role="menuitem" data-account="manage" onClick={() => openAccount(true)}>
            <Mark id="account" />{manage}
          </button>
          {logged && (
            <button role="menuitem" data-account="menu-switch" onClick={() => openAccount("switch")}>
              <Mark id="switch" />切换模型服务
            </button>
          )}
          <hr />
          <ThemeMenu/>
          <button role="menuitem" data-account="settings" onClick={() => openSettings()}>
            <Mark id="settings" />设置<kbd>{person.shortcuts.settings}</kbd>
          </button>
          <button role="menuitem" data-account="keys" onClick={() => openSettings("keys")}>
            <Mark id="keys" />快捷键
          </button>
          {logged && (
            <>
              <hr />
              <button role="menuitem" data-account="menu-logout" onClick={() => openAccount("logout")}>
                <Mark id="logout" />退出登录
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function AccountSettings() {
  const catalog = useAgent((s) => s.catalog)
  const task = useAgent((s) => s.task)
  const selected = useAgent((s) => s.draft.options.model)
  const account = catalog?.account
  const retry = catalog?.retryLogin
  const notice = catalog?.loginNotice || account?.warning
  const logged = !!(account || retry)
  const label = account ? accountName(account) : retry ? "等待重新连接" : "尚未登录"
  return (
    <>
      <h2>模型服务</h2>
      <div className="ap-group">
        <div className="ap-row">
          <div>
            <b>{label}</b>
            <p>
              {account
                ? account.external
                  ? "外网自定义 API　" + account.baseUrl
                  : "公司 New API　剩余额度 " + account.quota
                : retry ? "连接恢复前可继续使用本机工具。" : "可使用内网账号或外网自定义 API。"}
            </p>
          </div>
          <div className="ap-buttons">
            <button data-settings="manage" onClick={() => openAccount(true)}>
              <Mark id="account" />{account ? "账号管理" : retry ? "重新连接" : "登录模型服务"}
            </button>
            {logged && (
              <button data-settings="switch" onClick={() => openAccount("switch")}>
                <Mark id="switch" />切换模型服务
              </button>
            )}
          </div>
        </div>
        {account && (
          <div className="ap-row">
            <div>
              <b>登录状态</b>
              {!catalog?.loginNotice && <p>重启后自动恢复上次使用的模型服务。主动退出后需重新登录。</p>}
            </div>
            <span className="ap-status">已登录</span>
          </div>
        )}
        {notice && <p className="ap-warning" role="alert">{notice}</p>}
      </div>
      <h2>本任务的模型</h2>
      <div className="ap-group">
        <div className="ap-row">
          <div>
            <b>{task?.title || "新建任务"}</b>
            <p>在输入框旁选择模型和思考深度，只对当前任务生效。</p>
          </div>
          <span>{catalog?.models.length ? selected || catalog.defaultModel || "默认模型" : "暂无可用模型"}</span>
        </div>
      </div>
      <p className="ap-note">切换模型服务或退出登录会保留项目、任务、草稿和资料授权。Keil 工具与手动操作仍可使用。</p>
      {logged && (
        <button data-settings="logout" onClick={() => openAccount("logout")}>
          <Mark id="logout" />退出登录
        </button>
      )}
    </>
  )
}

// 只取图片像素，原始文件名、路径和元数据不进入反馈。
async function feedbackImage(file:File){
  if(!["image/png","image/jpeg"].includes(file.type)||file.size>8*1024*1024)
    throw Error("请选择不超过 8 MiB 的 PNG 或 JPEG 截图")
  const image=await createImageBitmap(file)
  try{
    if(Math.max(image.width,image.height)>4096)throw Error("截图长边不能超过 4096 像素")
    const canvas=document.createElement("canvas")
    canvas.width=image.width
    canvas.height=image.height
    const context=canvas.getContext("2d")
    if(!context)throw Error("无法预览截图")
    context.drawImage(image,0,0)
    const png=canvas.toDataURL("image/png")
    if(png.length>2800000 || !png.startsWith("data:image/png;base64,"))throw Error("请裁剪截图，转为 PNG 后须小于 2 MiB")
    return png
  }finally{image.close()}
}
function Support({upgrade}:{upgrade:boolean}){
  const build=useIDE(s=>s.host?.buildLabel)
  const tools=useIDE(s=>s.host?.tools)
  const [diagnostics,report]=useState("")
  const [screenshot,picture]=useState("")
  const [body,write]=useState(()=>readLocal("feedback.draft",""))
  async function attachment(file:File){
    lock(true);note("")
    try{
      if(/\.(log|txt)$/i.test(file.name)){
        if(file.size>64000)throw Error("请选择不超过 64 KB 的 UTF-8 文本")
        const log=new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer())
        const full=[diagnostics,log].filter(Boolean).join("\n")
        if(!log.trim()||log.includes("\0")||full.length>16000)throw Error("诊断与日志须为有效文本，合计最多 16000 字符")
        report(full)
      }else picture(await feedbackImage(file))
    }catch(e){note("未添加附件，"+String(e))}
    finally{lock(false)}
  }
  async function attachRuntime(){
    lock(true)
    try{
      const logs=(await invoke("agentSupport",{action:"diagnostics"})).diagnostics
      const full=[diagnostics,logs].filter(Boolean).join("\n")
      if(!logs||full.length>16000)throw Error("请先精简其他附件文字")
      report(full)
      note("已加入最近 50 条以内的本机记录，时间为 UTC。请核对后再提交。")
    }catch(e){note("读取诊断失败，"+String(e))}
    finally{lock(false)}
  }
  function environment(){
    const labels={uv4:"Keil",svn:"SVN",codex:"Codex CLI",python:"Python"} as const
    const lines=Object.entries(labels).map(([key,label])=>label+"　"+(tools?.[key as keyof typeof labels]?"已配置路径":"未配置路径"))
    report(["AmbAI "+(build||"开发版"),navigator.platform+" · "+innerWidth+" × "+innerHeight,...lines].join("\n"))
  }
  const [status,note]=useState("")
  const emptySubmission:Submission={category:"固件开发经验",author:"",scope:"",verification:""}
  const [entry,editEntry]=useState<Submission>(emptySubmission)
  const [kind,choose]=useState<Feedback["kind"]>("功能建议")
  const [title,name]=useState(()=>readLocal("feedback.title",""))
  const [area,pick]=useState("Agent")
  const [view,show]=useState<SupportView>()
  const [busy,lock]=useState(false)
  const [channel,change]=useState<Channel>("stable")
  useEffect(()=>{void invoke("agentSupport",{action:"list"}).then(show,e=>note(String(e)))},[])
  function clear(){
    put("feedback.draft","");put("feedback.title","");write("");name("");report("");picture("");editEntry(emptySubmission)
  }
  async function act(command:SupportCommand){
    lock(true);note("")
    try{
      const result=await invoke("agentSupport",command)
      show(result)
      if(command.action==="submit"){
        clear()
        note(result.tickets[0].pending?"已保存至我的反馈，可手动重试":"已收到服务回执")
      }
      if(result.folder)note("安装包已核验。保存工作并关闭 AmbAI 后再安装。目录 "+result.folder)
    }catch(e){note(String(e))}
    finally{lock(false)}
  }
  const sharing=kind==="公共资源审核"
  const ticket={kind,submission:sharing?entry:undefined,module:sharing?"资源中心":area,body:body.trim(),title:title.trim(),version:(build||"开发版").slice(0,100),
    diagnostics:sharing?undefined:diagnostics.trim()||undefined,screenshot:sharing?undefined:screenshot||undefined}
  const preview=["AmbAI · "+ticket.version,kind+" / "+ticket.module+" / "+title,sharing?Object.values(entry).join(" · "):"",ticket.body,ticket.diagnostics].filter(Boolean).join("\n")
  const update=view?.update
  return <>
    {!upgrade&&<><h2>首次使用</h2>
    <div className="ap-group">
      <div className="ap-row"><div><b>1　打开工程</b><p>打开本机项目、新建工程或从 SVN 检出。</p></div><button onClick={()=>chooseProject()}>选择项目</button></div>
      <div className="ap-row"><div><b>2　检查开发工具</b><p>Keil AC5 用于编译。J-Link 用于下载和调试。</p></div><button onClick={()=>openSettings("paths")}>工具路径</button></div>
      <div className="ap-row"><div><b>3　按需登录</b><p>浏览工程和手动使用 IDE 无需模型账号。</p></div><button onClick={()=>openSettings("account")}>账号与模型</button></div>
    </div>
    <h2>反馈建议</h2>
    <p className="ap-note">{view?.origin?"提交填写内容、软件版本与下方预览的附件至 "+view.origin:"公司管理服务未配置，可先保存草稿或复制反馈。"} 请勿填写密码、令牌及项目源码。</p>
    </>}
    <fieldset disabled={busy} className="ap-support">{!upgrade?<>
      <div>
        <select aria-label="反馈类型" value={kind} onChange={e=>choose(e.target.value as Feedback["kind"])}>
          {kinds.map(t=><option key={t}>{t}</option>)}
        </select>
        <select hidden={sharing} aria-label="所属模块" value={area} onChange={e=>pick(e.target.value)}>
          {["Agent","Keil 构建与调试","项目管理","编译","仿真调试","测试验证","资源中心","安装更新","其他"].map(t=><option key={t}>{t}</option>)}
        </select>
        <input aria-label="反馈标题" value={title} maxLength={100} placeholder="反馈标题"
          onChange={e=>{name(e.target.value);put("feedback.title",e.target.value)}}/>
      </div>
      {sharing&&<>
        <small>仅提交下方文字和标题，审核通过后共享至公共 SVN。请移除凭据、本机路径和源码。</small>
        <div>
          <select aria-label="知识分类" value={entry.category} onChange={e=>editEntry({...entry,category:e.target.value as Submission["category"]})}>
            {categories.map(c=><option key={c}>{c}</option>)}
          </select>
          <input aria-label="贡献者" placeholder="贡献者署名" maxLength={60} value={entry.author} onChange={e=>editEntry({...entry,author:e.target.value})}/>
          <input aria-label="适用范围" placeholder="适用范围" maxLength={200} value={entry.scope} onChange={e=>editEntry({...entry,scope:e.target.value})}/>
        </div>
        <input aria-label="验证说明" placeholder="已做哪些验证？若尚未验证，请注明。" maxLength={300} value={entry.verification} onChange={e=>editEntry({...entry,verification:e.target.value})}/>
      </>}
      <textarea maxLength={4000} aria-label="反馈建议" value={body}
        placeholder={sharing?"填写可共享的经验正文":"在哪一步遇到了什么问题？你希望怎样改进？"}
        onChange={e=>{write(e.target.value);put("feedback.draft",e.target.value);note("")}}/>
      {!sharing&&<><div>
        <button disabled={!!diagnostics} onClick={environment}>附带环境摘要</button>
        <button onClick={attachRuntime}>预览运行日志</button>
        <input aria-label="添加截图或日志" type="file" accept=".log,.txt,.png,.jpg,.jpeg" onChange={e=>{
          const file=e.target.files?.[0]
          e.target.value=""
          if(file)void attachment(file)
        }}/>
      </div>
      <small>可选 1 张截图及 UTF-8 日志。请检查并移除敏感内容。未提交的附件在离开此页后清除。</small>
      {diagnostics&&<>
        <textarea aria-label="诊断预览" maxLength={16000} value={diagnostics} onChange={e=>report(e.target.value)}/>
        <div><button onClick={()=>report("")}>移除诊断</button>
        <button onClick={()=>navigator.clipboard.writeText(diagnostics).then(()=>note("诊断已复制"),()=>note("请手动选择文字复制"))}>复制诊断</button></div>
      </>}
      {screenshot&&<div><img alt="待提交截图" src={screenshot}/><button onClick={()=>picture("")}>移除截图</button></div>}
      </>}
      <div>
        <button disabled={!view?.origin||!ticket.title||!ticket.body||(sharing&&Object.values(entry).some(x=>!x.trim()))} onClick={()=>act({action:"submit",ticket})}>{sharing?"提交审核":"提交反馈"}</button>
        <button disabled={!ticket.body} onClick={()=>navigator.clipboard.writeText(preview).then(()=>note("已复制反馈文字，不含截图"),()=>note("未能复制，请手动选择文字"))}>复制反馈</button>
        <button onClick={()=>{clear();note("已清空")}}>清空草稿</button>
      </div>
      {!!view?.tickets.length&&<h3>我的反馈</h3>}
      {view?.tickets.map(t=><details key={t.id}>
        <summary>{t.title}　·　{t.status}</summary>
        <p>{t.module} · {t.kind} · {t.version}</p>
        {t.submission&&<p>{Object.values(t.submission).join(" · ")}</p>}
        <p>{t.body}</p>
        {t.diagnostics&&<p>{t.diagnostics}</p>}
        {t.screenshot&&<img src={t.screenshot} alt="随反馈提交的截图"/>}
        {t.reply&&<p>开发者回复　{t.reply}</p>}
        <button onClick={()=>act({action:"refresh",id:t.id})}>{t.pending?"重试提交":"查询进度"}</button>
        <button onClick={()=>{if(confirm("移除后将无法再次查询。只删除本机记录，继续吗？"))void act({action:"remove",id:t.id})}}>移除本机记录</button>
      </details>)}
      </>:<><h2>版本更新</h2>
      <div>
        <span>{ticket.version}</span>
        <select aria-label="推送渠道" value={channel} onChange={e=>{change(e.target.value as Channel);show(v=>v&&{...v,update:undefined});note("")}}>
          <option value="stable">正式版</option><option value="beta">测试版</option>
        </select>
        <button disabled={!view?.origin} onClick={()=>act({action:"check",channel})}>检查渠道版本</button>
      </div>
      {update===null&&<p>此渠道暂无推送。</p>}
      {update&&<><p>{update.version}　{update.notes}</p>
        <button onClick={()=>act({action:"download",channel,seq:update.seq,digest:update.digest})}>下载安装包并核验</button></>}
      <small>下载完成后由你启动安装器，支持回退上一版。程序运行期间不会切换版本。</small>
      </>}<p role="status">{busy?"正在处理…":status}</p>
    </fieldset>
  </>
}
// 同一个环境检查在切换分类或工具通知重发时共享，避免抢占工作区。
type EnvironmentRows = import("../../shared/types").Result<"environment">
let diagnosing:Promise<EnvironmentRows>|undefined
function environmentCheck(){
  return diagnosing??=invoke("environment",{}).finally(()=>{diagnosing=undefined})
}
function Paths() {
  const error = useIDE((s) => s.error)
  const build = useIDE(s => s.host?.buildLabel)
  const tools = useIDE(s => s.host?.tools)
  const [checking, pending] = useState(false)
  const [fix,suggest]=useState<Partial<import("../../shared/types").Tools>>({})
  async function repair(){
    if(!confirm("只恢复上面列出的失效路径并重新检查，不安装工具。继续吗？"))return
    pending(true)
    try{
      await invoke("repairTools",{apply:fix})
      suggest({})
    }catch(e){set({error:String(e)})}finally{pending(false)}
  }
  const signature=JSON.stringify(tools)
  const [report, show] = useState<{ signature: string; rows: EnvironmentRows }>()
  useEffect(()=>{if(tools)void inspect()},[signature])
  async function inspect() {
    pending(true)
    set({ error: "" })
    try {
      suggest(await invoke("repairTools",{}))
      show({ signature, rows: await environmentCheck() })
    } catch (e) {
      set({ error: String(e) })
    } finally {
      pending(false)
    }
  }
  return (
    <div className="agent-tool-content" data-tool-panel="settings">
      <div className="ap-health">
        <div><strong>运行环境{build && " · " + build}</strong>
          <button disabled={checking} onClick={inspect}>{checking ? "正在检查…" : "检查运行环境"}</button>
        </div>
        <p>这里只检查本机工具。打开工程后可在「平台与依赖」核对芯片、器件包和编译器版本。调试连接在开始调试时检查。</p>
        {!!Object.keys(fix).length&&<div className="gs-sample"><b>以下路径已失效，发现可用替代项</b>
        {Object.entries(fix).map(([k,path])=><p key={k}>{k}　{path}</p>)}<button disabled={checking} onClick={repair}>采纳建议并重新检查</button></div>}
        {report && report.signature === signature && <ul aria-live="polite">
          {report.rows.map(row => <li key={row.name}>
            <span>{row.name}</span>
            <span className={row.issues.length ? "ap-missing" : "ap-ok"}>{row.issues.join(" · ") || row.detail || "检查通过"}</span>
          </li>)}
        </ul>}
      </div>
      {error && (
        <div className="tool-error" role="alert">
          <span>{error}</span>
          <button aria-label="关闭错误提示" onClick={() => set({ error: "" })}><Glyph icon="close" /></button>
        </div>
      )}
      <div className="gs-filter"><button onClick={closeSettings}>开始使用</button><button onClick={()=>chooseProject()}>打开项目</button><button onClick={()=>openTool("resourceCenter")}>补充公共资源</button></div>
      <p>可手动选择工具，重查会恢复自动发现。内置组件损坏时请用已核验的安装包修复。代码索引可在存储中清理，打开 IDE 后重建。</p>
      <details><summary>高级 · 工具路径与手动配置</summary><ToolPaths /></details>
    </div>
  )
}

function Settings({page}:{page:SettingsPage}){
 const [query,search]=useState(""),[full,maximize]=useState(false),[changed,filter]=useState(false)
 const [closed,collapse]=useState<string[]>([])
 const [navOpen,showNav]=useState(false)
 const label=pages.find(x=>x[0]===page)?.[1]
 const groupName=groups.find(([, ...items])=>items.some(x=>x[0]===page))?.[0]
 const input=useRef<HTMLInputElement>(null),body=useRef<HTMLDivElement>(null)
 const positions=useRef<Partial<Record<SettingsPage,number>>>({})
 const {value,notice,undo}=usePersonal(),theme=useSkin(s=>s.choice),bot=useAgent(s=>s.assistantName)
 const desktop=useDesktop(s=>s.prefs)
 useEffect(()=>{void loadDesktop()},[])
 const modified=(id:SettingsPage)=>(id==="general"&&desktop&&(desktop.boot||desktop.tray||!desktop.resume))||(id==="appearance"&&theme!=="cat")||(id==="bot"&&bot!==defaultAssistantName)||byPage[id]?.some(k=>JSON.stringify(initial[k])!==JSON.stringify(value[k]))
 const q=query.trim().toLowerCase()
 const hits=pages.filter(([id,label,,words])=>(!changed||modified(id))&&[label,words,id].join(" ").toLowerCase().includes(q))
 const [jump,locate]=useState(0)
 function go(id:SettingsPage){showNav(false);openSettings(id);locate(n=>n+1)}
 useLayoutEffect(()=>{
   const previous=document.activeElement
   input.current?.focus()
   return ()=>{if(previous instanceof HTMLElement) requestAnimationFrame(()=>previous.isConnected&&previous.focus({preventScroll:true}))}
 },[])
 useLayoutEffect(()=>{
   const el=body.current!
   el.scrollTop=positions.current[page]||0
   if(q){
     const row=Array.from(el.querySelectorAll<HTMLElement>(".ap-row,[data-item],tr,h2,summary,.ap-health li")).find(x=>x.textContent?.toLowerCase().includes(q))
     if(row){
       let section=row.closest("details")
       while(section){section.open=true;section=section.parentElement?.closest("details")||null}
       row.scrollIntoView({block:"center"})
       row.classList.add("gs-hit")
       const timer=setTimeout(()=>row.classList.remove("gs-hit"),2200)
       return ()=>{clearTimeout(timer);row.classList.remove("gs-hit")}
     }
   }
 },[page,jump])
 function reset(){
   const patch=Object.fromEntries((byPage[page]||[]).map(k=>[k,initial[k]]))
   if(page==="general"&&desktop){
     if(desktop.boot&&!confirm("恢复通用默认设置会关闭 Windows 开机启动，继续吗？"))return
     perform(async()=>{
       if(desktop.boot)await loadDesktop("boot",false)
       if(desktop.tray)await loadDesktop("tray",false)
       if(!desktop.resume)await loadDesktop("resume",true)
     })
   }
   if(page==="appearance")choose("cat")
   if(page==="bot")renameAssistant(defaultAssistantName)
   setPersonal(patch,"本页偏好已恢复",()=>{
     if(page==="general"&&desktop)perform(async()=>{
       if(desktop.tray)await loadDesktop("tray",true)
       if(!desktop.resume)await loadDesktop("resume",false)
       if(desktop.boot&&confirm("同时重新开启 Windows 开机启动？"))await loadDesktop("boot",true)
     })
     if(page==="appearance")choose(theme)
     if(page==="bot")renameAssistant(bot)
     if(page==="account")perform(reloadCatalog)
   })
   if(page==="account")perform(reloadCatalog)
 }
 return <div className="gs-shade" onMouseDown={e=>{if(e.target===e.currentTarget)closeSettings()}}>
 <div role="dialog" aria-label="设置中心" aria-modal="true" className={"ap-settings gs-center"+(full?" gs-full":"")+(navOpen?" gs-nav-open":"")} data-settings-page={page}
 onKeyDown={e=>{if(!e.defaultPrevented&&chord(e.nativeEvent)===value.shortcuts.find){e.preventDefault();input.current?.focus();input.current?.select()}}}>
 <aside className="gs-side"><div className="gs-top"><div className="gs-brand"><Logo/>AmbAI<span>设置</span><button className="gs-nav-back" aria-label="返回设置页" onClick={()=>showNav(false)}><Art name="ChevronRight"/></button></div>
 <label className="ap-search"><Art name="Search"/><input type="search" data-settings="search" aria-label="搜索设置" placeholder="搜索设置" ref={input} value={query} onChange={e=>search(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"&&!e.nativeEvent.isComposing&&hits.length)go(hits[0][0])}}/><kbd>{value.shortcuts.find.replaceAll("+"," ")}</kbd></label></div>
 <nav aria-label="设置导航">
 {(q||changed)&&<p role="status">{hits.length?hits.length+" 个结果":"未找到相关设置"}</p>}
 {groups.map(([group,...items])=>{
   const rows=items.filter(item=>hits.some(x=>x[0]===item[0]))
   if(!rows.length)return null
   const open=!!q||!closed.includes(group)
   return <div key={group}><button className="gs-group" aria-expanded={open} onClick={()=>collapse(open?[...closed,group]:closed.filter(x=>x!==group))}>{group}<Glyph icon="down"/></button>
   {open&&rows.map(([id,label])=><button key={id} data-settings={id} aria-current={page===id?"page":undefined} onClick={()=>go(id)}>
   <Art name={symbols[pages.findIndex(item=>item[0]===id)]}/>{label}{modified(id)&&<i title="已修改"/>}</button>)}</div>
 })}
 {q&&<button onClick={()=>search("")}><Art name="X"/>清除搜索</button>}
 </nav>
 <footer><span role="status"><i/>{notice||"本机设置"}</span><button aria-pressed={changed} onClick={()=>filter(!changed)}>{changed?"查看全部":"只看已修改"}</button></footer></aside>
 <section className="ap-main" aria-labelledby="ap-title">
 <header className="gs-title"><button className="gs-mobile" aria-label="设置分类" onClick={()=>showNav(true)}><Art name="Menu"/></button>
 <span>{groupName}</span><Art name="ChevronRight"/><b>{label}</b>
 <button disabled={!undo} onClick={undo}><Art name="Undo2"/>撤销</button><i/>
 <button title={full?"还原":"最大化"} aria-label={full?"还原":"最大化"} onClick={()=>maximize(!full)}><Art name={full?"Minimize2":"Maximize2"}/></button>
 <button data-settings="back" aria-label="关闭设置" title="关闭设置 Esc" onClick={closeSettings}><Art name="X"/></button></header>
 <div className="gs-body" ref={body} onScroll={e=>{positions.current[page]=e.currentTarget.scrollTop}}>
 <div key={page}><div className="gs-heading"><h1 id="ap-title">{label}</h1>
 {byPage[page]&&<button disabled={!modified(page)} onClick={reset}><Art name="RotateCcw"/>恢复本页默认</button>}</div>
 {page==="support"||page==="upgrade"?<Support upgrade={page==="upgrade"}/>:page==="learning"?<LearningSettings/>:page==="account"?<><AccountSettings/><Models/></>:page==="paths"?<Paths/>:<Controls page={page}/>}</div>
 </div></section></div></div>
}
export function Preferences(){
 const page=useAgent(s=>s.settings)
 return page?<Settings page={page}/>:null
}
