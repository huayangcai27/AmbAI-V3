import path from "node:path"
import type { Build, Project, Target } from "../shared/types"
import { roleLabel } from "../shared/product"
import { productOrder } from "../shared/keil"
import { replayVerdict } from "../shared/productReplay"
import type { Worker } from "./tools"
import type { Store } from "./store"
import { build, current, keilEntries, trustKey, validateBuild } from "./build"
import type { KeilBuildPort } from "./keilDriver"
import { sourcePath } from "./files"
import { benchPlans, requireCurrentReplay, runReport } from "./reports"
import { usingResource } from "./resources"
import { targetIndex } from "./agentKnowledge"

interface VerifyContext {
  p: Project
  worker: Worker
  store: Store
  /** Keil 驱动端口：构建/烧录统一经 keilDriver 单入口。 */
  driver: KeilBuildPort
  signal: AbortSignal
  log: (message: string) => void
  files: string[]
  trusted: boolean
  trustedKey?: string
  partnerKey?: string
  planSource?: Project
  onBuild?:(scope:Project,build:Build)=>void
  onStage?:(label:string)=>void
}
type Result = { passed: boolean; summary: string; buildId?: string; diagnostics?: { file:string; line:number; text:string }[] }

export { trustKey }

function pairedProject(p: Project): Project | undefined {
  const partner = productOrder(p).find(t => t.id !== p.active)
  if (partner) return { ...p, active: partner.id }
}

// 同链双镜像回归需要同时列出两个目标及各自的命令，不能把当前目标的授权用于另一目标。
export function verificationApproval(p: Project) {
  const partner = pairedProject(p)
  const describe = (q: Project) => {
    const target = current(q)
    return [
      [partner ? roleLabel(q.product, target) : target.label, target.backend, target.device].join(" · "),
      ...(partner ? [target.project + (target.preset ? " · " + target.preset : "")] : []),
      ...target.hooks.map((h) => "自定义命令 " + h)
    ].join("\n")
  }
  return {
    trustedKey: trustKey(p),
    partnerKey: partner && trustKey(partner),
    details: partner
      ? ["产品软件回归将重新构建以下两个目标", describe(p), describe(partner)].join("\n")
      : describe(p)
  }
}

function checkScope(p: Project, files: string[]) {
  const t = current(p)
  if (!files.length) throw Error("没有可核验的改动")
  const { current: belongs } = targetIndex(p)
  for (const file of files) {
    sourcePath(p, file)
    if (!belongs(file)) throw Error(file + " 不属于当前目标，请确认固件角色及受影响目标")
  }
  return t
}

const serialFile = /modbus|rs[_-]?485|uart|usart|serial|rtu|protocol|crc|bsp_user|串口|协议/i
const startupFile = /(?:^|\/)(?:main\.|startup|system[_.]|boot|reset)|\.(?:ld|sct|icf)$/i

export function agentSimulation(store: Store, p: Project, files: string[]) {
  if (!files.some(file => serialFile.test(file))) return
  return benchPlans(store, p, "simulation").find(
    ({ parameters: a }) =>
      a.port === "SIM-RTU" &&
      a.injection?.fault === "normal" &&
      [a, ...(a.additional || [])].every(s => !s.observe)
  )
}

export function agentImpact(p: Project, files: string[]) {
  const target = checkScope(p, files)
  const partner = pairedProject(p)
  const { owners } = targetIndex(p)
  const touched = new Set(files.flatMap(file => {
    const ids = owners(file)
    return ids?.length ? ids : p.targets.map(t => t.id)
  }))
  const label = (t: Target) => (p.product ? roleLabel(p.product, t) : t.label) + " · " + t.backend
  const other = p.targets.filter(t => touched.has(t.id) && t.id !== p.active && t.id !== partner?.active)
  const serial = files.some(file => serialFile.test(file))
  const startup = files.some(file => startupFile.test(file))
  return [
    "涉及 " + p.targets.filter(t => touched.has(t.id)).map(label).join("、"),
    "验证 " + (partner ? target.backend + " · APP + IAP 重编及产品回归" : label(target) + " 构建及通用模型回放"),
    serial && "模拟串口 · " + label(target),
    startup && "启动代码变更，需在 Keil 中确认真实现象（自动验证不连实物）",
    other.length && "未覆盖 " + other.map(label).join("、"),
    "未连接实物"
  ].filter(Boolean).join("。")
}

// 打开的文件夹可能同时包含 APP、IAP 和未加入工程的源码。编译无错不能替代编译单元归属检查。
function checkUnits(p: Project, target: Target, files: string[]) {
  const units = files.filter((file) => /\.(?:c|cc|cpp|cxx|s|asm)$/i.test(file))
  if (!units.length) return
  const compiled = new Set<string>()
  for (const row of keilEntries(p, target)) compiled.add(row.file.toLowerCase())
  for (const unit of units) {
    if (!compiled.has(sourcePath(p, unit).toLowerCase()))
      throw Error("无法确认 " + unit + " 已参与当前目标的构建，请核对编译清单")
  }
}

// 只允许内存串口模拟与回放。物理仪表和探针不走自动验证。
async function noHardware(): Promise<never> {
  throw Error("自动验证禁止连接实物")
}

export async function verifyAgent(ctx: VerifyContext): Promise<Result> {
  const { p, worker, store, driver, signal, files, log } = ctx
  const steps: string[] = []
  let buildId: string | undefined
  let diagnostics: Result["diagnostics"]
  const step = (message: string) => {
    steps.push(message)
    log(message)
  }
  signal.throwIfAborted()
  if (!ctx.trusted) return { passed: false, summary: "当前目标未获构建授权，未执行工程命令、回归和仿真" }
  try {
    const target = checkScope(p, files)
    const partner = pairedProject(p)
    const key = ctx.trustedKey ?? trustKey(p)
    return await usingResource("Build " + p.root, p, async () => {
      signal.throwIfAborted()
      const latest = await worker.run<Project>("inspect", { entry: p.entry }, signal)
      const checkKey = (q: Project, expected: string) => {
        if (trustKey({ ...latest, active: q.active }) !== expected || trustKey(q) !== expected)
          throw Error("工程或目标配置已更改，请重新核对构建授权")
      }
      checkKey(p, key)
      if (partner) {
        if (!ctx.partnerKey || !ctx.trustedKey) throw Error("产品回归需同时授权同一工具链的 APP 和 IAP 构建")
        checkKey(partner, ctx.partnerKey)
      }
      const compile = async (q: Project, trustedKey: string) => {
        signal.throwIfAborted()
        const t = current(q)
        const label = (partner ? roleLabel(q.product, t) : t.label) + " · " + t.backend
        ctx.onStage?.("编译 "+label)
        log((q === p ? "构建当前目标 " : "构建配对目标 ") + label)
        const result = await build(
          {
            p: q,
            worker,
            signal,
            trustedKey,
            driver,
            dir: store.folder(q),
            previous: store.lastBuild(q),
            emit: (line) => log(line.length > 1600 ? "完整输出见构建日志\n" + line.slice(-1600) : line)
          },
          // 两个角色共用源码指纹，增量构建可能复用另一角色修改前的旧镜像。
          partner ? "rebuild" : "build"
        )
        store.record(q, "build", result)
        ctx.onBuild?.(q,result)
        if (q === p) buildId = result.id
        signal.throwIfAborted()
        if (!result.passed) {
          if (!result.cancelled && q === p && result.issues.length) {
            // 只将本目标结构化诊断反馈给执行轮，不回传原始日志和本机绝对路径。
            diagnostics = result.issues.slice(0,12).map(issue => ({
              file: path.basename(issue.file),
              line: issue.line,
              text: issue.text.replace(/(?:[A-Za-z]:[\\/]|\\\\)[^\s"']*/g,"[本机路径]").slice(0,320)
            }))
          }
          throw Error(label + " 构建失败，未运行后续验证。日志 " + result.logFile)
        }
        step(label + " 构建通过，" + result.warnings + " 条警告")
        return result
      }
      const iapFirst = partner && productOrder(p)[0].id === partner.active
      if (iapFirst) await compile(partner, ctx.partnerKey!)
      const record = await compile(p, key)
      signal.throwIfAborted()
      checkUnits(p, target, files)
      if (partner && ctx.partnerKey) {
        if (!iapFirst) await compile(partner, ctx.partnerKey)
        const index = targetIndex(p)
        checkUnits(partner, current(partner), files.filter(f => index.owners(f)?.includes(partner.active)))
      }
      await validateBuild(worker, p, record)
      signal.throwIfAborted()
      ctx.onStage?.(partner?"双固件软件回归":"通用模型回放")
      const replay = await runReport(worker, store, p, "replay", {}, signal, noHardware, log)
      signal.throwIfAborted()
      const verdict = replayVerdict(replay)
      const scopeName = replay.productReplay ? "产品双固件回归" : "通用模型回放（未验证产品固件）"
      if (verdict !== "已通过") {
        const failure = replay.cases.find((c) => !c.ok)
        const reason = failure ? " · " + failure.name + "，预期 " + failure.expected + "，实际 " + failure.actual : ""
        throw Error(scopeName + verdict + " · " + replay.scope + reason)
      }
      const checkReplay = () => requireCurrentReplay(worker, p, record.source, replay, record, (q) => store.lastBuild(q))
      await checkReplay()
      signal.throwIfAborted()
      step(replay.plan + " " + scopeName + " " + replay.cases.length + " 项通过 · " + replay.scope)
      let partial = false
      const unverified = (reason: string) => {
        step(reason)
        if (partner || (ctx.planSource && ctx.planSource.root !== p.root)) partial = true
      }
      if (files.some(f => serialFile.test(f))) {
        const plan = agentSimulation(store, ctx.planSource ?? p, files)
        if (plan) {
          ctx.onStage?.("模拟串口验证")
          log("模拟串口 · " + plan.parameters.procedure)
          const report = await runReport(
            worker,
            store,
            p,
            "simulation",
            plan.parameters,
            signal,
            noHardware,
            log
          )
          signal.throwIfAborted()
          if (!report.passed || report.source !== record.source)
            throw Error("模拟串口验证未通过 · " + report.scope)
          step("SIM-RTU 模拟串口 " + report.cases.length + " 项通过")
        } else unverified("模拟串口未验，当前目标没有带断言的正常模拟计划")
      }
      if (files.some(f => startupFile.test(f)))
        step("启动代码变更未在自动验证中执行硬件运行；请在 Keil 中确认，实物行为需用户显式操作并确认")
      // 仿真期间外部改动源码或替换产物时，不能把旧验证标为通过。
      if (partner) await checkReplay()
      else await validateBuild(worker, p, record)
      signal.throwIfAborted()
      const scope = partner ? "" : "仅验证当前目标，未连接实物。"
      return { passed: !partial, summary: (partial ? "部分通过。" : "") + steps.join("。") + "。" + scope, buildId }
    })
  } catch (e) {
    signal.throwIfAborted()
    step(e instanceof Error ? e.message : String(e))
    return { passed: false, summary: steps.join("。"), buildId, diagnostics }
  }
}
