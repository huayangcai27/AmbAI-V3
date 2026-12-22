import { useEffect, useState, type ComponentProps, type ReactNode } from "react"
import * as Dialog from "@radix-ui/react-dialog"
import { english, tr } from "./language"
import { useIDE, set, get, invoke, modal, safe, target } from "./store"
import { Button } from "./components/Button"
import { flashText } from "../shared/target"
import { fields, keys, type Key, type Fact } from "../shared/blueprint"
import type { Blueprint, ToolName } from "../shared/types"
import { BenchForm } from "./Bench"
import { SystemViewer } from "./SystemViewer"
import { TraceReader } from "./Trace"
import { useTheme, config, apply, defaults, themes, modeOf, type Theme } from "./theme"
export function Box({
  title,
  children,
  wide = false,
  cancel,
  ...keyboard
}: {
  title: ReactNode
  children: ReactNode
  wide?: boolean
  cancel?: () => void
} & Pick<ComponentProps<typeof Dialog.Content>, "onKeyDown" | "onEscapeKeyDown" | "onOpenAutoFocus">) {
  const message = useIDE((s) => s.error)
  return (
    <Dialog.Root
      open
      onOpenChange={(o) => {
        if (!o) (cancel || (() => modal()))()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content className={"dialog " + (wide ? "wide" : "")} aria-describedby={undefined} {...keyboard}>
          <div className="dialog-head">
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close aria-label={tr("关闭", "Close")}>×</Dialog.Close>
          </div>
          <div className="dialog-main">
            {children}
            {message && (
              <p role="alert" className="bad message">
                {message}
              </p>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
export function Buttons({
  ok = tr("确定", "OK"),
  run,
  children,
  after,
  disabled = false,
  cancel
}: {
  ok?: string
  run?: () => unknown
  children?: ReactNode
  after?: ReactNode
  disabled?: boolean
  cancel?: () => void
}) {
  const [working, wait] = useState(false)
  return (
    <div className="buttons">
      {children}
      {run && (
        <Button
          variant="primary"
          disabled={working || disabled}
          onClick={() => {
            wait(true)
            safe(async () => {
              try {
                await run()
              } finally {
                wait(false)
              }
            })
          }}
        >
          {ok}
        </Button>
      )}
      <Button onClick={cancel || (() => modal())}>{run ? tr("取消", "Cancel") : tr("关闭", "Close")}</Button>
      {after}
    </div>
  )
}
const themeNames: Record<string, string> = {
  深色石墨: "Dark Graphite",
  浅色蓝灰: "Light Blue Gray",
  暖纸: "Warm Paper",
  护眼绿: "Soft Green",
  午夜蓝: "Midnight Blue",
  高对比: "High Contrast"
}

function Appearance() {
  const originalIcons = useIDE((s) => !!s.host?.localIcons)
  const [before] = useState(() => useTheme.getState().settings)
  const settings = useTheme((s) => s.settings),
    t = useTheme((s) => s.t),
    mode = modeOf(settings)
  const [colors, paint] = useState<Record<string, string>>({})
  const update = (changes: Partial<Theme>) => apply({ ...settings, [mode]: { ...t, ...changes } })
  const cancel = () => {
    apply(before)
    modal()
  }
  const rows: Record<string, string> = {
    bg: tr("背景", "Background"),
    fg: tr("前景", "Foreground"),
    accent: tr("强调色", "Accent"),
    chrome: tr("工具栏", "Toolbar"),
    bar: tr("标题栏", "Title bar"),
    gutter: tr("行号区", "Gutter"),
    line: tr("当前行", "Current line"),
    keyword: tr("关键字", "Keywords"),
    number: tr("数字", "Numbers"),
    string: tr("字符串", "Strings"),
    comment: tr("注释", "Comments")
  }
  return (
    <Box title={tr("外观", "Appearance")} cancel={cancel}>
      <div className="appearance">
        <label>
          {tr("颜色模式", "Color mode")}
          <select
            value={settings.mode}
            onChange={(e) => {
              paint({})
              apply({ ...settings, mode: e.target.value as typeof settings.mode })
            }}
          >
            <option value="light">{tr("浅色", "Light")}</option>
            <option value="dark">{tr("深色", "Dark")}</option>
            <option value="system">{tr("跟随系统", "System")}</option>
          </select>
        </label>
        <label>
          {tr("主题", "Theme")}
          <select
            value={t.name}
            onChange={(e) => {
              const preset = themes.find((p) => p.name === e.target.value)!
              const next = preset.dark ? "dark" : "light"
              paint({})
              apply({
                ...settings,
                mode: settings.mode === "system" && mode === next ? "system" : next,
                [next]: preset
              })
            }}
          >
            {themes.map((a) => (
              <option key={a.name} value={a.name}>{english ? themeNames[a.name] ?? a.name : a.name}</option>
            ))}
          </select>
        </label>
        {originalIcons && (
          <label>
            {tr("工具栏与工程树图标", "Toolbar and project icons")}
            <select
              value={settings.iconStyle || "auto"}
              onChange={(e) => apply({ ...settings, iconStyle: e.target.value as typeof settings.iconStyle })}
            >
              <option value="auto">{tr("自动（浅色用原图，深色用矢量）", "Auto (original in light mode, vector in dark mode)")}</option>
              <option value="original">{tr("Keil 5.35 原图", "Original Keil 5.35 icons")}</option>
              <option value="vector">{tr("AmbAI 内置矢量图标", "AmbAI vector icons")}</option>
            </select>
          </label>
        )}
        <div
          className="preview"
          style={{ color: t.fg, background: t.bg, fontFamily: t.code, fontSize: t.codeSize }}
        >
          <div>
            <span style={{ color: t.keyword }}>int</span> main(void) {"{"}
          </div>
          <div style={{ background: t.line }}>
            　return <span style={{ color: t.number }}>0</span>;{" "}
            <span style={{ color: t.comment }}>{tr("// 运行预览", "// Run preview")}</span>
          </div>
          {"}"}
        </div>
        <div className="palette">
          {Object.entries(rows).map(([k, title]) => {
            const v = t[k as keyof Theme] as string
            return (
              <label key={k}>
                {title}
                <span>
                  <input
                    type="color"
                    aria-label={title}
                    value={v}
                    onChange={(e) => {
                      paint({ ...colors, [k]: e.target.value })
                      update({ [k]: e.target.value })
                    }}
                  />
                  <input
                    value={colors[k] ?? v.toUpperCase()}
                    aria-label={title + " HEX"}
                    maxLength={7}
                    onChange={(e) => {
                      paint({ ...colors, [k]: e.target.value })
                      if (/^#[0-9a-f]{6}$/i.test(e.target.value)) update({ [k]: e.target.value })
                    }}
                    onBlur={() => paint({ ...colors, [k]: v })}
                  />
                </span>
              </label>
            )
          })}
        </div>
        <details>
          <summary>{tr("高级　字体、字号与对比度", "Advanced fonts, sizes and contrast")}</summary>
          {(["ui", "content", "code"] as const).map((k, i) => (
            <label key={k}>
              {[tr("界面", "UI"), tr("内容", "Content"), tr("代码", "Code")][i]}{tr("字体", " font")}
              <input value={t[k]} list="fonts" onChange={(e) => update({ [k]: e.target.value })} />
              <input
                type="number"
                min="10"
                max={i === 2 ? 36 : i === 1 ? 26 : 22}
                value={t[(k + "Size") as "uiSize"]}
                onChange={(e) => {
                  const n = Number(e.target.value)
                  if (n >= 10 && n <= 36) update({ [k + "Size"]: n })
                }}
              />{" "}
              px
            </label>
          ))}
          <datalist id="fonts">
            {[
              "Segoe UI, Microsoft YaHei UI",
              "Microsoft YaHei",
              "Arial",
              "Courier New, SimSun",
              "Consolas, Microsoft YaHei UI",
              "Cascadia Mono",
              "SimSun"
            ].map((f) => (
              <option key={f}>{f}</option>
            ))}
          </datalist>
          <label>
            {tr("对比度", "Contrast")}
            <input
              type="range"
              value={t.contrast}
              min={0}
              max={100}
              onChange={(e) => update({ contrast: Number(e.target.value) })}
            />
            {t.contrast}
          </label>
          <label>
            {tr("紧凑布局", "Compact layout")}
            <input type="checkbox" checked={t.dense} onChange={(e) => update({ dense: e.target.checked })} />
          </label>
        </details>
      </div>
      <Buttons
        run={() => {
          apply(config.parse(settings), true)
          modal()
        }}
        cancel={cancel}
        ok={tr("应用", "Apply")}
      >
        <button
          onClick={() => {
            paint({})
            apply(defaults)
          }}
        >
          {tr("恢复默认", "Restore Defaults")}
        </button>
        <button
          onClick={() =>
            safe(async () => {
              const result = await invoke("theme", {})
              if (result) {
                paint({})
                apply(config.parse(JSON.parse(result)))
              }
            })
          }
        >
          {tr("导入", "Import")}
        </button>
        <button
          onClick={() => safe(() => invoke("theme", { json: JSON.stringify(config.parse(settings), null, 2) }))}
        >
          {tr("导出", "Export")}
        </button>
      </Buttons>
    </Box>
  )
}
const toolNames: Record<ToolName, string> = {
  python: tr("Python 解释器", "Python interpreter"),
  uv4: "Keil µVision",
  svn: tr("SVN 客户端", "SVN client"),
  codex: tr("Codex 命令行", "Codex CLI")
}
export function ToolPaths() {
  const host = useIDE((s) => s.host)
  const agent = document.documentElement.dataset.mode === "agent"
  const [selecting, select] = useState(false)
  const rows = Object.entries(host?.tools || {}).filter(([name]) => !["codex"].includes(name) && (agent || name !== "svn"))
  const pick = async (name: ToolName, reset = false) => {
    select(true)
    try {
      const tools = await invoke("tools", { name, reset })
      const current = get().host
      if (current) set({ host: { ...current, tools }, error: "" })
    } finally {
      select(false)
    }
  }
  return (
    <table className="tool-paths">
      <thead>
        <tr>
          <th>{tr("工具", "Tool")}</th>
          <th>{tr("可执行文件", "Executable")}</th>
          <th>{tr("设置", "Settings")}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([name, file]) => (
          <tr key={name} data-tool={name}>
            <td>{toolNames[name as ToolName]}</td>
            <td title={file}>{file || tr("未检测到", "Not found")}</td>
            <td style={{ whiteSpace: "nowrap" }}>
              <button disabled={selecting} onClick={() => safe(() => pick(name as ToolName))}>
                {tr("选择", "Browse...")}
              </button>{" "}
              <button disabled={selecting} onClick={() => safe(() => pick(name as ToolName, true))}>
                {tr("重查", "Rescan")}
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
const blueprintLabels: Record<Key, string> = english ? {
  mcu: "MCU",
  hardware: "Schematics and hardware",
  pins: "Pins",
  clock: "Clock",
  peripherals: "Peripherals",
  serial: "Communication and baud rate",
  sensors: "Sensor specifications",
  protocol: "Protocol and address map",
  memory: "Flash layout",
  limits: "Software constraints",
  reference: "Review notes"
} : fields

export function BlueprintForm({ embedded = false }: { embedded?: boolean }) {
  const t = target(get().p),
    token = get().p?.token
  const [bp, update] = useState<Blueprint>()
  const [stored, remember] = useState<Blueprint>()
  const [saved, notify] = useState(false)
  useEffect(() => {
    safe(async () => {
      const value = await invoke("getBlueprint", {}, token)
      if (get().p?.token === token) {
        update(value)
        remember(value)
      }
    })
  }, [token])
  function change(k: Key, patch: Partial<Fact>) {
    if (!bp) return
    notify(false)
    const row = { ...bp.facts[k], ...patch }
    if ("value" in patch || "source" in patch) {
      row.confirmed = false
      row.time = ""
    }
    update({ ...bp, facts: { ...bp.facts, [k]: row } })
  }
  const memory = flashText(t, true)
  return (
    <>
      {!embedded && <p>
        {get().p?.title}　{t?.label}　{t?.backend}　{t?.project}
      </p>}
      <div className="notice">
        {tr("每个目标单独保存蓝图。修改内容或来源后，请重新勾选确认。", "Each target has its own blueprint. Confirm any entry again after changing its value or source.")}
      </div>
      {bp && (
        <table className="blueprint">
          <thead>
            <tr>
              <th>{tr("项目", "Field")}</th>
              <th>{tr("内容", "Content")}</th>
              <th>{tr("来源", "Source")}</th>
              <th>{tr("确认", "Confirm")}</th>
              <th>{tr("更新时间", "Last updated")}</th>
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => {
              const row = bp.facts[k]
              const declared = k === "mcu" ? t?.device : k === "memory" ? memory : ""
              const conflict = declared && row.value.trim().toLowerCase() !== declared.toLowerCase()
              return (
                <tr key={k}>
                  <td>{blueprintLabels[k]}</td>
                  <td>
                    <input
                      aria-label={blueprintLabels[k] + tr("内容", " content")}
                      maxLength={2048}
                      value={row.value}
                      onChange={(e) => change(k, { value: e.target.value })}
                    />
                    {conflict && (
                      <div className="warn">
                        {tr("目标声明", "Target declares")} {declared}{" "}
                        <button onClick={() => change(k, { value: declared, source: t?.project || "" })}>
                          {tr("采用", "Use")}
                        </button>
                      </div>
                    )}
                  </td>
                  <td>
                    <input
                      aria-label={blueprintLabels[k] + tr("来源", " source")}
                      maxLength={1024}
                      value={row.source}
                      onChange={(e) => change(k, { source: e.target.value })}
                    />
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      disabled={!row.value.trim() || !row.source.trim()}
                      aria-label={tr("确认", "Confirm ") + blueprintLabels[k]}
                      checked={row.confirmed}
                      onChange={(e) => change(k, { confirmed: e.target.checked })}
                    />
                  </td>
                  <td>{row.time ? new Date(row.time).toLocaleString() : "—"}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      <Buttons
        ok={tr("保存到当前目标", "Save to Current Target")}
        disabled={!bp || !t || (embedded && bp === stored)}
        cancel={embedded ? () => {
          update(stored)
          notify(false)
          set({ error: "" })
        } : undefined}
        run={async () => {
          const value = await invoke("setBlueprint", bp!, token)
          if (!embedded) return modal()
          if (get().p?.token !== token) return
          remember(value)
          update((draft) => draft === bp ? value : draft)
          notify(true)
          set({ error: "" })
        }}
      >
        {embedded && <span role="status">{bp !== stored ? "更改尚未保存" : saved ? "已保存" : ""}</span>}
      </Buttons>
    </>
  )
}

export function Dialogs() {
  const s = useIDE(),
    p = s.p,
    t = target(p),
    m = s.modal
  if (s.confirm) {
    const c = s.confirm
    const cancel = () => set({ confirm: undefined })
    return (
      <Box title={c.title} cancel={cancel}>
        <p className="message">{c.message}</p>
        <Buttons
          ok={c.ok}
          cancel={cancel}
          run={() => {
            cancel()
            c.action()
          }}
        >
          {c.discard && (
            <button
              onClick={() => {
                cancel()
                c.discard?.()
              }}
            >
              {tr("放弃修改", "Discard Changes")}
            </button>
          )}
        </Buttons>
      </Box>
    )
  }
  if (!m) return null
  if (m === "tools")
    return (
      <Box title={tr("工具路径", "Tool Paths")} wide>
        <ToolPaths />
        <Buttons />
      </Box>
    )
  if (m === "appearance") return <Appearance />
  if (m === "blueprint")
    return (
      <Box title={tr("工程蓝图", "Project Blueprint")} wide>
        <BlueprintForm key={p?.token} />
      </Box>
    )
  if (m === "trace")
    return (
      <Box title={tr("RTU 离线报文分析", "Offline RTU Frame Analysis")} wide>
        <TraceReader />
        <Buttons />
      </Box>
    )
  if (m === "svd" && p && t)
    return (
      <Box title={tr("外设寄存器 · ", "Peripheral Registers · ") + t.device + "　" + t.label} wide>
        <SystemViewer key={p.token} p={p} t={t} />
        <Buttons />
      </Box>
    )
  if (m === "bench" || m === "simulation")
    return (
      <Box title={m === "bench" ? tr("实物仪表测试", "Hardware Test") : tr("模拟串口测试", "Serial Port Simulation")} wide>
        <BenchForm kind={m} key={m} />
      </Box>
    )
  if (m === "about")
    return (
      <Box title={tr("关于 AmbAI", "About AmbAI")}>
        <h2>AmbAI · Keil 驱动工作台</h2>
        <p>{s.host?.version}</p>
        <p>Keil µVision · AC5 · UVSOCK · Modbus RTU</p>
        <p className="message">{s.host?.data}</p>
        <Buttons />
      </Box>
    )
  return null
}
