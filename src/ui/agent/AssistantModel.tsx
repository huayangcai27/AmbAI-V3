import { useId, useLayoutEffect, useRef, useState } from "react"
import type { AgentOptions } from "../../shared/agent"
import type { AgentCatalog } from "../../shared/agentCli"
import { rateText } from "../../shared/modelRates"
import { Glyph } from "./ComposerIcon"
import { usePersonal } from "./personal"
import { change, openAccount, useAgent } from "./session"
import "./assistant-model.css"

// 两处入口都将空值交给服务选模型，手选同名默认模型则固定该型号。
export function modelChoice(catalog: AgentCatalog | undefined, options: AgentOptions, model: string) {
  const active = catalog?.models.find(m => m.id === (model || catalog.defaultModel))
  return { ...options, model, effort: active?.efforts.includes(options.effort) ? options.effort : "" }
}

export function AssistantModel() {
  const catalog = useAgent(s => s.catalog)
  const options = useAgent(s => s.draft.options)
  const locked = useAgent(s => s.sending || s.opening || !!s.page)
  const scope = useAgent(s => s.key)
  const usage = usePersonal(s => s.value.usage)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const id = useId()
  const [opened, show] = useState<string>()
  const visible = opened === scope && !locked
  const login = catalog?.company && !catalog.models.length
  const label = login ? "选择模型" : options.model || "Auto"
  const fallback = catalog?.models.find(m => m.id === catalog.defaultModel)?.id

  useLayoutEffect(() => {
    if (locked || opened !== scope || login) show(undefined)
  }, [locked, opened, scope, login])

  useLayoutEffect(() => {
    const panel = menu.current, button = trigger.current
    if (!panel || !button || !visible) return
    const position = () => {
      const a = button.getBoundingClientRect()
      const above = a.top - 14, below = window.innerHeight - a.bottom - 14
      const up = below < 320 && above > below
      panel.style.maxHeight = Math.max(80, Math.min(380, up ? above : below)) + "px"
      panel.style.left = Math.max(8, Math.min(a.right, window.innerWidth - 8) - panel.offsetWidth) + "px"
      panel.style.top = (up ? a.top - panel.offsetHeight - 5 : a.bottom + 5) + "px"
    }
    const dismiss = (event: Event) => {
      if (!panel.contains(event.target as Node) && !button.contains(event.target as Node)) show(undefined)
    }
    panel.showPopover()
    position()
    const observer = new ResizeObserver(position)
    observer.observe(button)
    observer.observe(panel)
    window.addEventListener("resize", position)
    document.addEventListener("scroll", position, true)
    document.addEventListener("pointerdown", dismiss, true)
    document.addEventListener("focusin", dismiss, true)
    const selected = panel.querySelector<HTMLButtonElement>('[aria-checked=true]') || panel.querySelector("button")
    selected?.focus()
    return () => {
      observer.disconnect()
      window.removeEventListener("resize", position)
      document.removeEventListener("scroll", position, true)
      document.removeEventListener("pointerdown", dismiss, true)
      document.removeEventListener("focusin", dismiss, true)
      if (panel.matches(":popover-open")) panel.hidePopover()
    }
  }, [visible, scope])

  function close() {
    show(undefined)
    trigger.current?.focus({ preventScroll: true })
  }
  function select(model: string) {
    close()
    if (!locked && options.model !== model) change({ options: modelChoice(catalog, options, model) })
  }
  function reveal() {
    if (login) return openAccount(true)
    show(scope)
  }
  return <div className="assistant-model" onKeyDown={e => {
    if (!visible && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault()
      return reveal()
    }
    if (!visible || !menu.current) return
    if (e.key === "Escape") {
      e.stopPropagation()
      e.preventDefault()
      return close()
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return
    e.stopPropagation()
    e.preventDefault()
    const rows = Array.from(menu.current.querySelectorAll("button"))
    const i = rows.indexOf(document.activeElement as HTMLButtonElement)
    rows[e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 :
      (i + rows.length + (e.key === "ArrowDown" ? 1 : -1)) % rows.length]?.focus()
  }}>
    <button type="button" className="assistant-model-trigger" ref={trigger} disabled={locked || !catalog}
      aria-label={"任务模型 · " + label} aria-expanded={visible} aria-controls={visible ? id : undefined}
      aria-haspopup={login ? "dialog" : "menu"} onClick={visible ? close : reveal}
      title={login ? "登录并选择模型" : "下次发送使用 " + (options.model || "Auto · " + (fallback || "服务默认模型"))}>
      <span>{label}</span><Glyph icon="down" size={13}/>
    </button>
    {visible && <div id={id} ref={menu} popover="manual" className="assistant-model-menu" role="menu" aria-label="任务模型">
      <button type="button" role="menuitemradio" data-model="" aria-checked={!options.model}
        title={options.model ? "使用服务默认模型" : fallback ? "固定使用 " + fallback : "选择下方模型可关闭 Auto"}
        onClick={() => select(options.model ? "" : fallback || "")}>
        <Glyph icon="skill" size={15}/>Auto
        <span>{fallback}</span><i aria-hidden="true"/>
      </button>
      {!!catalog?.models.length && <small>{catalog.account?.external ? "个人 API" : catalog.account ? "内网模型" : "可用模型"}</small>}
      {catalog?.models.map(({ id: model }) => {
        const rate = usage && rateText(catalog.account?.rates, model)
        return <button type="button" key={model} data-model={model} role="menuitemradio" tabIndex={-1}
          aria-checked={options.model === model} title={rate ? model + "\n" + rate : model}
          onClick={() => select(model)}>
          <Glyph icon="layers" size={14}/><span>{model}</span>
          {options.model === model && <Glyph icon="check" size={15}/>}
        </button>
      })}
    </div>}
  </div>
}
