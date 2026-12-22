import { tr } from "./language"
import { useEffect, useRef } from "react"
import { init, use } from "echarts/core"
import { LineChart } from "echarts/charts"
import { GridComponent, TooltipComponent, DataZoomComponent } from "echarts/components"
import { CanvasRenderer } from "echarts/renderers"
import type { Trace } from "../shared/types"
import { useTheme } from "./theme"
use([LineChart, GridComponent, TooltipComponent, DataZoomComponent, CanvasRenderer])
export default function TracePlot({ input }: { input: Trace }) {
  const ref = useRef<HTMLDivElement>(null)
  const theme = useTheme((s) => s.t)
  useEffect(() => {
    const chart = init(ref.current!, undefined, { renderer: "canvas" })
    const base = input.points[0][0]
    chart.setOption({
      animation: false,
      color: [theme.accent],
      backgroundColor: theme.bg,
      textStyle: { color: theme.fg },
      grid: { top: 22, bottom: 74, left: 60, right: 54 },
      tooltip: { trigger: "axis", renderMode: "richText" },
      xAxis: {
        type: "value",
        name: "ms",
        axisLabel: { color: theme.fg },
        splitLine: { lineStyle: { color: theme.bar, opacity: 0.55 } }
      },
      yAxis: {
        type: "value",
        scale: true,
        axisLabel: { color: theme.fg },
        splitLine: { lineStyle: { color: theme.bar, opacity: 0.55 } }
      },
      dataZoom: [
        { type: "inside" },
        { type: "slider", bottom: 9, height: 21, brushSelect: false, textStyle: { color: theme.fg } }
      ],
      series: [
        {
          name: tr("原始值", "Raw value"),
          type: "line",
          smooth: false,
          showSymbol: input.points.length < 90,
          symbolSize: 6,
          data: input.points.map(([t, v]) => [(t - base) / 1000, v])
        }
      ]
    })
    const watch = new ResizeObserver(() => chart.resize())
    watch.observe(ref.current!)
    return () => {
      watch.disconnect()
      chart.dispose()
    }
  }, [theme, input])
  return <div ref={ref} className="trace-chart" role="img" aria-label={tr("单寄存器有效应答时序，横轴为相对时间毫秒", "Valid single-register responses over relative time in milliseconds")} />
}
