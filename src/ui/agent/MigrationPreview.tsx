import { useState } from "react"
import type { MigrationCheck, MigrationPlan, MigrationResult, ProductOptions } from "../../shared/product"

type PreviewProps = {
  plan: MigrationPlan
  form: ProductOptions
  busy: boolean
  onApply: () => void
  onDismiss: () => void
}

export function MigrationPreview({ plan, form, busy, onApply, onDismiss }: PreviewProps) {
  const [query, search] = useState("")
  const [filter, choose] = useState("")
  const [limit, show] = useState(50)
  const adapted = new Set(plan.adapted)
  const files = Object.keys(plan.paths)
  const added = !Object.hasOwn(plan.paths, plan.manifest)
  const skipped = Object.keys(plan.excluded)
  const needle = query.trim().toLowerCase()
  const rows = [...(added ? [plan.manifest] : []), ...files, ...skipped].filter(file => {
    if (filter === "rewrite" && !adapted.has(file)) return false
    if (filter === "move" && !(plan.paths[file] && plan.paths[file] !== file)) return false
    if (filter === "exclude" && !Object.hasOwn(plan.excluded, file)) return false
    return !needle || [file, plan.paths[file], plan.excluded[file]].join(" ").toLowerCase().includes(needle)
  })
  return (
    <section className="ps-plan" data-migration-plan>
      <div className="ps-line">
        <h3>迁移清单</h3>
        <div className="ps-actions">
          <button disabled={busy} onClick={onDismiss}>关闭预览</button>
          <button disabled={busy} data-migration-apply className="primary" onClick={onApply}>生成迁移副本</button>
        </div>
      </div>
      <dl>
        <dt>产品</dt>
        <dd>{[form.name, form.model, form.chip, form.description, form.hardwareVersion].filter(Boolean).join(" · ")}</dd>
        <dt>新目录</dt><dd>{plan.destination}</dd>
        <dt>入口</dt><dd>{plan.manifest}</dd>
        <dt>目标</dt><dd>{plan.targets.join("　")}</dd>
      </dl>
      <p>预计生成 {plan.files} 个文件，变更 {plan.moves} 个路径。生成后先核对引用，编译和回归需单独确认。</p>
      <div className="ps-actions">
        <input type="search" aria-label="筛选迁移文件" placeholder="搜索原路径、新路径或排除原因"
          value={query} onChange={e => { show(50); search(e.target.value) }} />
        <select value={filter} aria-label="迁移操作" onChange={e => { show(50); choose(e.target.value) }}>
          <option value="">全部文件</option>
          <option value="move">路径变化（{plan.moves}）</option>
          <option value="rewrite">更新内容（{adapted.size}）</option>
          <option value="exclude">排除（{skipped.length}）</option>
        </select>
        <span>{rows.length} 项</span>
      </div>
      <div className="ps-moves scroll">
        <div className="ps-caption"><span>处理</span><span>原路径</span><span>新路径</span><span>内容处理</span></div>
        {rows.slice(0, limit).map(file => {
          const create = added && file === plan.manifest
          const skip = Object.hasOwn(plan.excluded, file)
          return (
            <div key={file}>
              <span data-kind={skip ? "review" : undefined}>
                {create ? "新增" : skip ? "排除" : file === plan.paths[file] ? "保留" : "迁移"}
              </span>
              <span>{create ? "—" : file}</span>
              <span>{create ? file : skip ? "—" : plan.paths[file]}</span>
              <span>{create ? "新建产品清单" : skip ? plan.excluded[file] : adapted.has(file) ? "同步引用或配置" : "原样复制"}</span>
            </div>
          )
        })}
        {!rows.length && <p>没有匹配的文件。</p>}
        {rows.length > limit && <button onClick={() => show(limit + 100)}>继续显示</button>}
      </div>
    </section>
  )
}

export type Outcome = { result: MigrationResult; checks?: MigrationCheck[] }

export function MigrationOutcome({ outcome, busy, onCheck, onOpen }: {
  outcome: Outcome
  busy: boolean
  onCheck: () => void
  onOpen: () => void
}) {
  const { result, checks } = outcome
  return (
    <section data-migration-done>
      <div className="ps-line">
        <h3>迁移副本 · 生成时已核验 {result.files} 个文件及目标绑定</h3>
        <div className="ps-actions">
          <button data-migration-open disabled={busy} onClick={onOpen}>打开迁移副本</button>
          <button data-migration-check disabled={busy} onClick={onCheck} className="primary">编译并回归</button>
        </div>
      </div>
      <p>{result.entry}</p>
      <p>{result.targets.join("　")}</p>
      {!checks ? <p>打开副本可查看已完成的验证记录。重新编译可能运行工程脚本，请先核对目标与命令。</p> : (
        <div data-migration-results role="status">
          {checks.map(check => (
            <div key={check.chain} className="ps-entry">
              <div className="ps-line">
                <b>{check.chain} · {check.verdict}</b>
                {check.total > 0 && <span>回归通过 {check.passed} / {check.total} 项</span>}
              </div>
              <p>{check.builds.join("　")}</p>
              <p>{check.detail}</p>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
