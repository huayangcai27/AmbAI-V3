import { dialog, type BaseWindow } from "electron"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import { sameProject, type AgentIndex, type AgentProject } from "../shared/agent"
import type { Project, Report } from "../shared/types"
import type { ProtocolChoice, ToolResult, ToolRecord, ToolProject } from "../shared/publicTools"
import type { Worker } from "./tools"
import type { Store } from "./store"
import { listProjectResources, projectResourcePath } from "./projectResources"
import { benchPlans, parsePlan } from "./reports"
import { analyze } from "./trace"
import { sha } from "./files"

type Context = {
  store: Store
  worker: Worker
  base: string
  parent: () => BaseWindow
  signal: AbortSignal
  project?: Project
  token: string
}

const history = "publicTools/history"
const archive = (store: Store, p: Project) => "publicTools/archives/" + store.key(p)
const identity = (p: AgentProject) => sha(JSON.stringify([p.uid, p.root, p.entry]))
const protocolChoice = z.strictObject({
  key: z.string(),
  target: z.string().optional(),
  plan: z.string().optional(),
  table: z.string().optional(),
  digest: z.string().optional()
})

function sources({ store, project }: Context) {
  const projects = store.get<AgentIndex>("agent/index", { projects: [], tasks: [] }).projects
  const entries = project ? [project, ...projects.filter(p => !sameProject(p, project))] : projects
  return new Map(entries.map(p => [identity(p), p]))
}

// 从已知项目只读获取参数，不切换当前工程，不改变对话和所选目标。
async function resolve(ctx: Context, key: unknown) {
  const ref = sources(ctx).get(z.string().parse(key))
  if (!ref) throw Error("项目列表已变化，请重新选择项目。")
  const p = await ctx.worker.run<Project>("inspect", { entry: ref.entry }, ctx.signal)
  if (!sameProject(ref, p)) throw Error("项目身份已变化，请重新打开项目后再选择。")
  return { ...p, active: p.targets.some(t => t.id === ref.active) ? ref.active : "" }
}

function plans(ctx: Context, p: Project, active: string) {
  const selected = { ...p, active }
  const simulations = benchPlans(ctx.store, selected, "simulation").map(v => ({...v, source: "simulation" as const}))
  // 实物方案只取参数和步骤，去掉设备身份和真实串口，永远由内存模拟器执行。
  const converted = benchPlans(ctx.store, selected, "bench").map(v => ({
    ...v, source: "bench" as const, parameters: {
      ...v.parameters, device: "内存从站", port: "SIM-RTU", firmware: "",
      injection: { fault: "normal" as const, at: 1, delayMs: 30 }
    }
  }))
  return [...simulations, ...converted]
}
async function readTable(ctx: Context, p: Project, table: string) {
  await listProjectResources(p, () => !ctx.signal.aborted)
  return ctx.worker.run<NonNullable<ToolResult["table"]>>("pointTable",
    { file: projectResourcePath(p, table) }, ctx.signal)
}
async function mapPoints(ctx: Context, record: ToolRecord, addresses: number[], choice?: ProtocolChoice) {
  if (!choice) return
  const p = await resolve(ctx, choice.key)
  const target = p.targets.find(t => t.id === choice.target)
  if (choice.target && !target) throw Error("目标已变化，请重新加载项目协议。")
  const plan = target && choice.plan ? plans(ctx, p, target.id).find(item => item.hash === choice.plan) : undefined
  if (choice.plan && !plan) throw Error("测试方案已变化，请重新加载。")
  record.source = { key: choice.key, title: p.title, target: target?.label, plan: plan?.parameters.procedure, table: choice.table }
  if (choice.table) {
    const table = await readTable(ctx, p, choice.table)
    if (table.digest !== choice.digest) throw Error("点表已变化，请重新加载后核对地址和倍率。")
    const wanted = new Set(addresses)
    record.points = table.points.filter(pt => wanted.has(pt.address))
    record.warnings = table.warnings
    if (record.points.length < wanted.size) record.warnings.push("未匹配的寄存器仅显示原始值。")
    if (!addresses.length) record.warnings.push("接收帧未提供寄存器地址，仅显示原始值。")
  }
}

// 公共结果与正式构建/测试记录使用独立的存储键，归档不产生回归证据。
export async function publicTools(op: string, raw: Record<string, unknown>, ctx: Context): Promise<ToolResult> {
  if (op !== "publicTools") throw Error("未知的公共工具操作。")
  const { store, worker, signal, project } = ctx
  const records = () => store.get<ToolRecord[]>(history, [])
  switch (raw.action) {
    case "home": {
      const projects: ToolProject[] = Array.from(sources(ctx), ([key, p]) => ({ key, title: p.title, root: p.root }))
      return { records: records(), projects }
    }
    case "records":
      if (!project || project.token !== ctx.token) throw Error("工程已切换，请重新打开项目记录。")
      return { records: store.get<ToolRecord[]>(archive(store, project), []) }
    case "catalog": {
      const p = await resolve(ctx, raw.key)
      const list = await listProjectResources(p, () => !signal.aborted)
      return { catalog: {
        targets: p.targets.map(t => ({ id: t.id, label: t.label, plans: plans(ctx, p, t.id) })),
        active: p.active,
        tables: list.files.filter(f => /\.(csv|xlsx)$/i.test(f)),
        truncated: list.truncated
      } }
    }
    case "table":
      return { table: await readTable(ctx, await resolve(ctx, raw.key), z.string().parse(raw.table)) }
    case "archive": {
      const dest = await resolve(ctx, raw.key)
      const record = records().find(r => r.id === raw.id)
      if (!record) throw Error("本机记录已删除，请刷新历史。")
      const key = archive(store, dest)
      const saved = store.get<ToolRecord[]>(key, [])
      if (saved.some(item => item.id === record.id)) return { saved: false }
      store.set(key, [record, ...saved])
      return { saved: true }
    }
    case "clear":
      store.set(history, [])
      return { records: [] }
    case "trace":
    case "simulation": {
      const protocol = protocolChoice.optional().parse(raw.protocol)
      const record: ToolRecord = { id: randomUUID(), time: new Date().toISOString(), unit: 1, points: [], warnings: [] }
      if (raw.action === "trace") {
        record.unit = z.number().int().min(1).max(247).parse(raw.unit)
        record.address = z.number().int().min(0).max(65535).optional().parse(raw.address)
        const picked = await dialog.showOpenDialog(ctx.parent(), {
          title: "选择接收报文", properties: ["openFile"], filters: [{ name: "Modbus RTU", extensions: ["csv"] }]
        })
        if (picked.canceled) return {}
        await mapPoints(ctx, record, record.address === undefined ? [] : [record.address], protocol)
        record.trace = await analyze(ctx.base, path.resolve(picked.filePaths[0]), record.unit, signal)
      } else {
        const parameters = parsePlan("simulation", raw.parameters)
        delete parameters.retestOf
        record.unit = parameters.unit
        record.address = parameters.address
        const steps = [parameters, ...(parameters.additional || [])]
        await mapPoints(ctx, record, steps.map(s => s.address), protocol)
        const report = await worker.run<Report>("simulation", parameters, signal)
        if (report.type !== "simulation" || !report.cases.length ||
            report.cases.length + (report.notRun || 0) !== steps.reduce((sum, step) => sum + step.times, 0))
          throw Error("模拟结果与测试步骤不一致，请重新执行。")
        record.simulation = { parameters, cases: report.cases, notRun: report.notRun || 0,
          passed: report.passed, observed: report.status === "observed" }
      }
      signal.throwIfAborted()
      const next = [record, ...records()]
      store.set(history, next)
      return { records: next }
    }
    default:
      throw Error("未知的公共工具操作。")
  }
}
