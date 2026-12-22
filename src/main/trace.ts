import fs from "node:fs"
import path from "node:path"
import { z } from "zod"
import { execute } from "./tools"
import type { Trace } from "../shared/types"
const size = z.number().int().nonnegative()
const value = size.max(65535)
const result = z.object({
  version: z.literal(1),
  unit: size.min(1).max(247),
  total: size.positive().max(4_000_000),
  valid: size,
  badCrc: size,
  exception: size,
  invalid: size,
  other: size,
  min: value.nullable(),
  max: value.nullable(),
  sum: size,
  points: z.array(z.tuple([size, value])).max(1602)
})
export const traceOptions = z.object({ mode: z.enum(["file", "sample"]), unit: size.min(1).max(247) })
export async function analyze(base: string, filename: string, unit: number, signal: AbortSignal): Promise<Trace> {
  const engine = path.join(base, "runtime/tools/ambai-trace.exe")
  if (!fs.existsSync(engine)) throw Error("找不到离线分析工具，请运行 scripts/build-native.ps1")
  const source = fs.realpathSync.native(filename)
  if (source.startsWith("\\\\") || path.extname(source).toLowerCase() !== ".csv")
    throw Error("请选择本机 CSV 文件")
  const before = fs.statSync(source)
  if (!before.isFile() || before.size > 128 * 1024 * 1024) throw Error("请选择 128 MiB 内的报文 CSV 文件")
  const pending = await execute(engine, [source, String(unit)], base, { signal, timeout: 45000, limit: 256000 })
  if (pending.code) throw Error(pending.err.trim() || "报文分析失败")
  const finished = fs.statSync(source)
  if (finished.mtimeMs !== before.mtimeMs || finished.size !== before.size)
    throw Error("分析期间文件已改变，请重新选择")
  const r = result.parse(JSON.parse(pending.text))
  if (
    r.unit !== unit ||
    r.total !== r.valid + r.badCrc + r.exception + r.invalid + r.other ||
    r.points.length > r.valid ||
    (r.valid > 0 && (!r.points.length || r.min === null || r.max === null || r.min > r.max))
  )
    throw Error("离线统计结果与输入不符")
  return { ...r, file: path.basename(source) }
}
