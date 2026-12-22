import { useEffect, useState } from "react"
import { put, readLocal, useIDE } from "../store"
import { usePersonal } from "./personal"
import { useAgent } from "./session"
import { StudioAvatar, useSkin } from "./Studio"
import "./first-use-tips.css"

const tips = {
  project: "先核对当前目标，再告诉我想了解工程的哪一部分。",
  build: "先核对日志中的目标和时间。构建失败时，从第一条错误开始排查。",
  debug: "调试前先核对目标板和下载范围。若启用了调试前更新，启动调试可能烧录固件。",
  keilTree: "这里可以只读浏览工程分组，先从启动文件和主函数了解执行顺序。",
  permissions: "仅授权本次任务需要的资料。授权前先确认文件和使用范围。"
}
type Scene = keyof typeof tips
const collapsed = new Set<Scene>()

function Tip({ scene }: { scene: Scene }) {
  const key = "firstUse.v1." + scene
  const [visible, show] = useState(() => !collapsed.has(scene) && !readLocal(key, false))
  const skin = useSkin(s => s.skin)
  const name = usePersonal(s => s.value.name.trim())
  const bot = useAgent(s => s.assistantName) || "A宝"
  const motion = usePersonal(s => s.value.motion)
  useEffect(() => {
    if (!visible) return
    // 快速切页不算已读，已停留阅读的提示下次进入不再出现。
    const timer = window.setTimeout(() => put(key, true), 3000)
    return () => window.clearTimeout(timer)
  }, [key, visible])
  if (!visible) return null
  return <aside className="ab-first-tip" aria-label={bot+"使用提示"} data-motion={motion}>
    <StudioAvatar skin={skin} size={24}/>
    <strong>{bot}</strong>
    <span>{scene === "project" && name && name.length <= 12 && name + "，"}{tips[scene]}</span>
    <button onClick={() => { put(key, true); show(false) }}>不再提示</button>
    <button aria-label="收起使用提示" title="收起" onClick={() => { collapsed.add(scene); show(false) }}>×</button>
  </aside>
}

export function FirstUseTips() {
  const project = useIDE(s => s.p)
  const guide = usePersonal(s => s.value.guide)
  const page = useAgent(s => s.page)
  const blocked = useAgent(s => !!(s.settings || s.dialog || s.accountOpen || s.opening || s.error))
  if (!project || blocked || guide === "精简引导") return null
  if (!page) return <Tip key="project" scene="project"/>
  if (page === "build" || page === "debug" ||
      (guide === "完整引导" && (page === "keilTree" || page === "permissions"))) {
    return <Tip key={page} scene={page}/>
  }
  return null
}
