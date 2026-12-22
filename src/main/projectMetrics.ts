import fs from "node:fs"
import { configHash, sourceHash, validateBuild } from "./build"
import { sha } from "./files"
import { armImage } from "./firmware"
import { verifyEvidence } from "./productReplay"
import { productCode, productPlan, replayVerdict } from "../shared/productReplay"
import type { Store } from "./store"
import type { Worker } from "./tools"
import type { Project, Report, Target } from "../shared/types"
import type { ProjectMetrics, TargetMetrics, VerificationMetric } from "../shared/projectMetrics"

function region(base: unknown, size: unknown) {
  const start = Number(base), length = Number(size)
  if (base == null || base === "" || !Number.isSafeInteger(start) || start < 0 ||
      !Number.isSafeInteger(length) || length < 1 || start + length > 0x100000000) return
  return { start, length, end: start + length }
}

function ramRegion(t: Target) {
  const banks = Object.entries(t.options?.regions || {})
    .filter(([key, mem]) => /^I?RAM\d+$/.test(key) && mem.enabled !== false)
    .map(([, mem]) => region(mem.start, mem.size)).filter(m => m !== undefined)
  // 多段 RAM 不能简单相加，尤其要避免把银行之间的地址空隙计入可用空间。
  if (banks.length === 1) return banks[0]
}

type Region = NonNullable<ReturnType<typeof region>>

function ramUsage(elf: Buffer, ram: Region, flash: Region) {
  // 使用所有分配节的运行地址，包含 .bss、堆栈等不占 Flash 的区域。
  // AC5 的压缩装载段可能同时包含只读数据与 RAM 初值，不能以 p_memsz 代替。
  const table = elf.readUInt32LE(32), step = elf.readUInt16LE(46), count = elf.readUInt16LE(48)
  if (table < 52 || step < 40 || count < 2 || table + step * count > elf.length) return
  const regions: Region[] = []
  for (let i = 1; i < count; i++) {
    const off = table + i * step, size = elf.readUInt32LE(off + 20)
    if (!(elf.readUInt32LE(off + 8) & 2) || !size) continue
    const area = region(elf.readUInt32LE(off + 12), size)
    if (!area) return
    if (area.start >= flash.start && area.end <= flash.end) continue
    if (area.start < ram.start || area.end > ram.end) return
    regions.push(area)
  }
  regions.sort((a, b) => a.start - b.start)
  if (!regions.length || regions.some((m, i) => i > 0 && m.start < regions[i - 1].end)) return
  return regions[regions.length - 1].end - ram.start
}

function summarize(r: Report): VerificationMetric | undefined {
  if (r.type === "simulation") return
  const total = r.cases.length + (r.notRun || 0)
  const passedCases = r.cases.filter(c => c.ok && !c.observed && !c.interrupted).length
  return {
    ...(r.type === "replay" ? { verdict: replayVerdict(r), replayScope: r.productReplay ? "产品回归" : "通用回放" } : {}),
    time: r.completedAt || r.time, kind: r.type, total, passedCases,
    passed: r.passed && total > 0 && passedCases === total && (!r.status || r.status === "pass")
  }
}

async function metrics(worker: Worker, store: Store, p: Project, t: Target, signal?: AbortSignal) {
  const ram = ramRegion(t), flash = region(t.flashOrigin, t.flashLength)
  const row: TargetMetrics = { flashCapacity: flash?.length, ramCapacity: ram?.length }
  const b = store.lastBuild(p)
  const replay = store.lastReplay(p)
  const bench = store.history<Report>(p, "test", 20).find(r => r.type === "bench")
  if (!b && !replay && !bench) return row
  try {
    let source: string
    if (b?.passed && b.action !== "clean") {
      const file = await validateBuild(worker, p, b)
      signal?.throwIfAborted()
      const elf = fs.readFileSync(file)
      if (sha(elf) !== b.outputs[0].hash) throw Error("当前产物已变化，请重新核对。")
      source = b.source
      if (flash) {
        const loads = armImage(elf, flash.start, flash.length)
        const last = loads[loads.length - 1]
        if (loads[0].address === flash.start) row.flashUsed = last.address + last.data.length - flash.start
        if (ram) row.ramUsed = ramUsage(elf, ram, flash)
      }
      row.build = { time: b.time, passed: true, warnings: b.warnings }
    } else {
      source = await sourceHash(worker, p, signal)
      if (b && !b.passed && b.uid === p.uid && b.root === p.root && b.target === t.id) {
        const exe = worker.tools.uv4
        if (b.source === source && exe && b.config === configHash(p, t, exe))
          row.build = { time: b.time, passed: false, warnings: b.warnings }
        else row.notice = "构建与当前配置或源码不匹配"
      }
    }
    const matches = (r: Report) =>
      r.uid === p.uid && r.root === p.root && r.target === t.id && r.source === source
    // 仅展示实际记录。已绑定镜像的回放不能挪用到其他构建或目标。
    if (bench && matches(bench)) row.bench = summarize(bench)
    if (replay && matches(replay) && (row.build?.passed
      ? b && replay.buildId === b.id && replay.firmwareHash === b.outputs[0].hash && replay.config === b.config
      : !replay.buildId && !replay.firmwareHash && !replay.config)) {
      const code = productCode(p)
      if (code && replay.plan !== productPlan(code)) throw Error("请运行产品专属回归")
      if (replay.productReplay || (code && replay.passed))
        await verifyEvidence(worker, p, source, replay, q => store.lastBuild(q))
      row.verification = summarize(replay)
    }
  } catch (e) {
    signal?.throwIfAborted()
    row.notice = e instanceof Error ? e.message : "构建核对失败"
  }
  return row
}

export async function projectMetrics(worker: Worker, store: Store, project: Project, signal?: AbortSignal) {
  const result: ProjectMetrics = { targets: {} }
  for (const t of project.targets) {
    signal?.throwIfAborted()
    result.targets[t.id] = await metrics(worker, store, { ...project, active: t.id }, t, signal)
  }
  return result
}
