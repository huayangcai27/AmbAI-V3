import { tr } from "./language"
import { TeamPanel } from "./SvnTeam"
import { useEffect, useState, type FormEvent } from "react"
import type { LocalInfo, Delta, ReleasePreview, Receipt, ArchiveCheck } from "../shared/svn"
import { useIDE, get, set, env, invoke, scope, put, readLocal, load, useToolProject, saveAll, saveWorkspace } from "./store"
import { Icon } from "./Icon"
import { Button } from "./components/Button"

function when(s: string) {
  return new Date(s).toLocaleString(tr("zh-CN", "en-US"), { hour12: false })
}
const verb = { A: tr("新增", "Added"), D: tr("缺失", "Missing"), M: tr("修改", "Modified") }
const restoreVerb = { A: tr("移出并备份", "Move to backup"), D: tr("恢复", "Restore"), M: tr("还原", "Revert") }
export function VersionsPanel() {
  const token = useIDE((s) => s.p?.token)
  const team = useIDE((s) => s.svnMode === "team")
  if (!token) return <p className="notice">{tr("请先打开工程。", "Open a project first.")}</p>
  if (team) return <TeamPanel key={token} token={token} />
  return <Repository key={token} token={token} />
}
function Repository({ token }: { token: string }) {
  const project = useIDE((s) => s.p)!
  const mode = useIDE((s) => s.svnMode)
  const restored = useIDE((s) => s.status.startsWith("已还原 ") ? s.status : "")
  const dirty = useIDE((s) => s.docs.some((d) => d.dirty))
  const [info, update] = useState<LocalInfo>()
  const [items, select] = useState<string[]>([])
  const key = "svn." + scope(project)
  const [note, type] = useState(() => readLocal(key + ".message", ""))
  const [ver, version] = useState(() => readLocal(key + ".version", ""))
  const [notes, describe] = useState(() => readLocal(key + ".notes", ""))
  const [url, server] = useState("")
  const [busy, doing] = useState("")
  const [err, problem] = useState("")
  const [msg, success] = useState("")
  const [attach, include] = useState(false)
  const [archive, review] = useState<ReleasePreview>()
  const [published, receipt] = useState<Receipt>()
  const [remote, list] = useState<string[]>()
  const [selectedTag, choose] = useState("")
  const [checked, result] = useState<ArchiveCheck>()
  const [jump, enter] = useState("")
  const [verified, verify] = useState(false)
  const disabled = useIDE((s) => !!s.debug || !!s.busy) || !!busy
  const changes = info?.changes || []
  const differentTarget = !!info?.snapshot && info.snapshot.target !== project.active
  const serverMode = mode === "server"
  function accept(result: LocalInfo) {
    update(result)
    select([])
    review(undefined)
    verify(false)
    if (!info) server(result.url)
  }
  function run(title: string, operation: () => Promise<void>) {
    if (disabled) return
    doing(title)
    problem("")
    success("")
    void operation()
      .catch((e) => {
        problem(String(e).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, ""))
      })
      .finally(() => doing(""))
  }
  const refresh = (rev?: number) =>
    run(tr("读取本地版本", "Reading local revisions"), async () => accept(await invoke("svnStatus", { rev }, token)))
  // 已停靠的面板不会重新挂载。再次用快捷键打开时读取最新磁盘内容。
  useEffect(() => {
    env.refreshVersions = () => refresh()
    return () => {
      delete env.refreshVersions
    }
  })
  useEffect(() => {
    if (!get().busy && !get().debug) refresh()
  }, [])
  useEffect(() => {
    problem("")
    success("")
    review(undefined)
    verify(false)
  }, [mode])
  useEffect(() => {
    if (restored) success(restored)
  }, [restored])
  function save() {
    run(tr("正在保存本地版本", "Saving local revision"), async () => {
      if (!info || dirty) throw Error(tr("请先保存草稿并刷新清单", "Save your drafts and refresh the file list first."))
      const next = await invoke("svnSave", { message: note, digest: info.digest }, token)
      accept(next)
      type("")
      put(key + ".message", "")
      success(tr("本地 r", "Local r") + next.head + tr(" 已保存", " saved"))
    })
  }
  function compare(d: Delta) {
    run(tr("读取差异", "Reading differences"), async () => {
      const s = await invoke("svnDiff", { rev: info!.selected, file: d.path, digest: info!.digest }, token)
      if (get().p?.token === token)
        set({
          diff: {
            file: d.path + "　·　r" + info!.selected + tr(" ↔ 当前磁盘　", " ↔ Disk　") + s.encoding,
            digest: info!.digest,
            ...s
          },
          modal: "diff"
        })
    })
  }
  function restore() {
    run(tr("检查回滚范围", "Checking files to restore"), async () => {
      if (!info || dirty || !items.length) throw Error(tr("请保存草稿、刷新并选择要还原的文件", "Save your drafts, refresh the list, and select files to restore."))
      const agent = document.documentElement.dataset.mode === "agent"
      if (!agent) saveWorkspace()
      set({ busy: tr("本地 SVN 还原", "Restoring local SVN files") })
      try {
        const r = await invoke("svnRestore", { rev: info.selected, files: items, digest: info.digest }, token)
        const status = tr(
          `已还原 ${r.restored} 个文件至 r${info.selected}。回滚前的版本为 r${r.backup}`,
          `Restored ${r.restored} file(s) to r${info.selected}. Previous revision r${r.backup}.`
        )
        if (agent) {
          // Agent 只刷新工具的工程与报告，不能用空文档列表覆盖 IDE 的工作区和草稿。
          await useToolProject(r.project)
          if (get().p?.token === r.project.token) set({ status })
        } else {
          await load(r.project, true)
          set({ status })
        }
      } finally {
        set({ busy: "" })
      }
    })
  }
  function showRevision(e: FormEvent) {
    e.preventDefault()
    if (+jump > 0 && Number.isInteger(+jump)) refresh(+jump)
  }
  const localTools = (
    <>
      {dirty && (
        <button
          disabled={disabled}
          onClick={() =>
            run(tr("保存文件", "Saving files"), async () => {
              await saveAll()
              accept(await invoke("svnStatus", { rev: info?.selected }, token))
            })
          }
        >
          {tr("保存文件并刷新", "Save and Refresh")}
        </button>
      )}
      <input
        className="fill"
        aria-label={tr("本地版本说明", "Local revision message")}
        value={note}
        disabled={disabled}
        maxLength={1000}
        placeholder={tr("本次改了什么？", "What changed?")}
        onChange={(e) => {
          type(e.target.value)
          put(key + ".message", e.target.value)
        }}
      />
      <Button
        variant="primary"
        disabled={
          disabled ||
          dirty ||
          !note.trim() ||
          (!changes.length && !differentTarget) ||
          info?.selected !== info?.head
        }
        onClick={save}
      >
        <Icon id="save" />
        {tr("保存本地版本", "Save Local Revision")}
      </Button>
      <button disabled={disabled || dirty || !info?.selected || !items.length} onClick={restore}>
        {tr("还原所选", "Restore Selected")} {items.length || ""}
        {info?.selected ? " → r" + info.selected : ""}
      </button>
      {info?.head ? (
        <button
          disabled={disabled}
          title={tr("把本地 SVN 的已保存历史和校验清单导出到独立目录", "Export saved local SVN history and its checksum manifest to a separate folder")}
          onClick={() =>
            run(tr("校验并导出历史", "Verifying and exporting history"), async () => {
              const backup = await invoke("svnBackup", {}, token)
              if (backup) success(tr("已备份至 r", "Backed up through r") + backup.rev + "　" + backup.path)
            })
          }
        >
          {tr("备份历史…", "Back Up History...")}
        </button>
      ) : (
        <button
          disabled={disabled || !info}
          title={tr("仅导入同工程、同路径的本地历史，保留当前工程文件", "Import history only for this project at its original path. Keep current project files.")}
          onClick={() =>
            run(tr("核对并导入历史", "Verifying and importing history"), async () => {
              const result = await invoke("svnImport", {}, token)
              if (result) {
                accept(result)
                success(tr("已导入到 r", "Imported through r") + result.head + tr("，工程文件未改动", ". Project files are unchanged."))
              }
            })
          }
        >
          {tr("导入历史…", "Import History...")}
        </button>
      )}
    </>
  )
  const serverTools = (
    <>
      <input
        aria-label={tr("服务器 SVN 地址", "SVN server URL")}
        placeholder={tr("服务器 SVN 的归档目录 URL", "SVN archive folder URL")}
        className="fill"
        value={url}
        disabled={disabled}
        onChange={(e) => {
          server(e.target.value)
          review(undefined)
          list(undefined)
          result(undefined)
        }}
      />
      <button
        disabled={disabled || !info || url === info.url}
        onClick={() =>
          run(tr("保存地址", "Saving URL"), async () => {
            const value = await invoke("svnConfigure", { url }, token)
            server(value)
            update({ ...info!, url: value })
            success(value ? tr("已在本机保存地址，未联网", "URL saved locally. No connection made.") : tr("已移除本机地址", "Local URL removed."))
          })
        }
      >
        {tr("保存地址", "Save URL")}
      </button>
      <button
        disabled={disabled || !info?.url || url !== info?.url}
        onClick={() =>
          run(tr("读取服务器目录", "Reading server directory"), async () => {
            list(undefined)
            result(undefined)
            const tags = await invoke("svnList", {}, token)
            choose(tags.includes(selectedTag) ? selectedTag : tags[0] || "")
            list(tags)
          })
        }
      >
        {tr("查询归档", "List Archives")}
      </button>
    </>
  )
  return (
    <div className="column pane svn">
      <div className="actionrow">
        <button
          aria-pressed={!serverMode}
          className={!serverMode ? "picked" : ""}
          onClick={() => set({ svnMode: "local" })}
        >
          {tr("本地 SVN", "Local SVN")}
        </button>
        <button
          aria-pressed={serverMode}
          className={serverMode ? "picked" : ""}
          onClick={() => set({ svnMode: "server" })}
        >
          {tr("服务器 SVN", "SVN Server")}
        </button>
        {document.documentElement.dataset.mode === "agent" && <button disabled={disabled} onClick={() => set({ svnMode: "team" })}>团队同步</button>}
        <i className="sep" />
        <button disabled={disabled} onClick={() => refresh()} title={tr("回到最新本地版本并扫描磁盘", "Return to the latest local revision and scan the disk")}>
          {tr("刷新", "Refresh")}
        </button>
        {serverMode ? serverTools : localTools}
      </div>
      <div className="svn-body fill">
        <section className="column">
          <form className="actionrow" onSubmit={showRevision}>
            <b className="fill">{tr("本地记录", "Local History")}</b>
            <input
              aria-label={tr("版本号", "Revision")}
              type="number"
              min="1"
              max={info?.head}
              value={jump}
              onChange={(e) => enter(e.target.value)}
              placeholder="r…"
            />
            <button disabled={disabled || !jump}>{tr("定位", "Go")}</button>
          </form>
          <div className="fill scroll svn-log">
            {!info?.history.length && <p className="notice">{tr("保存首个本地版本后，可选择任意版本对比或还原。", "Save a local revision to compare or restore files.")}</p>}
            {info?.history.map((h) => (
              <button
                key={h.rev}
                title={h.message + "\n" + h.target}
                className={h.rev === info.selected ? "picked" : ""}
                disabled={disabled}
                onClick={() => refresh(h.rev)}
              >
                <b>r{h.rev}</b>
                <span>{h.message}</span>
                <small>
                  {when(h.time)}　{h.count} {tr("个文件", "files")}
                </small>
              </button>
            ))}
          </div>
        </section>
        {!serverMode ? (
          <div className="column">
            <div className="actionrow">
              <b title={info?.snapshot?.target}>
                {info?.selected ? "r" + info.selected + tr(" ↔ 工作目录", " ↔ Working Directory") : tr("当前工作目录", "Working Directory")}
              </b>
              <span>
                　{changes.length} {tr("项变更", "changes")}　{info?.currentCount || 0} {tr("个纳入文件", "tracked files")}
              </span>
              {!!info?.excluded.length && (
                <span title={info.excluded.join("\n")}>{tr("另跳过", "Skipped")} {info.excluded.length} {tr("项", "items")}</span>
              )}
              {differentTarget && (
                <span className="warn" title={project.active}>
                  {tr("当前目标与记录不同", "Target differs from the recorded target")}
                </span>
              )}
              <span className="fill" />
              {!!info?.head && info.selected !== info.head && (
                <button disabled={disabled} onClick={() => refresh()}>
                  {tr("返回最新 r", "Latest r")}{info.head}
                </button>
              )}
              <button
                disabled={disabled || !info?.selected || !changes.length}
                onClick={() => select(items.length === changes.length ? [] : changes.map((d) => d.path))}
              >
                {items.length === changes.length && items.length ? tr("清除选择", "Clear Selection") : tr("全选差异", "Select All Changes")}
              </button>
            </div>
            <div className="scroll fill">
              {!!changes.length ? (
                <table>
                  <thead>
                    <tr>
                      <th>{tr("还原", "Restore")}</th>
                      <th>{tr("状态", "Status")}</th>
                      <th>{tr("相对路径", "Relative Path")}</th>
                      <th>{tr("当前大小", "Current Size")}</th>
                      <th>{tr("操作", "Action")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {changes.map((d) => (
                      <tr key={d.path} onDoubleClick={() => compare(d)}>
                        <td>
                          <input
                            type="checkbox"
                            disabled={disabled || !info?.head}
                            aria-label={tr("选择 ", "Select ") + d.path}
                            checked={items.includes(d.path)}
                            onChange={(e) =>
                              select(e.target.checked ? [...items, d.path] : items.filter((f) => f !== d.path))
                            }
                          />
                          {info?.head ? restoreVerb[d.kind] : ""}
                        </td>
                        <td className={d.kind === "D" ? "bad" : d.kind === "A" ? "good" : "warn"}>
                          {verb[d.kind]}
                        </td>
                        <td title={d.path}>{d.path}</td>
                        <td>{d.current ? d.current.size + " B" : "—"}</td>
                        <td>
                          <button className="bare" disabled={disabled} onClick={() => compare(d)}>
                            {tr("对比", "Compare")}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="notice">
                  {info
                    ? info.head
                      ? tr("工作目录与所选版本一致。", "The working directory matches the selected revision.")
                      : tr("没有符合条件的源文件。", "No matching source files.")
                    : tr("读取工程文件后可记录版本。", "Read the project files to start saving revisions.")}
                </p>
              )}
            </div>
          </div>
        ) : (
          <div className="scroll svn-release">
            <div className="actionrow">
              <b title={info?.snapshot?.target}>
                {info?.selected ? tr("归档本地 r", "Archive local r") + info.selected : tr("请先保存本地版本", "Save a local revision first")}
              </b>
              <input
                aria-label={tr("发布版本", "Release version")}
                placeholder={tr("发布版本，如 V1.0", "Release version, e.g. V1.0")}
                value={ver}
                maxLength={64}
                disabled={disabled}
                onChange={(e) => {
                  version(e.target.value)
                  put(key + ".version", e.target.value)
                  review(undefined)
                }}
              />
              <button disabled={disabled||!info?.selected} onClick={()=>run("读取本地修订差异",async()=>{
                if(notes.trim()&&!window.confirm("替换当前归档说明草稿？"))return
                const draft=await invoke("svnDraftLog",{rev:info!.selected},token)
                describe(draft.notes);version(draft.version)
                put(key+".notes",draft.notes);put(key+".version",draft.version)
                review(undefined);verify(false)
                success(draft.warning+"已列出所选修订相对上一修订的文件差异。请补充实际修改意图。")
              })}>{tr("按文件起草","Draft from Changes")}</button>
              <textarea rows={5} style={{minWidth:250,resize:"vertical",font:"inherit"}}
                aria-label={tr("归档说明", "Archive notes")}
                className="fill"
                placeholder={tr("归档说明", "Archive notes")}
                maxLength={524288}
                value={notes}
                disabled={disabled}
                onChange={(e) => {
                  describe(e.target.value)
                  put(key + ".notes", e.target.value)
                  review(undefined)
                }}
              />
              <label>
                <input
                  type="checkbox"
                  checked={attach}
                  onChange={(e) => {
                    include(e.target.checked)
                    review(undefined)
                  }}
                  disabled={disabled}
                />{" "}
                {tr("附加已核验的构建产物", "Include verified build outputs")}
              </label>
              <button
                disabled={
                  disabled || !info?.selected || !info.url || info.url !== url || !ver.trim() || !notes.trim()
                }
                onClick={() =>
                  run(tr("离线核对中", "Checking offline"), async () => {
                    verify(false)
                    review(
                      await invoke(
                        "svnPreview",
                        { rev: info!.selected, version: ver, notes, includeBuild: attach },
                        token
                      )
                    )
                  })
                }
              >
                {tr("预览归档", "Preview Archive")}
              </button>
            </div>
            {archive ? (
              <div className="notice">
                <b>{archive.url}</b>　{archive.files.length} {tr("个文件", "files")}　{archive.artifacts.length} {tr("个构建产物", "build outputs")}
                  {!!archive.localOnly && <p>{tr("仅保留在本地 SVN 的文件", "Local SVN only")}　{archive.localOnly}</p>}
                <p>
                  <span style={{whiteSpace:"pre-wrap"}}>{archive.notes}</span>　{archive.target}
                </p>
                {archive.workingChanges > 0 && (
                  <p className="warn">
                    {tr(`将使用本地 r${archive.rev}。工作目录有 ${archive.workingChanges} 项差异，不随本次归档提交。`, `Using local r${archive.rev}. This archive excludes ${archive.workingChanges} changes in the working directory.`)}
                  </p>
                )}
                {dirty && <p className="warn">{tr("编辑器的未保存草稿不会提交。", "Unsaved drafts will not be committed.")}</p>}
                <details open>
                  <summary>{tr(`截至 r${archive.rev} 的最近记录`, `Recent history through r${archive.rev}`)}</summary>
                  {archive.history.map((h) => (
                    <div key={h.rev}>
                      r{h.rev}　{when(h.time)}　{h.message}
                    </div>
                  ))}
                </details>
                <details>
                  <summary>{tr("文件及 SHA-256", "Files and SHA-256")}</summary>
                  <pre>
                    {[...archive.files, ...archive.artifacts].map((f) => f.hash + "  " + f.path).join("\n")}
                  </pre>
                </details>
                <div className="actionrow">
                  <label>
                    <input type="checkbox" checked={verified} onChange={(e) => verify(e.target.checked)} />{" "}
                    {tr("已核对版本、文件和归档说明", "I have checked the version, files and archive notes")}
                  </label>
                  <button
                    disabled={disabled || !verified || url !== info?.url}
                    onClick={() =>
                      run(tr("等待归档确认", "Awaiting archive confirmation"), async () => {
                        const r = await invoke("svnPublish", { digest: archive.digest }, token)
                        receipt(r)
                        review(undefined)
                        verify(false)
                        list(undefined)
                        result(undefined)
                      })
                    }
                  >
                    {tr("确认归档到服务器…", "Archive to Server...")}
                  </button>
                </div>
              </div>
            ) : (
              <p className="notice">
                {tr("从本地记录中选择已保存的版本。预览在本机完成，服务器只接收核对后的发布归档。相同版本号不能覆盖。", "Select a saved local revision. Preview it locally, then confirm the release archive before uploading it. Existing versions cannot be overwritten.")}
              </p>
            )}
            {remote && (
              <div className="actionrow">
                <b>{tr("服务器归档", "Server archives")}　{remote.length} {tr("个目录", "folders")}</b>
                {!!remote.length && (
                  <>
                    <select
                      disabled={disabled}
                      value={selectedTag}
                      aria-label={tr("服务器版本", "Server version")}
                      onChange={(e) => {
                        choose(e.target.value)
                        result(undefined)
                      }}
                    >
                      {remote.map((tag) => (
                        <option key={tag}>{tag}</option>
                      ))}
                    </select>
                    <button
                      disabled={disabled || !selectedTag || url !== info?.url}
                      title={tr("只读回查所选版本及全部文件的 SHA-256，不还原或提交文件", "Check the selected revision and all file SHA-256 hashes without restoring or committing files")}
                      onClick={() =>
                        run(tr("正在回读并核验服务器文件", "Reading and verifying server files"), async () => {
                          result(undefined)
                          result(await invoke("svnVerify", { version: selectedTag }, token))
                        })
                      }
                    >
                      {tr("核验归档", "Verify Archive")}
                    </button>
                  </>
                )}
              </div>
            )}
            {checked && (
              <div className="notice">
                <b>
                  {checked.version}　{tr("服务器快照 r", "Server snapshot r")}{checked.serverRevision}　{tr("来自本地 r", "From local r")}{checked.sourceRevision}
                </b>
                　{checked.target}　{checked.notes}
                <p>
                  {checked.sourceCount} {tr("个源文件、", "source files and ")}{checked.artifactCount} {tr("个构建产物与服务器清单一致。", "build outputs match the server manifest. ")}
                  {checked.hasReceipt ? tr("本机原始提交回执一致。", "The original local receipt matches.") : tr("本机没有此版本的原始提交回执。", "No original local receipt for this version.")}
                </p>
                <span>{tr("清单 SHA-256", "Manifest SHA-256")}　{checked.digest}</span>
              </div>
            )}
            {[published || info?.lastArchive].map(
              (r) =>
                r && (
                  <p key={r.digest} className="notice">
                    {tr("上次归档", "Last archive")}　{r.url}　{r.rev ? "r" + r.rev : ""}　{r.note}
                  </p>
                )
            )}
          </div>
        )}
      </div>
      <div className={"svn-foot " + (err ? "bad" : "")} title={err || msg || info?.repo} role="status">
        {busy ||
          err ||
          msg ||
          (dirty
            ? tr("存在未保存的草稿，当前清单仅包含磁盘内容。", "Unsaved drafts exist. The list reflects files on disk only.")
            : serverMode
              ? tr("查询、核验和提交使用本机 SVN 凭据，不会自动上传。", "Queries, verification and commits use local SVN credentials. Nothing is uploaded automatically.")
              : tr("本地版本记录源码、工程脚本、指定的 .ambai 资料、Docs 正式资料及 Release 固件。服务器以归档预览为准。", "Local revisions include sources, project scripts, selected .ambai files, Docs and Release firmware. Check the archive preview for server contents."))}
      </div>
    </div>
  )
}
