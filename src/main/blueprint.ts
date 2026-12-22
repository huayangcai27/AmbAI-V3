import { z } from "zod"
import { flashText } from "../shared/target"
import { keys, type Blueprint, type Fact, type Key } from "../shared/blueprint"
import type { Target } from "../shared/types"

const fact = z.object({ value: z.string().max(2048), source: z.string().max(1024), confirmed: z.boolean() })
export function fromTarget(target: Target, stored?: Blueprint | Partial<Record<Key, string>>) {
  if (stored && "facts" in stored && stored.target === target.id) return stored
  const facts = {} as Record<Key, Fact>
  for (const key of keys) {
    const old = stored && !("facts" in stored) ? stored[key] : undefined
    const derived = key === "mcu" ? target.device : key === "memory" ? flashText(target, true) : ""
    facts[key] = {
      value: typeof old === "string" ? old : derived,
      source: !old && derived ? target.project : "",
      confirmed: false,
      time: ""
    }
  }
  return { target: target.id, facts }
}
export function saveBlueprint(previous: Blueprint, raw: unknown): Blueprint {
  const input = z.object({ target: z.literal(previous.target), facts: z.record(z.string(), fact) }).parse(raw)
  const facts = {} as Record<Key, Fact>,
    time = new Date().toISOString()
  for (const key of keys) {
    const row = fact.parse(input.facts[key]),
      before = previous.facts[key]
    if (row.confirmed && (!row.value.trim() || !row.source.trim()))
      throw Error("每个已确认的字段都需要内容和来源")
    const changed =
      row.value !== before.value || row.source !== before.source || row.confirmed !== before.confirmed
    facts[key] = { ...row, time: changed ? time : before.time }
  }
  return { target: previous.target, facts }
}
export function context(blueprint: Blueprint | undefined, target: Target) {
  if (!blueprint?.facts || blueprint.target !== target.id) throw Error("请先确认并保存当前目标的工程蓝图")
  const mcu = blueprint.facts.mcu
  if (!mcu.confirmed || !mcu.source.trim()) throw Error("请先核对并确认工程蓝图的 MCU 和来源")
  if (target.device && mcu.value.trim().toLowerCase() !== target.device.toLowerCase())
    throw Error("工程蓝图的 MCU 与当前目标不符，请先核对")
  const layout = blueprint.facts.memory,
    actual = fromTarget(target).facts.memory.value
  if (layout.confirmed && actual && layout.value.trim().toLowerCase() !== actual.toLowerCase())
    throw Error("已确认的 Flash 布局与当前目标声明不一致，请先核对")
  return JSON.stringify({
    target: target.id,
    facts: Object.fromEntries(
      keys.filter((key) => blueprint.facts[key].confirmed).map((key) => [key, blueprint.facts[key]])
    )
  })
}
