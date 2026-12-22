import { english, replayProduct, replayText, tr } from "./language"
import { productCode, productPlan, compareReplays } from "../shared/productReplay"
import { useEffect, useState } from "react"
import { faults as faultLabels, type Bench, type BenchStep, type SavedPlan, type Report, type Check } from "../shared/types"
import { useIDE, get, set, target, show, invoke, modal, records, safe, replay, replayBusy, env } from "./store"
import { Button } from "./components/Button"
import { CheckTable } from "./components/CheckTable"
import { Icon } from "./Icon"

type Kind = "bench" | "simulation"
const faults: Record<keyof typeof faultLabels, string> = english ? {
  normal: "No fault",
  timeout: "Timeout",
  crc: "CRC error",
  exception: "Exception response",
  wrongUnit: "Wrong unit ID",
  disconnect: "Disconnected",
  short: "Incomplete frame",
  stale: "Stale receive data",
  partial: "Incomplete request",
  split: "Split response"
} : faultLabels
const names = { simulation: tr("模拟串口", "Serial simulation"), bench: tr("实物仪表", "Bench"), replay: tr("通用协议模型", "Protocol model") }
const reportName = (r: Report) => {
  const code = replayProduct(r)
  return code ? code + tr(" 产品回归", " firmware regression") : names[r.type]
}
const labels = { pass: tr("通过", "Passed"), fail: tr("失败", "Failed"), cancelled: tr("已取消", "Canceled"), blocked: tr("受阻", "Blocked"), observed: tr("仅观察", "Observe only") }
const resultOf = (r: Report) => replayProduct(r) ? replayText(r) : labels[r.status || (r.passed ? "pass" : "fail")]
// 报告保留原始证据。只翻译服务生成的固定标记，不处理用户填写的设备和规程。
const reportLabels = new Map([
  ["单寄存器读取", "Read a single register"], ["连续四个预留字", "Four consecutive reserved words"],
  ["CRC 错误丢弃", "Discard invalid CRC"], ["分段到达", "Split frame"],
  ["连续两帧", "Two consecutive frames"], ["其他站号", "Other unit ID"],
  ["半帧超时后恢复", "Recover after a partial frame timeout"], ["错误帧后恢复", "Recover after an invalid frame"],
  ["反例 · 故意将预期值设为 1", "Negative test · Expected value deliberately set to 1"],
  ["无应答", "No response"], ["仅观察", "Observe only"], ["超时", "Timeout"],
  ["AMB300M 预留区", "AMB300M reserved area"], ["Modbus RTU 03 软件模型", "Modbus RTU 03 software model"],
  ["未连接设备", "No device connected"], ["已运行 BSP 主机 CRC", "BSP host CRC test executed"],
  ["软件模拟，未连接设备", "Simulation, no device connected"], ["板上固件未核验", "Board firmware not verified"],
  ["软件模拟", "Simulation"], ["实物测试", "Bench test"], ["前序用例失败", "Previous case failed"],
  ["任务受阻", "Task blocked"], ["取消后停止", "Stopped after cancellation"],
  ["已停止后续请求", "Remaining requests stopped"], ["已取消，未开始收发", "Canceled before transmission"],
  ["存在未消费数据，停止以免误配响应", "Stopped to avoid mismatching pending data"],
  ["正在发送", "Sending"], ["请求未完整发出", "Incomplete request"], ["等待响应", "Waiting for response"],
  ["已收到部分响应", "Partial response received"], ["响应超过截止时间", "Response deadline exceeded"],
  ["帧不完整", "Incomplete frame"], ["CRC 校验错误", "CRC error"], ["站号错误", "Wrong unit ID"],
  ["功能码或字节数不正确", "Incorrect function or byte count"], ["超出容差", "Out of tolerance"]
])
function reportText(text: string) {
  if (!english) return text
  return text.split(" · ").map((part) => reportLabels.get(part) ?? part
    .replace(/^站号 (\d+)$/, "Unit ID $1")
    .replace(/^异常响应 (\d+)$/, "Exception response $1")
  ).join(" · ")
}
const caseName = (r: Check) =>
  english && r.step && r.attempt ? `Case ${r.step} · Attempt ${r.attempt}` : r.name
const word = (n: number) => "0x" + n.toString(16).padStart(4, "0").toUpperCase()
const initialStep: BenchStep = {
  address: 0x501a,
  expected: 0,
  times: 1,
  tolerance: 0,
  timeout: 500,
  observe: false
}
function initial(kind: Kind): Bench {
  const sim = kind === "simulation"
  return {
    port: sim ? "SIM-RTU" : "",
    unit: 1,
    baud: 9600,
    device: sim ? tr("内存从站 1", "In-memory device 1") : "",
    procedure: sim ? tr("只读寄存器 v1", "Read-only registers v1") : "",
    firmware: "",
    ...initialStep,
    additional: sim
      ? [
          { ...initialStep, address: 0x501b, expected: 1234 },
          { ...initialStep, address: 0x501c, expected: 65535 }
        ]
      : [],
    ...(sim ? { injection: { fault: "normal" as const, at: 1, delayMs: 30 } } : {})
  }
}
const numberOk = (x: number, low: number, high: number) => Number.isInteger(x) && x >= low && x <= high
const stepOK = (s: BenchStep) =>
  numberOk(s.address, 0, 65535) &&
  numberOk(s.expected, 0, 65535) &&
  numberOk(s.timeout, 50, 5000) &&
  numberOk(s.tolerance ?? 0, 0, 65535) &&
  numberOk(s.times, 1, 100)
function stepsOf(v: Bench) {
  const { address, tolerance, timeout, expected, times, observe } = v
  return [{ address, tolerance, timeout, expected, times, observe }, ...(v.additional || [])]
}
async function run(kind: Kind, parameters: Bench, onResults?: () => void) {
  if (get().busy || get().debug) throw Error(tr("请先停止当前任务或调试", "Stop the current task or debug session first."))
  const token = get().p?.token
  const total = stepsOf(parameters).reduce((n, r) => n + r.times, 0)
  modal()
  if (onResults) onResults()
  else show("tests")
  env.dock?.getPanel?.("tests")?.api.setSize({ height: Math.min(370, Math.round(innerHeight * 0.42)) })
  set({ busy: names[kind] + tr("测试", " test"), progress: { kind, total, rows: [] } })
  try {
    const r = await invoke(kind, parameters, token)
    if (get().p?.token !== token) return
    await records()
    if (get().p?.token === token)
      set({ status: names[kind] + " · " + resultOf(r), error: !r.cases.length && !r.passed ? reportText(r.scope) : "" })
  } finally {
    if (get().p?.token === token) set({ busy: "", progress: undefined })
  }
}

export function BenchForm({ kind, onBack }: { kind: Kind; onBack?: () => void }) {
  const sim = kind === "simulation"
  const busy = useIDE((s) => !!s.busy || !!s.debug)
  const [v, change] = useState<Bench>(() => initial(kind))
  const [plans, list] = useState<SavedPlan[]>()
  const [ports, portList] = useState<{ name: string; label: string }[]>()
  const [selected, select] = useState("")
  const [saving, save] = useState(false)
  const [saved, notice] = useState("")
  const rows = stepsOf(v)
  const count = rows.reduce((n, r) => n + r.times, 0)
  const inject = v.injection
  const invalid =
    !v.procedure.trim() || !v.device.trim()
      ? tr("请填写仪表和规程信息", "Enter the instrument and procedure details.")
      : !sim && !ports?.some((p) => p.name === v.port)
        ? tr("请选择可用串口，连接前还需确认", "Select an available port. Confirmation is required before connecting.")
        : !numberOk(v.unit, 1, 247)
          ? tr("站号范围为 1–247", "Unit ID must be between 1 and 247.")
          : rows.some((r) => !stepOK(r))
            ? tr("地址、预期及容差为 0–65535，次数为 1–100，超时为 50–5000 毫秒", "Address, expected value and tolerance: 0–65535. Repeats: 1–100. Timeout: 50–5000 ms.")
            : count > 100
              ? tr("单次计划最多 100 次请求", "A plan can contain up to 100 requests.")
              : inject && (!numberOk(inject.at, 1, count) || !numberOk(inject.delayMs, 0, 5000))
                ? tr("注入序号须在计划内，响应延时为 0–5000 毫秒", "Choose a request in this plan and a response delay of 0–5000 ms.")
                : ""
  const update = (patch: Partial<Bench>) => {
    change({ ...v, ...patch })
    select("")
    notice("")
  }
  const setRows = (items: BenchStep[]) =>
    update({
      ...items[0],
      additional: items.slice(1),
      ...(inject?.fault === "normal" ? { injection: { ...inject, at: 1 } } : {})
    })
  const edit = (i: number, patch: Partial<BenchStep>) =>
    setRows(rows.map((r, j) => (i === j ? { ...r, ...patch } : r)))
  useEffect(() => {
    safe(async () => list(await invoke("plans", { kind })))
    if (!sim) safe(async () => portList(await invoke("ports", {})))
  }, [kind])
  const store = async () => {
    save(true)
    try {
      const next = await invoke("savePlan", { kind, parameters: v })
      list(next)
      const entry = next.find((x) => !plans?.some((y) => x.hash === y.hash))
      if (entry) select(entry.hash)
      notice(entry ? tr("计划已保存 · ", "Plan saved · ") + entry.hash.slice(0, 8) : tr("此版本已保存", "This version is already saved."))
    } finally {
      save(false)
    }
  }
  return (
    <div className="bench-form" aria-busy={!plans || (!sim && !ports)}>
      <div className="bench-scope">
        {!onBack && <b>
          {get().p?.title}　{target(get().p)?.label} · {target(get().p)?.backend}
        </b>}
        <span>{sim ? tr("内存端口 SIM-RTU · 不访问 COM 口", "In-memory port SIM-RTU · No COM port access") : tr("实物通道 · 仅在核对后连接", "Physical port · Connect only after verification")}</span>
      </div>
      <div className="bench-head">
        <label>
          {tr("测试计划", "Test plan")}
          <select
            aria-label={tr("测试计划", "Test plan")}
            disabled={!plans}
            value={selected}
            onChange={(e) => {
              const key = e.target.value
              const saved = plans?.find((r) => r.hash === key)
              change(saved?.parameters || initial(kind))
              select(key)
              notice("")
            }}
          >
            <option value="">{tr("当前草稿", "Current draft")}</option>
            {plans?.map((x) => (
              <option key={x.hash} value={x.hash}>
                {x.parameters.procedure} · {x.hash.slice(0, 8)} · {new Date(x.saved).toLocaleString()}
              </option>
            ))}
          </select>
        </label>
        <label>
          {tr("规程与版本", "Procedure and version")}
          <input value={v.procedure} maxLength={160} onChange={(e) => update({ procedure: e.target.value })} />
        </label>
        <label>
          {sim ? tr("模拟设备", "Simulated device") : tr("仪表型号与编号", "Model and serial number")}
          <input
            readOnly={sim}
            value={v.device}
            maxLength={160}
            onChange={(e) => update({ device: e.target.value })}
          />
        </label>
        {!sim && (
          <label>
            {tr("板上固件标识", "Board firmware ID")}
            <input
              value={v.firmware}
              maxLength={160}
              placeholder={tr("可留空，未独立核验", "Optional, not verified")}
              onChange={(e) => update({ firmware: e.target.value })}
            />
          </label>
        )}
        {!sim && (
          <label>
            {tr("串口", "Serial port")}
            <select aria-label={tr("串口", "Serial port")} disabled={!ports} value={v.port} onChange={(e) => update({ port: e.target.value })}>
              <option value="">{tr("选择设备…", "Select device…")}</option>
              {ports?.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name} · {p.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {tr("波特率 · 8N1", "Baud rate · 8N1")}
          <select value={v.baud} onChange={(e) => update({ baud: +e.target.value })}>
            {[1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <label>
          {tr("站号", "Unit ID")}
          <input
            type="number"
            value={Number.isNaN(v.unit) ? "" : v.unit}
            min={1}
            max={247}
            onChange={(e) => update({ unit: e.target.valueAsNumber })}
          />
        </label>
      </div>
      {inject && (
        <div className="bench-head">
          <label>
            {tr("模拟条件", "Simulation")}
            <select
              aria-label={tr("模拟条件", "Simulation")}
              value={inject.fault}
              onChange={(e) =>
                update({ injection: { ...inject, fault: e.target.value as keyof typeof faults, at: 1 } })
              }
            >
              {Object.entries(faults).map(([k, name]) => (
                <option key={k} value={k}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            {tr("第几次请求注入", "Inject at request")}
            <input
              type="number"
              min={1}
              max={count}
              disabled={inject.fault === "normal"}
              value={Number.isNaN(inject.at) ? "" : inject.at}
              onChange={(e) => update({ injection: { ...inject, at: e.target.valueAsNumber } })}
            />
          </label>
          <label>
            {tr("响应延时（毫秒）", "Response delay (ms)")}
            <input
              type="number"
              min={0}
              max={5000}
              value={Number.isNaN(inject.delayMs) ? "" : inject.delayMs}
              onChange={(e) => update({ injection: { ...inject, delayMs: e.target.valueAsNumber } })}
            />
          </label>
        </div>
      )}
      {sim ? (
        <p>
          {tr("从站 1 固定返回　0x501A ＝ 0　　0x501B ＝ 1234　　0x501C ＝ 65535　　0x501D ＝ 42。其他地址返回异常。", "Unit 1 returns 0x501A = 0, 0x501B = 1234, 0x501C = 65535 and 0x501D = 42. All other addresses return an exception.")}
        </p>
      ) : (
        <p>{tr("仅用功能码 03 读取保持寄存器。请按产品规程核对板卡、仪表和运行状态，确保当前没有断点暂停。", "Only function 03 (Read Holding Registers) is used. Check the board, instrument and operating state per the product procedure. Make sure execution is not paused at a breakpoint.")}</p>
      )}
      <div className="bench-grid scroll">
        <table>
          <thead>
            <tr>
              <th>{tr("用例", "Case")}</th>
              <th>{tr("地址（十进制）", "Address (decimal)")}</th>
              <th>{tr("预期值", "Expected")}</th>
              <th>{tr("容差 ±", "Tolerance ±")}</th>
              <th>{tr("次数", "Repeats")}</th>
              <th>{tr("超时（毫秒）", "Timeout (ms)")}</th>
              <th>{tr("仅观察", "Observe only")}</th>
              <th>{tr("操作", "Action")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i}>
                <td>{i + 1}</td>
                {(["address", "expected", "tolerance", "times", "timeout"] as const).map((k, j) => (
                  <td key={k}>
                    <input
                      type="number"
                      aria-label={[tr("地址", "Address"), tr("预期值", "Expected"), tr("容差", "Tolerance"), tr("次数", "Repeats"), tr("超时", "Timeout")][j] + " " + (i + 1)}
                      disabled={row.observe && (k === "expected" || k === "tolerance")}
                      min={k === "timeout" ? 50 : k === "times" ? 1 : 0}
                      max={k === "timeout" ? 5000 : k === "times" ? 100 : 65535}
                      value={Number.isNaN(row[k]) ? "" : (row[k] ?? 0)}
                      onChange={(e) => edit(i, { [k]: e.target.valueAsNumber })}
                    />
                    {j === 0 && <code>{numberOk(row.address, 0, 65535) ? word(row.address) : "—"}</code>}
                  </td>
                ))}
                <td>
                  <input
                    type="checkbox"
                    aria-label={tr("仅观察 ", "Observe only ") + (i + 1)}
                    checked={!!row.observe}
                    onChange={(e) =>
                      edit(i, {
                        observe: e.target.checked,
                        ...(e.target.checked ? { expected: 0, tolerance: 0 } : {})
                      })
                    }
                  />
                </td>
                <td>
                  <button disabled={rows.length === 1} onClick={() => setRows(rows.filter((_, j) => i !== j))}>
                    {tr("移除", "Remove")}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="bench-bottom">
        <button disabled={rows.length >= 100} onClick={() => setRows([...rows, { ...initialStep }])}>
          {tr("添加用例", "Add case")}
        </button>
        <span className={invalid ? "bad" : ""}>
          {invalid || tr(
            `${rows.length} 个用例，共 ${count} 次请求。首次异常即停止并释放端口。`,
            `Cases: ${rows.length} · Requests: ${count}. Stop and release the port on the first error.`
          )}{" "}
        </span>
        <span className="good" role="status">
          {saved}
        </span>
      </div>
      <div className="buttons">
        <button disabled={busy || !!invalid || saving || !plans} onClick={() => safe(store)}>
          {tr("保存计划", "Save plan")}
        </button>
        <Button variant="primary" disabled={busy || !!invalid || saving} onClick={() => safe(() => run(kind, v, onBack))}>
          {sim ? tr("开始模拟", "Start simulation") : tr("核对设备…", "Verify device…")}
        </Button>
        <button onClick={onBack || (() => modal())}>{onBack ? "返回测试" : tr("取消", "Cancel")}</button>
      </div>
    </div>
  )
}

function ReplayComparison({item,history}:{item:Report;history:Report[]}) {
  const [selected,pick]=useState("")
  const choices=history.filter(r=>compareReplays(item,r))
  const prior=choices.find(r=>r.id===selected)
  const comparison=prior && compareReplays(item,prior)
  const explain=(c?:Check)=>!c ? tr("无对应项","No match") : c.interrupted ? tr("中断","Interrupted") :
    (c.observed?tr("仅观察","Observed"):c.ok?tr("通过","Passed"):tr("失败","Failed"))+" · "+reportText(c.actual)
  return <>
    {item.productReplay && item.plan!==productPlan(item.productReplay.code) &&
      <p className="warn">{tr("此记录使用旧判据，请重新回放。","This record uses an earlier test plan. Run the replay again.")}</p>}
    {!!choices.length && <details className="skipped">
      <summary>{tr("与历史回放对比","Compare replay history")}</summary>
      <select aria-label={tr("对照记录","Baseline")} value={prior?.id||""} onChange={e=>pick(e.target.value)}>
        <option value="">{tr("选择对照记录","Select a baseline")}</option>
        {choices.map(r=><option key={r.id} value={r.id}>{new Date(r.time).toLocaleString()} · {resultOf(r)} · {r.id.slice(0,8)}</option>)}
      </select>
      {comparison && <>
        <p>{comparison.policy && <strong>{tr("判据已变，仅供对照。","Test plan changed. Reference only.")}　</strong>}
          APP {comparison.app?tr("镜像不同","changed"):tr("镜像相同","identical")}　IAP {comparison.iap?tr("镜像不同","changed"):tr("镜像相同","identical")}
          　{tr("结果差异","Differences")} {comparison.diff.length}</p>
        {!!comparison.diff.length && <table>
          <thead><tr><th>{tr("用例","Case")}</th><th>{tr("对照记录","Baseline")}</th><th>{tr("当前记录","Current")}</th></tr></thead>
          <tbody>{comparison.diff.map(({next,old},i)=><tr key={i}><td>{caseName((next||old)!)}</td>
            <td>{explain(old)}</td><td>{explain(next)}</td></tr>)}</tbody>
        </table>}
      </>}
    </details>}
  </>
}

function CaseTable({ rows, prior }: { rows: Check[]; prior?: Report }) {
  const simulated = rows.some((r) => r.simulatedMs !== undefined)
  return (
    <table className="case-table">
      <thead>
        <tr>
          <th>{tr("用例", "Case")}</th>
          <th>{tr("寄存器", "Register")}</th>
          <th>{tr("预期 ± 容差", "Expected ± tolerance")}</th>
          {prior && <th>{tr("上次结果", "Previous")}</th>}
          <th>{tr("本次结果", "Current")}</th>
          <th>{tr("判定", "Result")}</th>
          {simulated && <th title={tr("按模拟等待时间判断是否超时", "Timeout is based on the simulated delay.")}>{tr("模拟等待（毫秒）", "Sim. delay (ms)")}</th>}
          <th>{tr("实际耗时（毫秒）", "Elapsed (ms)")}</th>
          <th>{tr("收发记录", "Traffic")}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => {
          const old = prior?.cases[i]
          return (
            <tr key={i}>
              <td>{caseName(r)}</td>
              <td>
                <code>{r.input}</code>
              </td>
              <td>{reportText(r.expected)}</td>
              {prior && <td className={old && !old.ok ? "bad" : ""}>{old?.actual ? reportText(old.actual) : tr("未执行", "Not run")}</td>}
              <td>{reportText(r.actual)}</td>
              <td className={!r.ok ? "bad" : r.observed ? "warn" : "good"}>
                {r.interrupted ? tr("中断", "Interrupted") : !r.ok ? tr("失败", "Failed") : r.observed ? tr("仅观察", "Observe only") : tr("通过", "Passed")}
              </td>
              {simulated && <td>{r.simulatedMs ?? "—"}</td>}
              <td>{r.elapsedMs ?? "—"}</td>
              <td>
                <details>
                  <summary>{r.startedAt ? new Date(r.startedAt).toLocaleTimeString() : tr("报文", "Frames")}</summary>
                  <div>
                    {tr("发送", "TX")}　<code>{r.tx || (r.interrupted ? tr("未确认", "Unconfirmed") : tr("未发出", "Not sent"))}</code>　{r.startedAt}
                  </div>
                  <div>
                    {tr("接收", "RX")}　<code>{r.rx || (r.interrupted ? tr("无接收记录", "No receive log") : tr("未收到", "No response"))}</code>　{r.receivedAt}
                  </div>
                </details>
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}
export function Tests({ view = "tests", open }: { view?: "tests" | "reports" | "replay"; open?: (id: string) => void }) {
  const s = useIDE()
  const code = s.p && productCode(s.p)
  const replaying = s.busy === replayBusy
  const lastStep = replaying && code ? s.log.trimEnd().split("\n").at(-1) : undefined
  const history = view === "replay" ? s.records.reports.filter((r) => r.type === "replay") : s.records.reports
  const busy = !!s.busy || !!s.debug
  const [id, pick] = useState("")
  const [prior, compare] = useState<Report>()
  const item = history.find((r) => r.id === id) || history[0]
  const pair = item?.productReplay
  const itemCode = item && replayProduct(item)
  const otherPlan = code && item?.type === "replay" && itemCode !== code
  const passed = item?.cases.filter(c => c.ok && !c.observed && !c.interrupted).length
  const firstFailure = itemCode && item?.cases.find(c => !c.ok && !c.interrupted)
  useEffect(() => pick(""), [history[0]?.id])
  useEffect(() => {
    compare(undefined)
    const id = item?.retestOf
    let current = true
    if (id)
      safe(async () => {
        const r = await invoke("report", { id })
        if (current) compare(r)
      })
    return () => {
      current = false
    }
  }, [item?.id])
  const args = item?.parameters && "port" in item.parameters ? item.parameters : undefined
  const retry = (normal = false) => {
    if (!args || !item || item.type === "replay") return
    const diff =
      normal && args.injection ? { injection: { ...args.injection, at: 1, fault: "normal" as const } } : {}
    const kind = item.type
    safe(() => run(kind, { ...args, ...diff, retestOf: item.id }, open ? () => open("tests") : undefined))
  }
  const navigate = (kind: Kind | "trace") => open ? open(kind) : modal(kind)
  const live = s.progress
  const old = prior?.id === item?.retestOf ? prior : undefined
  return (
    <div className="column pane tests-pane">
      <div className="actionrow">
        {view !== "reports" && <>
          <button className="primary" disabled={busy} onClick={() => safe(() => replay())}>
            <Icon id="run" />
            {tr("软件回归", "Software regression")}
          </button>
          {!code && <button disabled={busy} title={tr("故意加入失败用例，会使最新回归状态变为失败", "Intentionally fail a test. This marks the latest regression as failed.")}
            onClick={() => safe(() => replay(true))}>
            {tr("失败示例", "Failure example")}
          </button>}
        </>}
        {view === "tests" && <>
          <button disabled={busy} onClick={() => navigate("simulation")}>
            {tr("模拟串口…", "Simulate serial…")}
          </button>
          <button disabled={busy} onClick={() => navigate("bench")}>
            {tr("实物仪表…", "Bench test…")}
          </button>
          <button disabled={busy} onClick={() => navigate("trace")}>
            {tr("报文分析…", "Analyze frames…")}
          </button>
        </>}
        {view === "reports" && open && <button onClick={() => open("tests")}>前往测试</button>}
        {(live || replaying) &&
          <button onClick={() => safe(() => invoke("cancel", {}))}>{tr("停止", "Stop")}</button>}
        <button disabled={busy} onClick={() => safe(records)}>{tr("刷新", "Refresh")}</button>
        <select
          aria-label={tr("测试历史", "Test history")}
          disabled={!!live || replaying || !history.length}
          value={item?.id || ""}
          onChange={(e) => pick(e.target.value)}
        >
          {!history.length && <option value="">{tr("暂无测试记录", "No test records")}</option>}
          {history.map((r) => (
            <option key={r.id} value={r.id}>
              {new Date(r.time).toLocaleString()} · {reportName(r)} · {resultOf(r)} · {r.id.slice(0, 6)}
            </option>
          ))}
        </select>
        {args && (
          <button disabled={busy} onClick={() => retry()}>
            {tr("按原计划重测", "Retest")}
          </button>
        )}
        {args?.injection && args.injection.fault !== "normal" && (
          <button disabled={busy} onClick={() => retry(true)}>
            {tr("移除故障重测", "Retest without fault")}
          </button>
        )}
        <button onClick={() => safe(() => invoke("folder", { kind: "reports" }))}>{tr("报告目录", "Reports folder")}</button>
      </div>
      <div className="fill scroll">
        {replaying ? (
          <p role="status" className="notice">{s.busy} · {code ? code + " APP + IAP" : names.replay}…
            {lastStep?.startsWith(code + " · ") && <span>　{lastStep}</span>}
          </p>
        ) : live ? (
          <>
            <div className="notice" role="status">
              <b>
                {names[live.kind]} {tr("· 已完成", "· Completed")} {live.rows.length} / {live.total}
              </b>
              <progress max={live.total} value={live.rows.length} />
              {live.pending && (
                <span>
                  {caseName(live.pending)}　{live.pending.input}　{reportText(live.pending.actual)}
                </span>
              )}
            </div>
            <CaseTable rows={live.rows} />
          </>
        ) : item ? (
          <>
            <div className="notice">
              {item.type === "replay" && <span title={item.plan + "\n" + item.scope}>{reportName(item)}{pair && " · " + pair.chain}　</span>}
              <b className={otherPlan || item.status === "observed" || item.status === "blocked" || item.status === "cancelled" ? "warn" : item.passed ? "good" : "bad"}>
                {resultOf(item)}　{tr("已执行", "Executed")} {item.cases.length} / {item.cases.length + (item.notRun || 0)}
                {pair && tr(`　通过 ${passed} 项`, `　${passed} passed`)}
              </b>
              {item.notRun ? tr(`　未执行 ${item.notRun} 项`, `　Skipped ${item.notRun}`) : ""}
              {"　"}
              {pair ? tr("指令级软件回放，未连接实物", "Firmware emulation, no device connected") :
                <>{reportText(item.scope)}　{!itemCode && (args?.procedure || item.plan)}</>}
              {item.planHash && <span title={item.planHash}>　{tr("计划", "Plan")} {item.planHash.slice(0, 8)}</span>}
              {args?.injection && <span>　{tr("模拟条件 ·", "Simulation ·")} {faults[args.injection.fault]}</span>}
              {!itemCode && item.buildId && <span title={item.firmwareHash}>　{tr("构建", "Build")} {item.buildId.slice(0, 8)}</span>}
              {otherPlan && (
                <div className="warn">{tr("此历史报告未验证当前产品，请重新运行软件回归。", "This historical report does not cover the current product. Run software regression again.")}</div>
              )}
              {pair && (
                <div>
                  {(["app", "iap"] as const).map(role => (
                    <span key={role} title={pair[role].target + "\n" + pair[role].buildId + "\n" + pair[role].hash}>
                      {role.toUpperCase()} {tr("构建", "build")} <code>{pair[role].buildId.slice(0, 8)}</code>{"　　"}
                    </span>
                  ))}
                  {item.source && <span title={item.source}>{tr("源码", "Source")} <code>{item.source.slice(0, 8)}</code></span>}
                </div>
              )}
              {firstFailure && <div className="bad">
                {tr("首个失败用例", "First failed case")} · {firstFailure.name}{"　"}
                {tr("预期", "Expected")} {reportText(firstFailure.expected)}　{tr("实际", "Actual")} {reportText(firstFailure.actual)}
              </div>}
              {item.replayId && <span title={item.replayId}>　{tr("软件回归", "Software regression")} {item.replayId.slice(0, 8)}</span>}
              {old && (
                <span>
                  　{tr("上次", "Previous")} {old.id.slice(0, 6)} · {resultOf(old)}
                </span>
              )}
            </div>
            {pair && <ReplayComparison key={item.id} item={item} history={history}/>}
            {args ? <CaseTable rows={item.cases} prior={old} /> : !!item.cases.length && <CheckTable rows={english ? item.cases.map((row) => ({
              ...row,
              name: reportLabels.get(row.name) ?? row.name,
              input: row.input.split(" | ").map(reportText).join(" | "),
              expected: reportText(row.expected),
              actual: reportText(row.actual)
            })) : item.cases} />}
            {item.skipped?.length ? (
              <details open className="skipped">
                <summary>{tr(`未执行明细 · ${item.skipped.length} 项`, `Skipped · ${item.skipped.length}`)}</summary>
                <table>
                  <thead>
                    <tr>
                      <th>{tr("用例", "Case")}</th>
                      <th>{tr("寄存器", "Register")}</th>
                      <th>{tr("原因", "Reason")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {item.skipped.map((r, i) => (
                      <tr key={i}>
                        <td>
                          {tr(`用例 ${r.step} · 第 ${r.attempt} 次`, `Case ${r.step} · Attempt ${r.attempt}`)}
                        </td>
                        <td>
                          <code>{word(r.address)}</code>
                        </td>
                        <td>{reportText(r.reason)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            ) : null}
          </>
        ) : (
          <p className="notice">{view === "reports"
            ? "当前目标暂无报告。完成一次软件回归、模拟串口或实物测试后，可在这里核对结果。"
            : code
              ? tr("点击“软件回归”验证 APP 和 IAP。运行后可在这里查看用例和构建记录。", "Select Software regression to verify APP and IAP. Test results and build details will appear here.")
            : view === "replay"
              ? "点击“软件回归”运行协议用例。此操作不连接实物。"
              : tr("选择“软件回归”或“模拟串口”即可离线测试。实物仪表须单独选择设备并确认。", "Select Software regression or Simulate serial to test offline. For a bench test, select and confirm the device separately.")}</p>
        )}
      </div>
    </div>
  )
}
