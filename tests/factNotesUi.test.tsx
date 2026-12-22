import { expect, it, vi } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import type { FactNoteView, KnowledgeView } from "../src/shared/agentKnowledge"
import { FactNotes, Knowledge } from "../src/ui/agent/Knowledge"
import type { Project } from "../src/shared/types"

const view: KnowledgeView = {
  autoRead: true, directories: [], warnings: [], grants: [], authorized: 0,
  files: [], facts: [], conflicts: []
}
const data: FactNoteView = {
  id: "note", key: "采样周期", value: "500", unit: "ms", status: "verified",
  time: "2026-12-19T10:00:00Z", answer: "采样周期是 500 ms。",
  sources: [{file:"App/measure.c", line: 40}], aliases:["多久采样一次"],
  body: "# 采样周期\n<script>bad()</script>"
}
function renderNotes(status: FactNoteView["status"]) {
  return renderToStaticMarkup(<FactNotes view={{...view, notes:[{...data,status}], noteFolder:"test/notes"}}
    busy={false} send={vi.fn()} />)
}

it("项目知识有事实笔记入口，兼容旧版本空列表", () => {
  const html = renderToStaticMarkup(<Knowledge p={{token:"4660",active:"app"} as Project} />)
  expect(html).toContain("事实笔记")
  expect(renderToStaticMarkup(<FactNotes view={view} busy={false} send={vi.fn()} />)).toContain("暂无笔记")
})
it("已核实笔记显示来源和导出入口，外部文本按纯文本显示", () => {
  const html = renderNotes("verified")
  for (const label of ["搜索事实笔记","复制路径","test/notes","已核实","500 ms","App/measure.c:40",
    "多久采样一次","&lt;script&gt;","导出 Markdown","停用"]) expect(html).toContain(label)
  expect(html).not.toContain("<script>")
  expect(html).not.toContain("确认写入工程")
})
it.each(["stale","review","disabled","conflict","edited"] as const)("状态 %s 不提供直接导出", status => {
  const html = renderNotes(status)
  expect(html).not.toContain("导出 Markdown")
  expect(html).toContain("当前不用于直接回答")
  expect(html.includes(">停用</button>")).toBe(status !== "disabled")
})
