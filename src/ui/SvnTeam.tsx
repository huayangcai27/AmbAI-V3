import { useEffect, useMemo, useState } from "react"
import { createTwoFilesPatch } from "diff"
import type { TeamComparison, TeamPreview } from "../shared/svn"
import { get, invoke, set, useIDE, useToolProject } from "./store"

const labels: Record<string, string> = {
  added: "新增", deleted: "删除", modified: "修改", replaced: "替换", conflicted: "冲突",
  missing: "缺失", unversioned: "未跟踪", ignored: "忽略", props: "属性变化",
  incomplete: "不完整", obstructed: "路径占用", external: "外部引用"
}
function Patch({ title, base, content }: { title: string; base: string; content: string }) {
  const patch = useMemo(() => createTwoFilesPatch("工作基线", title, base, content, "", "",
    { context: 3, timeout: 100, maxEditLength: 1500 }), [title, base, content])
  return <pre>{content === base ? title + "与工作基线相同" : patch || "差异过大，请在外部工具中比较"}</pre>
}

export function TeamPanel({ token }: { token: string }) {
  const [view, show] = useState<TeamPreview>()
  const [diff, compare] = useState<TeamComparison & { file: string }>()
  const [busy, doing] = useState("")
  const [error, problem] = useState("")
  const disabled = useIDE(s => !!s.busy || !!s.debug) || !!busy
  const incoming = view?.rows.filter(r => r.incoming).length || 0

  function run(label: string, work: () => Promise<void>) {
    if (disabled || get().p?.token !== token) return
    doing(label)
    problem("")
    compare(undefined)
    void work().catch(e => {
      problem(String(e).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, ""))
    }).finally(() => doing(""))
  }
  const refresh = () => run("正在核对工作副本和服务器", async () => {
    show(undefined)
    show(await invoke("svnTeamPreview", {}, token))
  })
  useEffect(() => {
    refresh()
    return () => {
      if (get().p?.token === token && get().svnMode === "team") set({ svnMode: "local" })
    }
  }, [token])

  function apply(file?: string) {
    if (!view) return
    const label = file ? "正在确认合并" : "正在更新工作副本"
    run(label, async () => {
      set({ busy: label })
      try {
        const result = await invoke("svnTeamApply", { ticket: view.ticket, file }, token)
        if (get().p?.token === token) {
          await useToolProject(result.project, "team")
          if (get().p?.token === result.project.token) set({ status: result.summary })
        }
      } finally {
        set({ busy: "" })
      }
    })
  }

  return <div className="column pane svn">
    <div className="actionrow">
      <button disabled={disabled} onClick={() => set({ svnMode: "local" })}>本地 SVN</button>
      <button disabled={disabled} onClick={() => set({ svnMode: "server" })}>服务器 SVN</button>
      <button aria-pressed="true" className="picked">团队同步</button>
      <i className="sep" />
      <button disabled={disabled} onClick={refresh}>重新预览</button>
      <button className="primary" disabled={disabled || !incoming || !!view?.blocked.length} onClick={() => apply()}>
        更新工作副本{incoming ? "（" + incoming + "）" : ""}
      </button>
    </div>
    <section className="svn-team tool-doc scroll fill">
      {busy && <p role="status">{busy}…</p>}
      {error && <p className="tool-error" role="alert">{error}</p>}
      {view && <>
        <div className="team-origin"><strong>工作副本 r{view.base}　→　服务器 r{view.head}</strong><span>{view.url}</span></div>
        {view.last && <p>上次操作　{view.last}</p>}
        <p>更新前保留本地 SVN 恢复点。同步不会提交本地修改。</p>
        {!!view.blocked.length && <div className="tool-error" role="alert">
          <span>更新已暂停。请核对以下路径和工程身份。文本冲突需人工合并、保存并重新预览。其他阻塞项请用 SVN 客户端处理。{"\n"}{view.blocked.join("\n")}</span>
        </div>}
        <h3>工作区变化 · {view.rows.length}</h3>
        {!view.rows.length ? <p>没有本地修改或待更新文件。</p> : view.rows.map(r =>
          <div className="team-item" key={r.file}>
            <div className="team-row">
              <div><strong>{r.file}</strong>
                <div>{[r.base && "基线 r" + r.base, r.local && "本地" + (labels[r.local] || r.local),
                  r.incoming && "服务器" + (labels[r.incoming] || r.incoming), r.both && "双方变更"].filter(Boolean).join(" · ")}</div>
              </div>
              {r.comparable && <button disabled={disabled}
                onClick={() => diff?.file === r.file ? compare(undefined) : run("读取差异", async () =>
                  compare({ file: r.file, ...await invoke("svnTeamCompare", { ticket: view.ticket, file: r.file }, token) }))}>
                {diff?.file === r.file ? "收起差异" : "查看差异"}
              </button>}
              {r.local === "conflicted" && <button disabled={disabled} onClick={() => apply(r.file)}>确认已人工合并</button>}
            </div>
            {diff?.file === r.file && <>
              {r.local && <Patch title="本地工作文件" base={diff.base} content={diff.local} />}
              {diff.incoming !== null && <Patch title={"服务器 r" + view.head} base={diff.base} content={diff.incoming} />}
            </>}
          </div>)}
        <h3>服务器历史 · 最近 {view.history.length} 条</h3>
        {view.history.map(h => <div className="team-item" key={h.rev}>
          <strong>r{h.rev}</strong>　{h.author}　{h.date && new Date(h.date).toLocaleString("zh-CN")}
          <div>{h.message}</div>
        </div>)}
      </>}
    </section>
  </div>
}
