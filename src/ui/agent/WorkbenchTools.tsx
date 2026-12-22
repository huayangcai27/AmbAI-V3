import { Glyph } from "./ComposerIcon"
import { closePanel, openTool, togglePanel, useAgent } from "./session"
import { toolItems } from "./toolItems"
import "./workbench-tools.css"

export function WorkbenchTools() {
  const { panel } = useAgent()
  const hint = (panel ? "收起面板" : "展开面板") + "　Ctrl+Alt+B"
  return (
    <div className="aw-actions">
      <button data-agent-action="toggle-panel" onClick={togglePanel}
        data-hint={hint}
        aria-keyshortcuts="Control+Alt+B" aria-label={panel ? "收起面板" : "展开面板"} aria-expanded={!!panel}>
        <Glyph icon="rightPanel" size={17} />
      </button>
    </div>
  )
}

const shortcuts = ["summary", "sideChat", "changes", "verification"] as const
const label = (id: string) => toolItems.find((t) => t.id === id)!.label

export function TaskRail() {
  const { panel, task } = useAgent()
  if (!task) return null
  // 失败提示只跟随当前轮次，避免把上轮验证标为本轮异常。
  const caution = task.status === "failed" &&
    task.messages.findLast((m) => m.role === "用户" || (m.role === "验证" && !m.evidence))?.role === "验证"
  return (
    <div className="aw-rail-space">
      <nav className="aw-task-rail" aria-label="任务工具">
        {shortcuts.map((id) => {
          return (
            <button key={id} data-rail={id} aria-pressed={panel === id}
              aria-label={label(id)} data-hint={label(id)}
              onClick={() => panel === id ? closePanel() : openTool(id)}>
              <Glyph icon={id} size={17} />
              {id === "verification" && caution && <i aria-label="任务未完成" />}
            </button>
          )
        })}
      </nav>
    </div>
  )
}
