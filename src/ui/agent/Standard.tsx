import { useEffect, useState } from "react"
import type { Project, Target } from "../../shared/types"
import type { Firmware, Role, StandardReport, Proposal } from "../../shared/product"
import { useIDE } from "../store"
import { replayProduct, replayText } from "../language"
import { productCode, productPlan } from "../../shared/productReplay"
import { perform, selectProject } from "./session"
import { Checks } from "./CheckAdvice"
import { checkStandard, standardScan } from "./standardScan"
import { ProductCopies } from "./ProductCopies"
import "./standard.css"

type Tab = "overview" | "checks" | "plan" | "backups"
const hex = (n: number, width = 8) => "0x" + n.toString(16).toUpperCase().padStart(width, "0")
const formatVersion = (n: number) => (n & 0x8000 ? "T" : "V") + (n & 0x7fff)
const tool = (t: Target) => (t.backend === "GCC" ? "GCC" : t.backend === "AC5" ? "Keil AC5" : "Keil AC6")

function select(target: string) {
  perform(() => selectProject({ source: "target", target }))
}

function TargetRow({ p, t }: { p: Project; t: Target }) {
  const binding = p.product?.bindings.find((b) => b.targetId === t.id)
  const active = p.active === t.id
  return (
    <div className="ps-target" data-standard-target={t.id}>
      <span title={t.toolVersion}>{tool(t)}</span>
      <div>
        <b>{t.label}</b>
        {binding?.primary && <small>首选</small>}
        {binding?.release && <small>发布</small>}
        <div className="ps-path">
          {t.project}
          {t.preset ? "  /  " + t.preset : ""}
        </div>
      </div>
      {active ? <span className="ps-active">当前</span> : <button onClick={() => select(t.id)}>切换</button>}
    </div>
  )
}

function FirmwareBlock({ p, row }: { p: Project; row: Firmware }) {
  const bindings = p.product?.bindings.filter((b) => b.role === row.role) || []
  const targets = bindings.flatMap((b) => p.targets.filter((t) => t.id === b.targetId))
  const source = row.source
  const separate = row.buildCode !== undefined && row.code !== row.buildCode
  return (
    <section className="ps-module" data-standard-role={row.role}>
      <div className="ps-head">
        <strong>{row.role.toUpperCase()}</strong>
        {row.role === "app" && <>
          {row.version != null && <b className="ps-version">{formatVersion(row.version)}</b>}
          <span className="ps-mono">{row.version != null ? hex(row.version, 4) : "版本待核对"}</span>
        </>}
        <span className="ps-spacer" />
        {row.code != null && !separate && (
          <span>
            软件编号 <b>{row.code}</b>
          </span>
        )}
        {separate && (
          <span>
            输出前缀 <b>{row.buildCode}</b>
          </span>
        )}
      </div>
      {separate && row.code != null && (
        <p className="ps-warn">
          {row.legacy ? "旧源码编号" : "源码编号"} {row.code}，与输出前缀不同
        </p>
      )}
      {source && <div className="ps-path">{source}</div>}
      {targets.map((t) => (
        <TargetRow p={p} t={t} key={t.id} />
      ))}
    </section>
  )
}

function Layout({ p }: { p: Project }) {
  const segments: { role: Role; start: number; length: number }[] = []
  for (const binding of p.product?.bindings || []) {
    const t = p.targets.find((x) => x.id === binding.targetId)
    if (t?.flashOrigin == null || !t.flashLength || t.flashLength < 0) continue
    const existing = segments.find((s) => s.role === binding.role)
    if (!existing) segments.push({ role: binding.role, start: t.flashOrigin, length: t.flashLength })
    else if (existing.start !== t.flashOrigin || existing.length !== t.flashLength) return null
  }
  if (!segments.length) return null
  segments.sort((a, b) => a.start - b.start)
  const first = segments[0],
    last = segments[segments.length - 1]
  const span = last.start + last.length - first.start
  if (segments.length > 1 && first.start + first.length > last.start) return null
  const gap = span - segments.reduce((s, x) => s + x.length, 0)
  const size = (v: number) => (v % 1024 ? v + " B" : v / 1024 + " KiB")
  return (
    <section className="ps-area">
      <h3>Flash 配置范围</h3>
      <div className="ps-memory">
        {segments.map((s) => (
          <i
            key={s.role}
            data-area={s.role}
            style={{
              left: ((s.start - first.start) / span) * 100 + "%",
              width: (s.length / span) * 100 + "%"
            }}
          />
        ))}
      </div>
      <div className="ps-regions">
        {segments.map((s) => (
          <span key={s.role}>
            <i data-area={s.role} />
            {s.role.toUpperCase()}　{size(s.length)} <small>起于 {hex(s.start)}</small>
          </span>
        ))}
        {gap > 0 && (
          <span>
            <i />
            间隔 {size(gap)}
          </span>
        )}
      </div>
      <p>按目标配置显示，实际链接范围需单独核对。</p>
    </section>
  )
}

type Jump = (tab: Tab) => void
function Overview({
  p,
  r,
  go,
  open
}: {
  p: Project
  r: StandardReport
  go: Jump
  open: (id: string) => void
}) {
  const meta = p.product
  const pending = r.findings.filter((x) => x.level !== "info")
  const unbound = p.targets.filter((t) => !meta?.bindings.some((b) => b.targetId === t.id))
  const records = useIDE((s) => s.records)
  const build = records.builds.find(
    (b) => b.target === p.active && b.action !== "translate" && b.action !== "clean"
  )
  const report = records.reports.find((b) => b.target === p.active)
  const code = productCode(p)
  return (
    <div className="ps-overview">
      <div>
        <section className="ps-profile">
          <h2>{meta?.model || meta?.name || p.title}</h2>
          <p>
            {[meta?.chip || "芯片待核对", meta?.description, meta?.hardwareVersion]
              .filter(Boolean)
              .join("　")}
          </p>
          <details>
            <summary>
              {meta?.manifest || "原生工程"} {meta?.schema ? " · 清单 v" + meta.schema : ""}
            </summary>
            <dl>
              <dt>工程目录</dt>
              <dd>{p.root}</dd>
              <dt>身份来源</dt>
              <dd>
                {meta?.identity === "legacy"
                  ? ".ambai/project-identity.json"
                  : meta?.identity === "manifest"
                    ? "产品清单"
                    : "本机路径"}
              </dd>
              <dt>工程标识</dt>
              <dd>{p.uid}</dd>
            </dl>
          </details>
        </section>
        {!!pending.length && (
          <button className="ps-attention" onClick={() => go("checks")}>
            <b>{pending.length} 项待核对</b>
            <span>{pending[0].message}</span>
            <span>查看</span>
          </button>
        )}
        {r.firmware.map((f) => (
          <FirmwareBlock key={f.role} row={f} p={p} />
        ))}
        {!!unbound.length && (
          <section className="ps-module">
            <h3>角色待确认</h3>
            {unbound.map((t) => (
              <TargetRow p={p} t={t} key={t.id} />
            ))}
          </section>
        )}
        {!p.targets.length && <p>尚无可选构建目标。请在结构检查中核对入口。</p>}
      </div>
      <div>
        <Layout p={p} />
        <section className="ps-area">
          <h3>本机记录</h3>
          <dl>
            <dt>最近构建</dt>
            <dd>
              {build
                ? (build.passed ? "通过" : "未通过") + "　" + new Date(build.time).toLocaleString("zh-CN")
                : p.active
                  ? "当前目标暂无记录"
                  : "未选择目标"}
            </dd>
            <dt>最近测试</dt>
            <dd>
              {report
                ? report.plan +
                  "　" +
                  (report.type === "replay"
                    ? code && (replayProduct(report) !== code || report.plan!==productPlan(code)) ? "历史记录，当前产品未验证" : "当次" + replayText(report)
                    : report.status === "observed" ? "仅观察" : report.passed ? "通过" : "未通过")
                : p.active
                  ? "当前目标暂无记录"
                  : "未选择目标"}
            </dd>
            <dt>原理图</dt>
            <dd>
              {r.drawings.length ? (
                <details>
                  <summary>已归档 {r.drawings.length} 页 .SchDoc</summary>
                  {r.drawings.map((d) => (
                    <div key={d}>{d}</div>
                  ))}
                </details>
              ) : (
                r.drawingError || "未上传 .SchDoc"
              )}
            </dd>
            <dt>版本管理</dt>
            <dd>{r.workingCopy ? "根目录有 SVN 工作副本标记" : "根目录无 SVN 工作副本标记"}</dd>
          </dl>
          <div className="ps-actions">
            <button onClick={() => go("plan")}>预览整理方案</button>
            {p.active && <button onClick={() => open("versions")}>查看 SVN 历史</button>}
            <button onClick={() => open("resources")}>工程资源</button>
          </div>
        </section>
      </div>
    </div>
  )
}

const kinds = { move: "拟调整", preserve: "保留", review: "待核对" }
const areas = ["基础结构", "版本和构建", "硬件资源", "源码架构"]
const planDrafts = new WeakMap<Project, {mode:string; choices:number[]; query:string; type:string}>()
function Plan({ p,r, go }: { p:Project; r: StandardReport; go: Jump }) {
  const draft=planDrafts.get(p)
  const [mode, choose] = useState(draft?.mode || "基础")
  const [choices, setChoices] = useState(draft?.choices || [0])
  const [query, filter] = useState(draft?.query || "")
  const [type, kind] = useState(draft?.type || "")
  useEffect(()=>{planDrafts.set(p,{mode,choices,query,type})},[p,mode,choices,query,type])
  const selected = mode === "基础" ? [0] : mode === "完整" ? [0, 1, 2, 3] : choices
  const additions: Proposal[] = []
  if (selected.includes(1)) {
    for (const f of r.firmware) {
      if (f.role !== "app") continue
      additions.push({
        kind: "review",
        file: f.source || f.role.toUpperCase() + " 版本定义",
        reason: "核对软件编号、版本宏和通信值。仅已存在的研发寄存器归零"
      })
    }
    for (const file of r.scripts)
      additions.push({ file, kind: "review", reason: "核查脚本内的旧字段、输出文件与目录依赖" })
  }
  for (const role of r.firmware) {
    if (selected.includes(2))
      additions.push({
        kind: "review",
        file: role.role.toUpperCase() + " 板级资源",
        reason: "依据图纸与源码核对引脚、外设和初始化时序，确认 Board.h 的范围"
      })
    if (selected.includes(3))
      additions.push({
        kind: "review",
        file: role.role.toUpperCase() + " 模块",
        reason: "梳理入口、头文件、任务及模块调用关系，先记录验证基线"
      })
  }
  const list = [...(selected.includes(0) ? r.proposals : []), ...additions]
  const rows = list.filter(
    (i) =>
      (!type || i.kind === type) &&
      [i.file, i.destination, i.reason].join(" ").toLowerCase().includes(query.trim().toLowerCase())
  )
  return (
    <div className="ps-plan">
      <div className="ps-line">
        <h3>整理范围</h3>
        <div className="ps-switch">
          {["基础", "完整", "自定义"].map((name) => (
            <button
              key={name}
              aria-pressed={name === mode}
              onClick={() => {
                choose(name)
                kind("")
                filter("")
              }}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      {mode === "自定义" && (
        <div className="ps-choices">
          {areas.map((a, i) => (
            <label key={a}>
              <input
                type="checkbox"
                checked={choices.includes(i)}
                onChange={(e) =>
                  setChoices(e.target.checked ? [...choices, i] : choices.filter((x) => x !== i))
                }
              />
              {a}
            </label>
          ))}
        </div>
      )}
      <p>
        {mode === "基础" ? "列出目录、命名和构建脚本的候选路径。" : "版本、硬件和架构阶段仅列出人工复核项。"}
        本页仅供核对。创建备份后可预览实际迁移清单，在新目录同步目录与工程引用。
      </p>
      <div className="ps-actions">
        <input
          type="search"
          placeholder="筛选路径或原因"
          aria-label="筛选路径或原因"
          value={query}
          onChange={(e) => filter(e.target.value)}
        />
        <select aria-label="筛选处理方式" value={type} onChange={(e) => kind(e.target.value)}>
          <option value="">全部处理方式</option>
          {Object.entries(kinds).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <span>
          {rows.length} / {list.length} 项
        </span>
        <button className="primary" onClick={() => go("backups")}>
          备份与迁移副本
        </button>
      </div>
      {rows.length ? (
        <div className="ps-moves">
          <div className="ps-caption">
            <span>处理</span>
            <span>当前路径</span>
            <span>候选路径</span>
            <span>核对内容</span>
          </div>
          {rows.map((row, i) => (
            <div key={i}>
              <span data-kind={row.kind}>{kinds[row.kind]}</span>
              <span>{row.file}</span>
              <span>{row.destination || "保留原位"}</span>
              <span>{row.reason}</span>
            </div>
          ))}
        </div>
      ) : (
        <p>
          {list.length
            ? "没有匹配项。"
            : selected.length
              ? "在可识别的范围内未发现整理候选。"
              : "请先勾选整理范围。"}
        </p>
      )}
    </div>
  )
}

export function Standard({ p, open, tab }: { p: Project; open: (id: string) => void; tab: Tab }) {
  const scan = standardScan()
  const go: Jump = (key) => open(key === "backups" ? "copies" : key === "overview" ? "config" : key)
  const current = scan.token === p.token
  useEffect(() => {
    if (!current) void checkStandard(p)
  }, [p.token, current])
  const result = current ? scan.result : undefined
  const error = current && scan.error
  const loading = !result && !error
  return (
    <div className="ps-root">
      <div className="ps-body scroll" data-standard-ready={result ? "true" : undefined}>
          <div className="ps-inner">
            {tab === "backups" ? (
              <ProductCopies key={p.token} p={p} />
            ) : (
              <>
                {loading && <p role="status">正在核对工程入口、版本和构建配置…</p>}
                {error && <p role="alert">{error}</p>}
                {result && tab === "overview" && <Overview r={result} p={p} go={go} open={open} />}
                {result && tab === "checks" && <Checks key={p.token} p={p} r={result} />}
                {result && tab === "plan" && <Plan p={p} r={result} go={go} />}
              </>
            )}
          </div>
        </div>
      {tab !== "backups" && (
        <div className="ps-end">
          <span>本机只读检查{result && "　" + new Date(result.checkedAt).toLocaleTimeString("zh-CN")}</span>
          <button data-standard-refresh disabled={loading} onClick={() => void checkStandard(p)}>
            重新检查
          </button>
        </div>
      )}
    </div>
  )
}
