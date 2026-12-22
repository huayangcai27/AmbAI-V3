import { useLayoutEffect, useRef, useState } from "react"
import { invoke } from "../store"
import { ThemeGallery } from "./SettingsControls"
import { Art } from "./SettingsArt"
import { AssistantPortrait, useSkin } from "./Studio"
import { personal, setPersonal, usePersonal } from "./personal"
import { useAgent } from "./session"
import "./onboarding.css"

const steps = ["初次见面", "工作偏好", "开发环境", "AI 服务", "认识 AmbAI", "开始工作"]
const fields = ["嵌入式开发", "上位机开发", "硬件调试", "设备通信", "测试与验证", "技术文档"]
const features = [
  ["BookOpen", "读懂工程", "打开已有工程，查看目录、构建目标和工程资料。"],
  ["MessageCircleMore", "和助理讨论", "在项目对话里提问，按需附上代码和日志。"],
  ["ShieldCheck", "检查修改", "查看代码差异和检查点，再决定是否保留修改。"],
  ["ChartNoAxesColumn", "跟进任务", "到任务中心查看进度、执行记录和待确认事项。"]
] as const

type Action = "skip" | "project" | "create" | "chat" | "workbench"

export function Onboarding({ login, finish }: { login: () => void; finish: (action: Action) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const skin = useSkin(s => s.skin)
  const bot = useAgent(s => s.assistantName) || "A宝"
  const account = useAgent(s => s.catalog?.account)
  const motion = usePersonal(s => s.value.motion)
  const [step, go] = useState(0)
  const [name, setName] = useState(() => personal().name)
  const [field, setField] = useState(() => personal().field)
  const [checking, busy] = useState(false)
  const [error, fail] = useState("")
  const [report, show] = useState<import("../../shared/types").Result<"environment">>()
  const selected = field.split("、").filter(Boolean)

  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useLayoutEffect(() => { heading.current?.focus() }, [step])

  async function inspect() {
    busy(true)
    fail("")
    show(undefined)
    try {
      show(await invoke("environment", {}))
    } catch (e) {
      fail(String(e))
    } finally {
      busy(false)
    }
  }
  function next() {
    if (step === 1 && !checking && !report && !error) void inspect()
    go(step + 1)
  }
  function complete(action: Action) {
    // 只在完成时保存填写过的资料，避免跳过或重看时覆盖原有偏好。
    const patch = { name: name.trim(), field: field.trim() }
    if (step === 5 && (patch.name !== personal().name || patch.field !== personal().field)) setPersonal(patch)
    finish(action)
  }
  const titles = [
    "你好，我是 " + bot, "我该怎么称呼你？", "检查开发环境", "连接 AI 服务", "一起做些什么？",
    name.trim() ? name.trim() + "，从哪里开始？" : "从哪里开始？"
  ]
  return <dialog className="ab-guide" ref={dialog} aria-labelledby="ab-guide-title" data-onboarding="welcome"
    data-step={step + 1} data-motion={motion} onCancel={e => { e.preventDefault(); if (!checking) finish("workbench") }}>
    <div className="ab-progress" aria-label={steps[step] + "，第 " + (step + 1) + " 步，共 6 步"} role="img">
      {steps.map((label, i) => <span key={label} title={label} data-state={i < step ? "done" : i === step ? "active" : "future"}/>)}
    </div>
    {step > 0 && <button className="ab-skip" disabled={checking} data-onboarding="skip" onClick={() => finish("workbench")}>跳过引导</button>}
    <div className="ab-page" key={step}>
      {(step <= 1 || step === 5) && <AssistantPortrait skin={skin} size={step===1?48:84}/>}
      <h2 tabIndex={-1} ref={heading} id="ab-guide-title">{titles[step]}</h2>
      {step === 0 && <>
        <p>欢迎来到 AmbAI。<br/>我会陪你读代码、检查工程，一起解决开发中的问题。</p>
        <div className="ab-theme">选一个喜欢的主题<ThemeGallery/></div>
        <button data-onboarding="project" onClick={() => finish("project")}>先打开本地工程</button>
      </>}
      {step === 1 && <div className="ab-profile">
        <label>称呼<input placeholder="选填" maxLength={40} value={name} onChange={e => setName(e.target.value)}/></label>
        <label>常做的工作<input maxLength={100} placeholder="可多选，也可以自己填写" value={field} onChange={e => setField(e.target.value)}/></label>
        <div>{fields.map(item => {
          const checked = selected.includes(item)
          const value = (checked ? selected.filter(x => x !== item) : [...selected, item]).join("、")
          return <button key={item} aria-pressed={checked} disabled={value.length > 100} onClick={() => setField(value)}>{item}</button>
        })}</div>
        <p>完成后保存到「我的资料」。称呼和专业领域会随问题发给你选择的模型，用于调整回复。</p>
      </div>}
      {step === 2 && <>
        <p>这里只检查本机工具。打开工程时核对芯片、器件包和编译器版本，开始调试时再确认设备连接。</p>
        <div className="ab-report" aria-live="polite" aria-busy={checking}>
          {error && <p role="alert">{error}</p>}
          {report?.map((row,i) => <div key={row.name} style={{animationDelay:Math.min(i,5)*55+"ms"}}><strong>{row.name}</strong><span className={row.issues.length ? "ab-warn" : ""}>{row.issues.join(" · ") || row.detail || "检查通过"}</span></div>)}
        </div>
        <button className="ab-option" disabled={checking} onClick={inspect}>{checking ? "正在检查…" : report || error ? "重新检查" : "检查本机环境"}</button>
        <p>稍后可在设置中心的「工具路径」中手动配置。</p>
      </>}
      {step === 3 && <>
        <p>{account ? "已登录，可在账号管理中查看模型服务。" : "登录后可以使用模型对话。也可以跳过登录，先在本地开发。"}</p>
        <button className="ab-option" data-onboarding="login" onClick={login}><Art name="KeyRound"/>{account ? "管理账号" : "登录或配置 API"}</button>
      </>}
      {step === 4 && <div className="ab-features">
        {features.map(([icon, title, text]) => <div key={title}><Art name={icon}/><div><strong>{title}</strong><p>{text}</p></div></div>)}
      </div>}
      {step === 5 && <>
        <p>以后可以在设置中心重新打开这份指南。</p>
        <button className="ab-option" onClick={() => complete("project")}><Art name="BookOpen"/>打开已有工程</button>
        <button className="ab-option" onClick={() => complete("create")}><Art name="CodeXml"/>新建工程</button>
        <button className="ab-option" onClick={() => complete("chat")}><Art name="MessageCircleMore"/>和{bot}聊聊</button>
      </>}
    </div>
    <div className="ab-actions">
      {/* 环境检查与打开工程共用主进程的独占任务，检查结束后再允许进入工程。 */}
      {step > 0 ? <button disabled={checking} onClick={() => go(step - 1)}>上一步</button> :
        <button data-onboarding="skip" onClick={() => finish("skip")}>熟练用户跳过</button>}
      {step === 1 && <button onClick={() => go(3)}>跳过检查</button>}
      <button className="ab-next" disabled={checking} data-onboarding="next" onClick={step === 5 ? () => complete("workbench") : next}>
        {step === 0 ? "开始设置" : step === 1 ? report || error || checking ? "查看本机环境" : "检查本机环境" : step === 5 ? "进入工作台" : step === 3 && !account ? "暂不登录，继续" : "下一步"}
      </button>
    </div>
  </dialog>
}
