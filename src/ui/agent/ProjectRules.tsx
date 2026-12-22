import { useEffect, useState } from "react"
import type { Project, Request, SourceFile } from "../../shared/types"
import type { PermissionPolicyView } from "../../shared/permissions"
import { confirmAction, get, invoke } from "../store"
import "./project-rules.css"

type Draft = Request<"projectRulesSave">
// 草稿仅在当前窗口内保留。工程身份与 sameProject 一致，切换目标仍共用同一份工程规则。
const drafts = new Map<string, Draft>()

export function ProjectRules({ p }: { p: Project }) {
  const key = JSON.stringify([p.uid, p.root, p.entry])
  const [disk, setDisk] = useState<SourceFile | null>()
  const [draft, setDraft] = useState(() => drafts.get(key))
  const [busy, setBusy] = useState("正在读取…")
  const [error, setError] = useState("")
  const [saved, setSaved] = useState(false)
  const original = disk?.text.replace(/\r\n/g, "\n") ?? ""
  const stale = draft && disk !== undefined && draft.digest !== (disk?.digest ?? null)
  const dirty = draft && (stale || disk === undefined || draft.text !== original)
  const blocked = p.product?.identityBlocked
    ? "请先核对工程身份，当前仅可查看。"
    : disk?.readOnly
      ? "文件为只读。"
      : disk?.eol === "Mixed"
        ? "文件包含多种换行符，请先在外部核对。"
        : ""

  function clearDraft() {
    if (drafts.get(key) === draft) drafts.delete(key)
    setDraft(undefined)
  }

  async function sync(action: "open" | "refresh" | "save") {
    if (get().p?.token !== p.token) return
    setError("")
    setSaved(false)
    setBusy(action === "save" ? "正在保存…" : "正在读取…")
    try {
      const doc = action === "save" && draft
        ? await invoke("projectRulesSave", draft, p.token)
        : await invoke("projectRules", {}, p.token)
      if (action !== "open") clearDraft()
      setDisk(doc)
      setSaved(action === "save")
    } catch (e) {
      setError(String(e).replace(/^Error: (Error invoking remote method '[^']+': (Error: )?)?/, ""))
    } finally {
      setBusy("")
    }
  }

  useEffect(() => {
    void sync("open")
  }, [p.token])

  function discard(refresh: boolean) {
    const run = () => {
      if (refresh) return void sync("refresh")
      clearDraft()
      setError("")
    }
    if (!dirty) return run()
    const label = refresh ? "放弃并刷新" : "放弃修改"
    confirmAction("放弃工程规则草稿？", "未保存的文字将丢失，磁盘上的文件保持不变。", label, run)
  }

  return (
    <>
    <section className="project-rules" data-project-rules="panel" aria-label="工程专属规则">
      <div className="project-rules-actions">
        <code>.ambai/AGENTS.md</code>
        <button data-project-rules="refresh" disabled={!!busy} onClick={() => discard(true)}>刷新</button>
        {draft ? (
          <>
            <button data-project-rules="cancel" disabled={!!busy} onClick={() => discard(false)}>放弃修改</button>
            <button className="primary" data-project-rules="save"
              disabled={!!busy || !!blocked || disk === undefined || stale || !dirty}
              onClick={() => void sync("save")}>保存</button>
          </>
        ) : disk !== undefined && !blocked && (
          <button className="primary" data-project-rules="edit" disabled={!!busy} onClick={() => {
            setSaved(false)
            setDraft({ digest: disk?.digest ?? null, text: original })
          }}>{disk ? "编辑规则" : "新建规则"}</button>
        )}
      </div>
      <p>规则仅保存在当前工程，不会自动发送给模型。修改规则不会授予操作权限。</p>
      <div className="project-rules-state" role="status">
        {busy || (draft ? "草稿仅在本窗口保留，退出前请保存。" : saved ? "已保存" : "")}
        {disk && <span>{disk.encoding} · {disk.eol === "Mixed" ? "混合换行" : disk.eol}</span>}
      </div>
      {(error || blocked || stale) && (
        <div className="tool-error" role="alert">
          <span>{error || blocked || "磁盘上的文件已变化。请先复制草稿，再刷新核对。"}</span>
        </div>
      )}
      {draft ? (
        <textarea data-project-rules="text" aria-label="工程规则正文" spellCheck={false}
          autoFocus readOnly={!!busy || !!blocked}
          placeholder="写下本工程的开发约定、注意事项或验收要求。"
          value={draft.text}
          onChange={(event) => {
            const next = { ...draft, text: event.currentTarget.value }
            if (!stale && next.text === original) drafts.delete(key)
            else drafts.set(key, next)
            setDraft(next)
          }} />
      ) : disk ? (
        <pre className="scroll">{disk.text || "文件内容为空。"}</pre>
      ) : disk === null && !busy ? (
        <p className="notice">尚未创建工程规则。点击「新建规则」后，保存时才会创建文件。</p>
      ) : null}
    </section>
    <PermissionRules p={p} />
    </>
  )
}

const DEFAULT_PERMISSION_RULE = JSON.stringify({ version: 1, rules: [], never: [] }, null, 2) + "\n"

/** 项目权限规则文件 `.ambai/permissions.json` 的展示/编辑（§6.2，阶段 4）。 */
function PermissionRules({ p }: { p: Project }) {
  const [policy, setPolicy] = useState<PermissionPolicyView>()
  const [draft, setDraft] = useState<{ digest: string | null; text: string }>()
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [saved, setSaved] = useState(false)
  const rule = policy?.rule
  const original = rule?.text ?? ""
  const dirty = !!draft && draft.text !== original
  const stale = !!draft && rule !== undefined && draft.digest !== (rule?.digest ?? null)

  async function sync(action: "open" | "refresh" | "save") {
    if (get().p?.token !== p.token) return
    setError("")
    setSaved(false)
    setBusy(action === "save" ? "正在保存…" : "正在读取…")
    try {
      const next =
        action === "save" && draft
          ? await invoke("permissionRulesSave", { text: draft.text, digest: draft.digest }, p.token)
          : await invoke("permissionRules", {}, p.token)
      setPolicy(next)
      setDraft(undefined)
      if (action === "save") {
        setSaved(true)
        // 其他界面（Keil 工具条、设置中心）立即刷新权限档位显示。
        window.dispatchEvent(new Event("ambai:permissions"))
      }
    } catch (e) {
      setError(String(e).replace(/^Error: (Error invoking remote method '[^']+': (Error: )?)?/, ""))
    } finally {
      setBusy("")
    }
  }

  useEffect(() => {
    void sync("open")
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.token])

  return (
    <section className="project-rules" data-permission-rules="panel" aria-label="项目权限规则">
      <div className="project-rules-actions">
        <code>.ambai/permissions.json</code>
        <button data-permission-rules="refresh" disabled={!!busy} onClick={() => void sync("refresh")}>
          刷新
        </button>
        {draft ? (
          <>
            <button
              data-permission-rules="cancel"
              disabled={!!busy}
              onClick={() => {
                setDraft(undefined)
                setError("")
              }}
            >
              放弃修改
            </button>
            <button
              className="primary"
              data-permission-rules="save"
              disabled={!!busy || stale || !dirty}
              onClick={() => void sync("save")}
            >
              保存
            </button>
          </>
        ) : (
          rule !== undefined && (
            <button
              className="primary"
              data-permission-rules="edit"
              disabled={!!busy}
              onClick={() => {
                setSaved(false)
                setDraft({ digest: rule.digest, text: rule.text || DEFAULT_PERMISSION_RULE })
              }}
            >
              {rule.exists ? "编辑规则" : "新建规则"}
            </button>
          )
        )}
      </div>
      <p>
        全局档位：<b data-permission-mode={policy?.mode || "ask"}>{policy?.mode || "ask"}</b>　·　实际生效：
        <b>{policy?.effectiveMode || "ask"}</b>
        {rule?.exists && (
          <span data-rule-state={rule.invalid ? "invalid" : "valid"}>
            {" "}
            · 规则文件{rule.invalid ? "无效（写入需逐项确认）" : "有效"}
          </span>
        )}
      </p>
      <p>
        可覆盖全局档位（<code>mode</code>），并按动作设置 <code>rules</code>（ask/auto/full、requireCheckpoint）与 <code>never</code>{" "}
        红线；保存属于工程写入，需经权限模型确认，保存后立即对后续构建、烧录、调试与写入生效。
      </p>
      <div className="project-rules-state" role="status">
        {busy || saved ? (busy ? busy : "已保存") : draft ? "草稿仅在本窗口保留，退出前请保存。" : ""}
        {rule && <span>{rule.file}</span>}
      </div>
      {(error || stale || (rule?.invalid && !draft)) && (
        <div className="tool-error" role="alert">
          <span>
            {error ||
              (stale
                ? "磁盘上的权限规则已变化，请放弃草稿后刷新核对。"
                : "规则文件无效：" + (rule?.errors.join("；") || ""))}
          </span>
        </div>
      )}
      {draft ? (
        <textarea
          data-permission-rules="text"
          aria-label="项目权限规则 JSON"
          spellCheck={false}
          autoFocus
          readOnly={!!busy}
          value={draft.text}
          onChange={(event) => {
            const next = { ...draft, text: event.currentTarget.value }
            setDraft(next)
          }}
        />
      ) : rule?.exists && rule.text ? (
        <pre className="scroll">{rule.text}</pre>
      ) : rule === undefined ? null : (
        <p className="notice">尚未创建项目权限规则文件；未创建时沿用全局档位。</p>
      )}
    </section>
  )
}
