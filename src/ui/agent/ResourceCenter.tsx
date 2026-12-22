import { useEffect, useState } from "react"
import type { Result } from "../../shared/types"
import type { SharedResources } from "../../shared/sharedResources"
import { invoke } from "../store"
import { Glyph } from "./ComposerIcon"
import "./resource-center.css"

const sections = [
  ["library", "folder", "公共 SVN 资料", "芯片与器件手册、公共知识、产品系列及开发资源"],
  ["chips", "computer", "芯片与器件包", "器件型号、内核、存储容量与 PACK 版本"],
  ["packs", "folder", "SDK 与公共库", "厂商资源、CMSIS 与本机已解压的开发包"],
  ["templates", "file", "工程模板", "基础框架、FreeRTOS 与本地公司模板"],
  ["assets", "code", "公共代码资产", "通信、存储和通用组件"],
  ["extensions", "skill", "技能与 MCP", "本机技能和服务，按项目选择启用"]
] as const

type Section = (typeof sections)[number][0]
type Open = (id: string) => void
type Row = { resource?:string; local?:boolean; title: string; note: string; state?: string; detail?: string }
type Listing = { rows: Row[]; hint: string; warning?: string }

function fromInventory(section: "packs" | "templates" | "assets", data: SharedResources): Listing {
  const warning = data.incomplete ? "部分资源目录读取不完整，请检查本机安装目录和访问权限。" : undefined
  if (section === "packs") {
    return {
      rows: data.packs.map(p => ({title: p.family, note: p.vendor + "　" + p.descriptor, state: p.version})),
      hint: "按本机 CMSIS 目录列出带 .pdsc 的开发包。具体版本与依赖在对应项目内核对。",
      warning
    }
  }
  if (section === "templates") {
    const rows: Row[] = []
    if (data.templates.length) {
      rows.push({
        title: "AT32F423 基础框架",
        note: "AT32F423RCT7、AT32F423CCT7。支持单 APP、单 IAP 或双固件，空白 IAP 不含升级协议。",
        state: data.templates.join(" / ")
      }, {
        title: "新器件最小工程",
        note: "从符合启动与存储布局条件的 Cortex-M3 / M4 器件生成单 APP，时钟与外设需另行适配。",
        state: "需核对器件包"
      }, {
        title: "FreeRTOS 调度",
        note: "面向 Cortex-M4F，创建时核对内核频率和 CMSIS-FreeRTOS 10.3.1 源文件。",
        state: data.freeRTOS ? "已找到包说明" : "未发现对应包"
      })
    }
    return {rows, hint: "在新建工程中也可选择本地公司模板目录，逐项选取要引用的源码。", warning}
  }
  return {
    rows: data.assets.map(a => ({title: a.name, note: a.description})),
    hint: "新建时选择所需组件，生成后由项目独立维护。硬件接口需接入板级驱动。",
    warning
  }
}

async function load(section: Section, pick: boolean, row?:Row): Promise<Listing | null> {
  if (section==="library"){
    const data=await invoke("library",row?.resource ? {action:row.local?"export":"fetch",id:row.resource} :
      {action:pick?"sync":"list"})
    return {warning:data.warning,hint:data.revision ? "公共库 r"+data.revision+" · 文件按需缓存，更新目录后保留旧版本。" :
      "首次同步后，启动时自动刷新 20_AmbAI / Library 索引。只按需下载文件，不上传工程。",
      rows:data.files.map(item=>({resource:item.id,local:item.local,title:item.name,
        note:"r"+item.revision+" · "+Math.ceil(item.bytes/1024).toLocaleString()+" KiB",
        state:item.local?"本地已缓存":"仅索引"}))}
  }
  if (section === "chips") {
    const data = await invoke("deviceCatalog", {pick})
    if (!data) return null
    return {
      hint: "按器件描述列出候选型号。新建时需再选定器件并验证构建。",
      warning: data.unreadable.length ? "未能读取　" + data.unreadable.join("、") : undefined,
      rows: data.devices.map(d => ({
        title: d.chip,
        note: [d.core || "内核未知", d.fp && "FPU", d.flash && "Flash " + d.flash / 1024 + " KiB",
          d.ram && "RAM " + d.ram / 1024 + " KiB", d.pack].filter(Boolean).join("　"),
        state: /^AT32F423[RC]CT7$/.test(d.chip) ? "基础框架" : d.supported ? "单 APP 候选" : "仅供查阅",
        detail: [d.startup.length && "包内启动文件　" + d.startup.join("、"),
          d.examples.length && "包内示例　" + d.examples.join("、")].filter(Boolean).join("\n")
      }))
    }
  }
  if (section === "extensions") {
    const data: Result<"agentLocalExtensions"> = await invoke("agentLocalExtensions", {})
    return {
      hint: "仅读取本机清单。请在项目的「项目知识」中查看专属扩展和启用设置。",
      warning: data.warning,
      rows: (["skills", "mcp"] as const).flatMap(kind => data[kind].map(item => ({
        title: item.name,
        note: item.description,
        state: kind === "skills" ? "技能" : "MCP"
      })))
    }
  }
  return fromInventory(section, await invoke("sharedResources", {}))
}

export function ResourceCenter({open}: {open: Open}) {
  const [section, select] = useState<Section>()
  const [listing, show] = useState<Listing>()
  const [query, filter] = useState("")
  const [busy, wait] = useState(false)
  const [error, fail] = useState("")
  const [limit, more] = useState(40)
  async function read(id: Section, pick = false, row?:Row) {
    if (busy) return
    if (section !== id) {
      show(undefined)
      filter("")
      more(40)
    }
    select(id)
    wait(true)
    fail("")
    try {
      const result = await load(id, pick, row)
      if (result) {
        show(result)
        if (pick) filter("")
        more(40)
      }
    } catch (e) {
      show(undefined)
      fail((e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': Error: /, ""))
    } finally {
      wait(false)
    }
  }
  useEffect(()=>{
    const source=sessionStorage.getItem("mb.library")
    if(!source)return
    sessionStorage.removeItem("mb.library")
    void read("library").then(()=>filter(source))
  },[])
  const needle = query.trim().toLowerCase()
  const rows = listing?.rows.filter(row =>
    !needle || [row.title, row.note, row.state, row.detail].join(" ").toLowerCase().includes(needle)
  ) || []
  return <div className="rc-page" data-resource-center="">
    <div className="rc-heading">
      <span className="rc-mark"><svg width="31" height="31" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 4H7V20H3Z M10 4H14V20H10Z M16 5L19 4L23 19L20 20Z"/>
      </svg></span>
      <div><h1>资源中心</h1><p>各项目可复用的本机资源。具体版本和启用状态在项目内配置。</p></div>
    </div>
    {sections.map(([id, icon, title, note]) => {
      const active = id === section
      return <section key={id}>
        <button className="rc-group" aria-expanded={active} data-resource-group={id}
          disabled={busy} onClick={() => active ? select(undefined) : void read(id)}>
          <span className="rc-mark"><Glyph icon={icon} size={19}/></span>
          <span className="rc-label"><b>{title}</b><span>{note}</span></span>
          <span className="rc-action">{active ? "收起" : "查看"}</span>
        </button>
        {active && <div className="rc-detail">
          <div className="rc-controls">
            <input type="search" aria-label={"搜索" + title} placeholder={"搜索" + title} value={query}
              onChange={e => {filter(e.target.value); more(40)}}/>
            <button disabled={busy} onClick={() => void read(id)}>重新读取</button>
            {id === "library" && <button disabled={busy} onClick={()=>void read(id,true)}>同步目录</button>}
            {id === "chips" && <button disabled={busy} onClick={() => void read(id, true)}>选择 .pdsc</button>}
            {id === "packs" && <button onClick={() => open("settings")}>工具路径</button>}
            {["chips", "templates", "assets"].includes(id) && <button onClick={() => open("wizard")}>
              <Glyph icon="add"/>新建工程
            </button>}
          </div>
          {busy ? <p role="status">正在读取本机资源…</p> : error ? <p role="alert">{error}</p> : listing && <>
            <p>{listing.hint}</p>
            {listing.warning && <p role="alert">{listing.warning}</p>}
            <p role="status">{rows.length ? "共 " + rows.length + " 项" : query ? "没有匹配项" : "本机未发现可列出的资源"}</p>
            {!!rows.length && <div className="rc-list scroll">
              {rows.slice(0, limit).map((row, i) => <article key={i}>
                <div><b>{row.title}</b>{row.state && <span>{row.state}</span>}</div>
                <p>{row.note}</p>
                {row.resource && <button disabled={busy} onClick={()=>void read(id,false,row)}>
                  {row.local?"核对并另存":"缓存此版本"}</button>}
                {row.detail && <details><summary>包内资料</summary><p>{row.detail}</p></details>}
              </article>)}
              {rows.length > limit && <button onClick={() => more(limit + 40)}>显示更多</button>}
            </div>}
          </>}
        </div>}
      </section>
    })}
  </div>
}
