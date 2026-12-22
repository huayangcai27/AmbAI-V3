import { tr } from "./language"
import { lazy, Suspense, useState } from "react"
import { invoke, safe, set } from "./store"
import type { Trace } from "../shared/types"
const Plot = lazy(() => import("./TracePlot"))
export function TraceReader() {
  const [unit, station] = useState("1"),
    [result, show] = useState<Trace>()
  const [reading, run] = useState(false),
    [sample, demo] = useState(false)
  function start(mode: "file" | "sample") {
    if (reading) return
    run(true)
    show(undefined)
    set({ error: "" })
    safe(async () => {
      try {
        const data = await invoke("trace", { mode, unit: Number(unit) })
        if (data) {
          show(data)
          demo(mode === "sample")
        }
      } finally {
        run(false)
      }
    })
  }
  const valid = Number.isInteger(+unit) && +unit >= 1 && +unit <= 247
  return (
    <div className="trace">
      <div className="actionrow">
        <label>
          {tr("站号", "Unit ID")}　
          <input
            type="number"
            aria-label={tr("RTU 站号", "RTU unit ID")}
            min="1"
            max="247"
            disabled={reading}
            value={unit}
            onChange={(e) => {
              station(e.target.value)
              show(undefined)
            }}
          />
        </label>
        <button onClick={() => start("file")} disabled={reading || !valid}>
          {tr("打开报文 CSV…", "Open CSV…")}
        </button>
        <button onClick={() => start("sample")} disabled={reading || !valid}>
          {tr("示例报文", "Sample frames")}
        </button>
        {reading && <button onClick={() => safe(() => invoke("cancel", {}))}>{tr("取消分析", "Cancel analysis")}</button>}
      </div>
      <p>
        {tr("每行一条接收帧，首行为", "One received frame per row. Header:")} <code>time_us,frame</code>{tr("。例如", ". Example:")} <code>20000,01 03 02 00 FA 38 07</code>
        {tr("。仅显示指定站号的 03 单寄存器应答，不打开串口。", ". Only single-register function 03 responses for the selected unit are shown. No serial port is opened.")}
      </p>
      {reading && <p>{tr("正在本机分析…", "Analyzing locally…")}</p>}
      {result && (
        <>
          <p>
            <b>
              {sample ? tr("模拟数据　", "Simulated data　") : ""}
              {result.file}
            </b>
            　{tr("站号", "Unit ID")} {result.unit}　{tr("共", "Total")} {result.total} {tr("帧　有效", "frames　Valid")} {result.valid}　{tr("CRC 错误", "CRC errors")} {result.badCrc}　{tr("异常应答", "Exceptions")}{" "}
            {result.exception}　{tr("格式或功能不符", "Invalid format or function")} {result.invalid}　{tr("其他站", "Other units")} {result.other}
          </p>
          {result.valid > 0 ? (
            <>
              <div className="notice">
                {tr("原始值　最小", "Raw values　Min")} {result.min}　{tr("最大", "Max")} {result.max}　{tr("平均", "Mean")} {(result.sum / result.valid).toFixed(2)}
                　{tr("图中显示", "Chart:")} {result.points.length} {tr("个点", "points")}
                {result.valid > result.points.length ? tr("，保留各段极值和首尾值", ", preserving first, last, minimum and maximum values per segment") : ""}
              </div>
              <Suspense fallback={<p>{tr("加载曲线…", "Loading chart…")}</p>}>
                <Plot input={result} />
              </Suspense>
              <small>{tr("折线连接有效样本。没有请求帧时，无法确定寄存器地址、物理单位或精度。", "The line connects valid samples. Without request frames, the register address, units and precision are unknown.")}</small>
            </>
          ) : (
            <p className="warn">{tr("未找到匹配站号的有效帧。", "No valid frames for the selected unit.")}</p>
          )}
        </>
      )}
    </div>
  )
}
