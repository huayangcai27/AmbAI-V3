import { useEffect, useMemo, useState } from "react"
import type { Project, Result, SourceFile } from "../../shared/types"
import { get, invoke, safe, set } from "../store"
import { Glyph } from "./ComposerIcon"
import "./project-resources.css"

const categories = {
  all: "全部资料",
  code: "源码与头文件",
  schematic: "原理图",
  table: "协议与点表",
  document: "文档",
  config: "工程配置"
}
function category(file: string) {
  if (/\.(?:c|cc|cpp|cxx|h|hpp|s|asm|inc|rs|py)$/i.test(file)) return "code"
  if (/\.schdoc$/i.test(file)) return "schematic"
  if (/\.(?:xlsx?|csv)$/i.test(file)) return "table"
  if (/\.(?:md|pdf|docx?|txt)$/i.test(file) && !/(?:^|\/)cmakelists\.txt$/i.test(file)) return "document"
  return "config"
}

export function ProjectResources({ p, open }: { p: Project; open: (tool: string) => void }) {
  const [filter, search] = useState("")
  const [kind, choose] = useState("all")
  const [limit, show] = useState(120)
  const [revision, refresh] = useState(0)
  const [list, update] = useState<Result<"projectResources">>()
  const [failure, fail] = useState("")
  const [preview, select] = useState<SourceFile>()
  const [reading, wait] = useState(false)
  useEffect(() => {
    let active = true
    update(undefined)
    fail("")
    invoke("projectResources", {}, p.token).then(
      (data) => { if (active) update(data) },
      (e) => { if (active) fail(String(e)) }
    )
    return () => { active = false }
  }, [p.token, revision])
  const query = filter.trim().toLowerCase()
  const items = useMemo(
    () => list?.files.filter((file) =>
      (kind === "all" || category(file) === kind) && file.toLowerCase().includes(query)
    ) || [],
    [kind, query, list]
  )
  const read = async (file: string) => {
    wait(true)
    try {
      const doc = await invoke("read", { file, resource: true }, p.token)
      if (get().p?.token === p.token) {
        select(doc)
        set({ error: "" })
      }
    } finally {
      wait(false)
    }
  }
  const loading = !list && !failure
  return (
    <div className="column aw-project-resources" data-project-resources="panel">
      {preview && (
        <>
          <div className="actionrow">
            <button data-resource="back" onClick={() => select(undefined)}>返回资料</button>
            <strong className="fill">{preview.file}</strong>
            <span>{preview.encoding}　只读</span>
          </div>
          {preview.text.length > 131072 && (
            <p className="notice">仅预览前 131072 个字符，请在 IDE 中查看完整文件。</p>
          )}
          <pre className="fill scroll" data-resource="preview">{preview.text.slice(0, 131072)}</pre>
        </>
      )}
      <div className="column fill" hidden={!!preview}>
        <div className="actionrow">
          <button onClick={() => safe(() => invoke("folder", { kind: "root" }, p.token))}>
            <Glyph icon="folder" /> 工程目录
          </button>
          <button onClick={() => open("blueprint")} disabled={!p.active}>工程蓝图</button>
          <button onClick={() => open("knowledge")}>工程分析与知识</button>
          <button onClick={() => open("permissions")}>资料授权</button>
        </div>
        <div className="tool-search">
          <select
            data-resource="category"
            aria-label="资料分类"
            value={kind}
            onChange={(e) => { choose(e.target.value); show(120) }}
          >
            {Object.entries(categories).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
          <input
            type="search"
            data-resource="search"
            aria-label="筛选工程资源"
            placeholder="搜索文件名或目录"
            value={filter}
            onChange={(e) => { search(e.target.value); show(120) }}
          />
          <button data-resource="refresh" disabled={loading || reading} onClick={() => refresh(revision + 1)}>刷新</button>
        </div>
        {failure && <p className="tool-error" role="alert">{failure}</p>}
        {loading && <p className="notice" role="status">正在本机查找工程资料…</p>}
        {list && (
          <>
            <div className="resource-status" role="status">
              {items.length} 个文件 · 仅在本机查看，不会自动发送给模型
              {list.truncated && <div>工程超过 50000 个条目，仅显示已扫描的部分。</div>}
              {list.skipped > 0 && <div>有 {list.skipped} 项无法访问，已跳过。</div>}
            </div>
            <div key={kind + ":" + query} className="fill scroll tool-files">
              {!items.length && <p className="notice">{query || kind !== "all" ? "没有匹配的资料。" : "当前工程没有可显示的资料。"}</p>}
              {items.slice(0, limit).map((file) => {
                const type = category(file)
                const index = file.lastIndexOf("/")
                const name = (
                  <>
                    <Glyph icon={type === "code" ? "code" : "file"} />
                    <span className="resource-name fill" title={file}>
                      {file.slice(index + 1)}
                      {index > 0 && <small>{file.slice(0, index)}</small>}
                    </span>
                  </>
                )
                if (type === "schematic" || type === "table" || /\.(?:pdf|docx?)$/i.test(file))
                  return (
                    <div key={file} className="resource-location" data-resource-path={file}>
                      {name}
                      <button
                        data-resource="reveal"
                        title={"在资源管理器中定位 " + file}
                        onClick={() => safe(() => invoke("projectReveal", { file }, p.token))}
                      >定位</button>
                    </div>
                  )
                return (
                  <button key={file} data-resource-path={file} title={"只读预览 " + file} disabled={reading} onClick={() => safe(() => read(file))}>
                    {name}
                    <small>预览</small>
                  </button>
                )
              })}
              {items.length > limit && <button onClick={() => show(limit + 120)}>显示更多（剩余 {items.length - limit} 个）</button>}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
