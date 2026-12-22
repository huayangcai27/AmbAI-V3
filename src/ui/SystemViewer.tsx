import { english, tr } from "./language"
import { useEffect, useState } from "react"
import type { Project, Svd, Target } from "../shared/types"
import { invoke } from "./store"
import { accessName } from "../shared/registers"

// 保留解析器与调试器的原始判断，仅在界面翻译已知的权限和限制。
const svdMessages = new Map([
  ["只读", "Read-only"], ["只写", "Write-only"], ["读写", "Read/write"],
  ["仅写一次", "Write once"], ["可读，仅写一次", "Read/write once"],
  ["未声明", "Unspecified"], ["未知", "Unknown"],
  ["读取可能改变寄存器状态，已禁止读取", "Reading may change the register state. Read disabled."],
  ["只写或访问权限不明", "Write-only or unknown access"],
  ["位宽不明确或不支持", "Unknown or unsupported register width"],
  ["地址越界或未对齐", "Address out of range or misaligned"],
  ["含只写或访问权限不明的字段", "Contains write-only fields or fields with unknown access"],
  ["含未展开的位字段", "Contains unexpanded bit fields"],
  ["位字段定义不完整", "Incomplete bit field definition"],
  ["未展开外设数组或缺少基址的项", "Peripheral arrays and entries without a base address were omitted."],
  ["未展开寄存器簇", "Register clusters were not expanded."],
  ["未展开寄存器数组、单独继承或缺少偏移的项", "Register arrays, inherited registers and entries without an offset were omitted."],
  ["未展开字段继承和数组", "Inherited fields and field arrays were not expanded."],
  ["有越界位字段未显示", "Out-of-range bit fields were omitted."]
])
const svdLabel = (text: string) => english ? svdMessages.get(text) ?? text : text

// 只读设备描述查看器：展示 SVD 中的外设、寄存器、复位值与位字段，不访问调试目标。
export function SystemViewer({ p, t, local }: { p: Project; t: Target; local?: boolean }) {
  const packs = Array.from(new Set(p.targets.filter((x) => x.device === t.device && x.pack).map((x) => x.pack)))
  const options = [
    ...(local ? [{ value: "local", label: tr("本地 SDK · 仅离线浏览", "Local SDK · Offline only") }] : []),
    ...packs.map((pack) => ({
      value: "pack:" + pack,
      label: pack + (pack === t.pack ? tr(" · 本目标", " · This target") : tr(" · 同型号目标", " · Same device"))
    })),
    ...p.files
      .filter((f) => /\.svd$/i.test(f))
      .map((file) => ({ value: "file:" + file, label: file + tr(" · 工程文件", " · Project file") }))
  ]
  const [value, select] = useState(
    local ? "local" : t.pack ? "pack:" + t.pack : options.length === 1 ? options[0].value : ""
  )
  const [data, receive] = useState<Svd>(),
    [issue, error] = useState("")
  const [query, search] = useState(""),
    [peripheral, pick] = useState(""),
    [register, show] = useState("")
  useEffect(() => {
    let active = true
    receive(undefined)
    error("")
    search("")
    pick("")
    show("")
    if (value)
      invoke(
        "svd",
        value === "local"
          ? { local: true }
          : value.startsWith("file:")
            ? { file: value.slice(5) }
            : { pack: value.slice(5) },
        p.token
      )
        .then((r) => {
          if (active) receive(r)
        })
        .catch((e) => {
          if (active) error(String(e).split("Error: ").at(-1)!)
        })
    return () => {
      active = false
    }
  }, [value, p.token])
  const q = query.trim().toUpperCase()
  const list =
    data?.peripherals
      .map((x) => ({
        ...x,
        registers: x.name.toUpperCase().includes(q)
          ? x.registers
          : x.registers.filter((r) =>
              [r.name, r.address, ...r.fields.map((f) => f.name)].some((key) => key.toUpperCase().includes(q))
            )
      }))
      .filter((x) => x.registers.length) || []
  const active = list.find((n) => n.name === peripheral) || list[0]
  const reg = active?.registers.find((x) => x.name === register) || active?.registers[0]
  return (
    <div className="svd">
      <div className="actionrow">
        <select className="fill" aria-label={tr("设备描述", "Device description")} value={value} onChange={(e) => select(e.target.value)}>
          <option disabled value="">
            {tr("选择软件包或 SVD 文件", "Select a pack or SVD file")}
          </option>
          {options.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <input
          value={query}
          aria-label={tr("搜索寄存器", "Search registers")}
          onChange={(e) => {
            search(e.target.value)
            show("")
          }}
          placeholder={tr("外设、地址、寄存器或位字段", "Peripheral, address, register or field")}
        />
      </div>
      <p className={issue ? "bad" : "notice"}>
        {issue ||
          (data
            ? data.peripherals.length +
              tr(" 个外设　", " peripherals, ") +
              data.count +
              tr(" 个寄存器　·　仅展示设备描述文件中的复位值与位字段。", " registers · Read-only view of reset values and bit fields from the device description.")
            : value
              ? tr("正在读取…", "Loading…")
              : options.length
                ? tr("请选择当前芯片对应的设备描述。", "Select a description for the current device.")
                : tr("目标未提供可核对的设备包。可将 SVD 文件放入工程后刷新。", "No matching device pack. Add an SVD file to the project and refresh."))}
      </p>
      {(value.startsWith("file:") || value === "local") && (
        <p className="warn">{tr("此描述仅供离线浏览，请自行核对型号。", "Offline viewing only. Verify the device model.")}</p>
      )}
      {data && (
        <>
          <div className="svd-grid">
            <div className="scroll">
              {list.map((x) => (
                <button
                  className={x.name === active?.name ? "picked" : ""}
                  key={x.name}
                  title={x.description}
                  onClick={() => {
                    pick(x.name)
                    show("")
                  }}
                >
                  <span>{x.name}</span>
                  <code>{x.base}</code>
                </button>
              ))}
              {!list.length && <p>{tr("无匹配项", "No matches")}</p>}
            </div>
            <div className="scroll">
              {active?.registers.map((r) => (
                <button
                  className={r.name === reg?.name ? "picked" : ""}
                  key={r.name}
                  title={r.description}
                  onClick={() => show(r.name)}
                >
                  <span>{r.name}</span>
                  <code>{r.address}</code>
                </button>
              ))}
            </div>
            <div className="scroll">
              {reg && (
                <>
                  <b>
                    {active.name} · {reg.name}　{reg.address}
                  </b>
                  <p>
                    {reg.description}　{reg.size && reg.size + tr(" 位", " bits")}　{svdLabel(accessName(reg.access))}
                  </p>
                  <p>
                    {tr("复位值", "Reset value")}　<code>{reg.reset || tr("未声明", "Unspecified")}</code>
                    {reg.readAction && tr("　读取副作用 ", "　Read side effect: ") + svdLabel(reg.readAction)}
                  </p>
                  <table>
                    <thead>
                      <tr>
                        <th>{tr("位", "Bits")}</th>
                        <th>{tr("字段", "Field")}</th>
                        <th>{tr("访问", "Access")}</th>
                        <th>{tr("说明", "Description")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {reg.fields.map((f) => (
                        <tr key={f.name + f.low}>
                          <td>{f.high === f.low ? f.low : f.high + ":" + f.low}</td>
                          <td>{f.name}</td>
                          <td>{svdLabel(accessName(f.access))}</td>
                          <td>{f.description}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}
            </div>
          </div>
          {data.warnings.map((x) => (
            <div key={x} className="warn">
              {svdLabel(x)}
            </div>
          ))}
          <details>
            <summary>{data.name}　{tr("·　来源与摘要", "· Source and checksum")}</summary>
            <code>
              {data.file}
              <br />
              SHA-256　{data.digest}
            </code>
          </details>
        </>
      )}
    </div>
  )
}
