import { useEffect, useRef, useState } from "react"
import { get, invoke, set } from "../store"
import type { Project } from "../../shared/types"
import type {
  CopyRecord,
  MigrationPlan,
  ProductDraft,
  ProductOptions,
  Protection,
  StagedProduct
} from "../../shared/product"
import { perform, selectProject, update } from "./session"
import { MigrationPreview, MigrationOutcome, type Outcome } from "./MigrationPreview"

const fields = {
  name: "工程名",
  model: "产品型号",
  chip: "芯片型号",
  description: "功能描述",
  hardwareVersion: "硬件版本（可选）"
} as const
const roles = ["app", "iap"] as const
function volume(record: Protection) {
  const bytes = record.bytes
  return (
    record.files +
    " 个文件，" +
    (bytes < 1024
      ? bytes + " 字节"
      : bytes < 1048576
        ? (bytes / 1024).toFixed(1) + " KiB"
        : (bytes / 1048576).toFixed(1) + " MiB")
  )
}
const formDrafts = new WeakMap<Project, ProductOptions>()
const outcomes = new WeakMap<Project, Outcome>()
function initialOptions(p: Project): ProductOptions {
  const meta = p.product
  return {
    name: meta?.name || p.title,
    model: meta?.model || "",
    chip: meta?.chip || "",
    description: meta?.description || "",
    hardwareVersion: meta?.hardwareVersion || "",
    primary: Object.fromEntries(
      meta?.bindings.filter((b) => b.primary).map((b) => [b.role, b.targetId]) || []
    )
  }
}
export function ProductCopies({ p }: { p: Project }) {
  const sourceName = p.root.split(/[\\/]/).filter(Boolean).at(-1) || p.title
  const [name, rename] = useState(sourceName)
  const [plan, setPlan] = useState<MigrationPlan>()
  const [outcome, setOutcome] = useState(() => outcomes.get(p))
  const [recovery, restore] = useState<{ id: string; name: string; destination?: string; files?: number }>()
  const productForm = useRef<HTMLFormElement>(null)
  const detail = useRef<HTMLDivElement>(null)
  const [preview, show] = useState<Protection>()
  const [history, save] = useState<CopyRecord[]>([])
  const [verified, mark] = useState("")
  const [busy, wait] = useState("正在读取备份记录")
  const [issue, report] = useState("")
  const [form, change] = useState(() => formDrafts.get(p) || initialOptions(p))
  const [draft, inspect] = useState<ProductDraft>()
  const [staged, finish] = useState<StagedProduct>()
  const available =
    p.product?.bindings.length === p.targets.length && p.targets.length > 0 && !p.product?.selectionBlocked
  async function run(label: string, fn: () => Promise<void>) {
    wait(label)
    report("")
    try {
      await fn()
    } catch (e) {
      report(
        String(e)
          .replace(/^Error: Error invoking remote method '[^']+': (Error: )?/, "")
          .replace(/^Error: /, "")
      )
    } finally {
      wait("")
    }
  }
  useEffect(() => {
    void run("正在读取备份记录", async () => {
      save(await invoke("copyHistory", {}, p.token))
      if (!outcomes.has(p)) {
        const result = await invoke("migrationLast", {}, p.token)
        if (result && get().p?.token === p.token) remember({ result })
      }
    })
  }, [p.token])
  useEffect(() => {
    if (plan || outcome) detail.current?.scrollIntoView({ block: "nearest" })
  }, [plan, outcome])
  function updateForm(value: Partial<ProductOptions>) {
    const next = { ...form, ...value }
    formDrafts.set(p,next)
    change(next)
    setPlan(undefined)
    inspect(undefined)
    finish(undefined)
  }
  function create() {
    if (!preview) return
    void run("正在创建并核验完整副本", async () => {
      const item = await invoke("copyCreate", { digest: preview.digest }, p.token)
      save([item, ...history])
      setPlan(undefined)
      show(undefined)
      mark("")
      inspect(undefined)
    })
  }
  function stage() {
    if (!draft || !history.length) return
    void run("正在核对原工程并生成配置副本", async () => {
      const result = await invoke(
        "productStage",
        { options: form, digest: draft.digest, id: history[0].id },
        p.token
      )
      finish(result)
    })
  }
  function previewMigration() {
    if (!history.length || !productForm.current?.reportValidity()) return
    void run("正在核对备份和迁移路径", async () => {
      setPlan(undefined)
      const result = await invoke("migrationPreview", { id: history[0].id, options: form, name }, p.token)
      if (get().p?.token === p.token && result) setPlan(result)
    })
  }
  function remember(value: Outcome) {
    outcomes.set(p, value)
    setOutcome(value)
  }
  function migrate() {
    if (!plan) return
    void run("正在生成副本并核对目录与引用", async () => {
      const result = await invoke("migrationApply", { digest: plan.digest }, p.token)
      if (get().p?.token !== p.token) return
      setPlan(undefined)
      remember({ result })
    })
  }
  function verifyMigration() {
    if (!outcome) return
    void run("正在编译迁移副本并运行软件回归", async () => {
      const { result } = outcome
      remember({ result })
      const checks = await invoke("migrationCheck", { entry: result.entry }, p.token)
      if (get().p?.token === p.token) remember({ result, checks })
    })
  }
  function recover() {
    if (!recovery) return
    void run("正在核验备份并恢复到新目录", async () => {
      const { id, name } = recovery
      const result = await invoke("copyRecover", { id, name }, p.token)
      if (get().p?.token === p.token && result) restore({ id, name, ...result })
    })
  }
  function openCopy(entry: string) {
    if (get().p?.token !== p.token) return
    set({ error: "" })
    update({ after: "standard" })
    perform(() => selectProject({ source: "recent", entry }))
  }
  function cancel() {
    if (get().p?.token === p.token) void invoke("cancel", {}, p.token).catch((e) => report(String(e)))
  }
  return (
    <div className="ps-copy">
      {busy && (
        <div role="status" className="ps-line ps-status">
          {busy}…<button onClick={cancel}>取消</button>
        </div>
      )}
      {issue && (
        <p className="ps-status" role="alert">
          {issue}
        </p>
      )}
      <section className="ps-area">
        <h3>完整备份</h3>
        <p>
          保存磁盘上的普通文件和空目录，包括未提交内容、隐藏文件及版本管理数据。仅保存在本机，不含未保存的编辑、权限、附加数据流和外部仓库。
        </p>
        <div className="ps-actions">
          <button
            disabled={!!busy}
            data-copy-preview
            onClick={() =>
              void run("正在统计并检查文件", async () => {
                show(undefined)
                show(await invoke("copyPreview", {}, p.token))
              })
            }
          >
            预览备份范围
          </button>
          {!!history.length && (
            <button
              disabled={!!busy}
              onClick={() => void run("正在打开目录", () => invoke("folder", { kind: "backups" }, p.token))}
            >
              打开备份目录
            </button>
          )}
        </div>
        {preview && (
          <div className="ps-line ps-notice">
            <b>{volume(preview)}</b>
            <button disabled={!!busy} className="primary" data-copy-create onClick={create}>
              创建备份
            </button>
          </div>
        )}
        {history.map((item) => (
          <div className="ps-entry" key={item.id}>
            <div className="ps-line">
              <b>{new Date(item.time).toLocaleString("zh-CN")}</b>
              <span>{volume(item)}</span>
              <button
                disabled={!!busy}
                data-copy-verify
                onClick={() =>
                  void run("正在独立核验备份", async () => {
                    mark("")
                    const result = await invoke("copyVerify", { id: item.id }, p.token)
                    mark(result.id)
                  })
                }
              >
                核验副本
              </button>
              <button disabled={!!busy} data-copy-restore aria-expanded={recovery?.id === item.id}
                onClick={() => restore(recovery?.id === item.id ? undefined : { id: item.id, name: sourceName + "-恢复" })}>
                恢复到新目录
              </button>
            </div>
            <details className="ps-path">
              <summary>查看备份位置与恢复信息</summary>
              <div>{item.folder}</div>
              <div>登记摘要　{item.digest}</div>
            </details>
            {verified === item.id && (
              <p className="ps-active" data-copy-verified>
                副本与创建记录一致
              </p>
            )}
            {recovery?.id === item.id && (
              <div className="ps-notice ps-restore">
                {recovery.destination ? (
                  <div data-recovery-done role="status">
                    <b className="ps-active">已恢复并核验 {recovery.files} 个文件</b>
                    <p className="ps-path">{recovery.destination}</p>
                  </div>
                ) : (
                  <>
                    <p>完整恢复此时的目录和文件，包括备份中已有的 SVN 管理数据。仅写入新目录，不覆盖当前工程。</p>
                    <label>恢复目录名
                      <input name="recoveryName" value={recovery.name} disabled={!!busy}
                        onChange={e => restore({ id: item.id, name: e.target.value })} />
                    </label>
                    <button data-copy-recover disabled={!!busy || !recovery.name.trim()} onClick={recover}>
                      选择位置并恢复
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        ))}
      </section>
      <section className="ps-area">
        <h3>配置工程副本</h3>
        <p>请填写工程名、产品型号、芯片型号和功能描述，并核对工具链。副本沿用工程身份，本机记录按目录隔离。</p>
        {!available ? (
          <p className="ps-warn">先核对清单并明确每个构建入口的固件角色。</p>
        ) : (
          <>
            <form
              ref={productForm}
              onSubmit={(e) => {
                e.preventDefault()
                void run("正在核对清单", async () => {
                  finish(undefined)
                  inspect(undefined)
                  inspect(await invoke("productDraft", { options: form }, p.token))
                })
              }}
            >
              <fieldset className="ps-fields" disabled={!!busy}>
                {(Object.keys(fields) as (keyof typeof fields)[]).map((key) => (
                  <label key={key}>
                    {fields[key]}
                    <input
                      value={form[key]}
                      required={key !== "hardwareVersion"}
                      maxLength={256}
                      name={key}
                      onChange={(e) => updateForm({ [key]: e.target.value })}
                    />
                  </label>
                ))}
                {roles.map((role) => {
                  const bindings = p.product?.bindings.filter((b) => b.role === role) || []
                  if (bindings.length < 2) return null
                  return (
                    <label key={role}>
                      {role.toUpperCase()} 首选工具链
                      <select
                        value={form.primary?.[role] || ""}
                        onChange={(e) => updateForm({ primary: { ...form.primary, [role]: e.target.value } })}
                      >
                        <option value="">不指定</option>
                        {bindings.map((b) => (
                          <option key={b.targetId} value={b.targetId}>
                            {p.targets.find((t) => t.id === b.targetId)?.backend}
                          </option>
                        ))}
                      </select>
                    </label>
                  )
                })}
              </fieldset>
              <div className="ps-line">
                <span>保留目录，仅更新清单</span>
                <button data-product-draft disabled={!!busy} type="submit">
                  预览产品清单
                </button>
              </div>
            </form>
            {draft && (
              <div className="ps-draft">
                <b>{draft.manifest}</b>
                <pre>{draft.text}</pre>
                {staged ? (
                  <div>
                    <p className="ps-active">已复查 {staged.files} 个文件及目标绑定</p>
                    <p>{staged.entry}</p>
                    {!!staged.skipped.length && (
                      <details>
                        <summary>已排除 {staged.skipped.length} 项</summary>
                        {staged.skipped.map((f) => (
                          <div key={f}>{f}</div>
                        ))}
                      </details>
                    )}
                    <p>仅验证结构。构建前请核对原脚本和外部引用，已有产物尚未验证。</p>
                    <button
                      className="primary"
                      data-product-open
                      disabled={!!busy}
                      onClick={() => openCopy(staged.entry)}
                    >
                      打开新副本
                    </button>
                  </div>
                ) : history.length ? (
                  <div>
                    <p>将使用最近一次备份。若工程内容已变化，请重新备份。</p>
                    <button className="primary" data-product-stage disabled={!!busy} onClick={stage}>
                      生成工程副本
                    </button>
                  </div>
                ) : (
                  <p>请先在上方创建完整备份，核对后再生成工程副本。</p>
                )}
              </div>
            )}
            <div className="ps-area">
              <h3>标准化迁移</h3>
              <p>{history.length
                ? "使用 " + new Date(history[0].time).toLocaleString("zh-CN") + " 的备份。同步目录和引用，排除 SVN 管理数据。"
                : "请先创建完整备份，再选择新副本的存放位置。"}</p>
              <div className="ps-actions ps-migration-name">
                <label>新目录名<input name="migrationName" disabled={!!busy} value={name}
                  onChange={e => { rename(e.target.value); setPlan(undefined) }} /></label>
                <button className="primary" disabled={!!busy || !history.length || !name.trim()} data-migration-preview onClick={previewMigration}>
                  选择位置并预览迁移
                </button>
              </div>
            </div>
          </>
        )}
      </section>
      {(plan || outcome) && (
        <div ref={detail} className="ps-migration">
          {plan ? (
            <MigrationPreview plan={plan} form={form} busy={!!busy} onApply={migrate} onDismiss={() => setPlan(undefined)} />
          ) : outcome && (
            <MigrationOutcome outcome={outcome} busy={!!busy} onCheck={verifyMigration} onOpen={() => openCopy(outcome.result.entry)} />
          )}
        </div>
      )}
    </div>
  )
}
