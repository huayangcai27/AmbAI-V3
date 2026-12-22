import { useEffect } from "react"
import type { Project } from "../../shared/types"
import { productCode } from "../../shared/productReplay"
import { BenchForm, Tests } from "../Bench"
import { BlueprintForm } from "../Dialogs"
import { VersionsPanel } from "../Versions"
import { invoke, modal, records, safe, set, target, useIDE } from "../store"
import { Glyph } from "./ComposerIcon"
import { Device } from "./Device"
import { DebugSessionPanel } from "./DebugSessionPanel"
import { BuildLog } from "./BuildLog"
import { Checkpoints } from "./Checkpoints"
import { KeilTree } from "./KeilTree"
import { Knowledge } from "./Knowledge"
import { Standard } from "./Standard"
import { ProductWizard, Hardware, DeliveryView, PlatformView } from "./Engineering"
import { Materials } from "./Materials"
import { ProjectResources } from "./ProjectResources"
import { ProjectRules } from "./ProjectRules"
import { TaskPanel } from "./TaskPanels"
import { SideChat } from "./SideChat"
import { useAgent } from "./session"
import "./tools.css"

type OpenTool = (id: string) => void
type ToolProps = { tool: string; open: OpenTool }
const needsTarget = new Set(["blueprint", "tests", "replay", "projectSimulation", "bench", "reports", "device", "debug", "build", "keilTree"])
const folder = (kind: "root" | "backups" | "logs") => safe(() => invoke("folder", { kind }))

function Backups({ open }: { open: OpenTool }) {
  return (
    <div className="tool-doc scroll">
      <h3>文件原件</h3>
      <p>查看保存修改前留存的文件。每次备份单独存放，子目录沿用原工程的相对路径。</p>
      <button onClick={() => folder("backups")}>
        <Glyph icon="folder" /> 打开文件备份目录
      </button>
      <h3>本地 SVN 历史</h3>
      <p>在版本管理中对比工作目录、还原所选文件，或把版本历史和校验清单导出到独立目录。</p>
      <button
        onClick={() => {
          set({ svnMode: "local" })
          open("versions")
        }}
      >
        查看本地版本
      </button>
      <Checkpoints embedded />
    </div>
  )
}

function TestTools({ p, view, open }: { p: Project; view: "tests" | "reports" | "replay"; open: OpenTool }) {
  const builds = useIDE((s) => s.records.builds)
  const busy = useIDE((s) => !!s.busy)
  const build = builds.find((b) => b.action !== "translate" || !b.passed)
  const code = productCode(p)
  useEffect(() => {
    safe(records)
  }, [])
  return (
    <div className="column">
      {view === "reports" && (
        <div className="actionrow">
          <button onClick={() => folder("logs")}>构建日志</button>
          <button onClick={() => modal("downloads")}>下载记录</button>
          <button onClick={() => modal("debugHistory")}>调试记录</button>
        </div>
      )}
      {view !== "reports" && code ? (
        <div className="tool-tip">
          <b>{code} 产品回归 · {target(p)?.backend}</b>　请先在 IDE 中用相同工具链分别构建 APP 和 IAP。回归会核对源码并离线执行两份固件，不连接实物。
        </div>
      ) : view === "replay" && (
        <div className="tool-tip">
          {busy ? (
            "正在处理，请稍候…"
          ) : build?.passed && build.outputs.length ? (
            <span title={build.outputs[0].hash}>
              通用协议模型 · 最近构建于 {new Date(build.time).toLocaleString()}。仅验证模型行为，未运行产品固件。
            </span>
          ) : (
            "暂无可匹配的成功构建。可先测试通用协议模型。如需烧录或附加调试，请先在 IDE 构建，再运行回归。"
          )}
        </div>
      )}
      <div className="fill">
        <Tests view={view} open={(id) => open(id === "simulation" ? "projectSimulation" : id)} />
      </div>
    </div>
  )
}

function ProjectTool({ p, tool, open }: ToolProps & { p: Project }) {
  if (needsTarget.has(tool) && !target(p)) return <p className="notice">请先在当前工程选择目标。</p>
  switch (tool) {
    case "config":
    case "checks":
    case "plan":
    case "copies":
      return <Standard p={p} open={open} tab={tool==="config"?"overview":tool==="copies"?"backups":tool} />
    case "hardware":
      return <Hardware />
    case "platform":
      return <PlatformView />
    case "delivery":
      return <DeliveryView open={open} hasApp={!!p.product?.bindings.some(b=>b.role==="app")} />
    case "rules":
      return <ProjectRules p={p} />
    case "permissions":
    case "knowledge":
      return <Knowledge p={p} initial={tool} />
    case "blueprint":
      return (
        <div className="tool-blueprint fill scroll">
          <BlueprintForm embedded />
        </div>
      )
    case "versions":
      return <VersionsPanel />
    case "materials":
      return <Materials p={p} key={p.token}/>
    case "resources":
      return <ProjectResources p={p} open={open} />
    case "backups":
      return <Backups open={open} />
    case "device":
      return <Device />
    case "debug":
      return <DebugSessionPanel />
    case "build":
      return <BuildLog />
    case "keilTree":
      return <KeilTree />
    case "checkpoints":
      return <Checkpoints />
    case "reports":
    case "tests":
    case "replay":
      return <TestTools p={p} view={tool} open={open} />
    case "projectSimulation":
    case "bench":
      return (
        <div className="tool-doc scroll">
          <BenchForm kind={tool==="projectSimulation"?"simulation":tool} onBack={() => open("tests")} />
        </div>
      )
    default:
      return <p className="notice">请从工具菜单选择一项。</p>
  }
}

export function ToolContent({ tool, open }: ToolProps) {
  const p = useIDE((s) => s.p)
  const error = useIDE((s) => s.error)
  const task = useAgent((s) => s.task)
  if (task && tool === "sideChat") return <SideChat key={task.id} task={task} />
  if (task && ["summary", "changes", "verification"].includes(tool))
    return <TaskPanel key={task.id + tool} task={task} tool={tool} open={open} />
  return (
    <div className="agent-tool-content" data-tool-panel={tool}>
      {error && (
        <div className="tool-error" role="alert">
          <span>{error}</span>
          <button aria-label="关闭错误提示" onClick={() => set({ error: "" })}>
            <Glyph icon="close" />
          </button>
        </div>
      )}
      {tool === "wizard" ? <ProductWizard /> : p ? (
        <ProjectTool key={p.token + tool} p={p} tool={tool} open={open} />
      ) : (
        <p className="notice">请先在输入框下方选择一个工程。</p>
      )}
    </div>
  )
}
