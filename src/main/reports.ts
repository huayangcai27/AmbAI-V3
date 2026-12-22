import { randomUUID } from "node:crypto"
import { tr } from "./dialogText"
import path from "node:path"
import { z } from "zod"
import { current, sourceHash } from "./build"
import { planSize, productCode, productPlan, replayPair, replayVerdict } from "../shared/productReplay"
import { sameEvidence, verifiedPair, verifyEvidence, type ReadBuild } from "./productReplay"
import { coreApproval,dispatchCore,grantCheck,inExecution } from "./coreRuntime"
import { usingResource } from "./resources"
import type { Worker } from "./tools"
import type { Bench, Build, Check, Project, Report, SavedPlan, BenchProgress } from "../shared/types"
import { faults } from "../shared/types"
import { sha } from "./files"
import type { Store } from "./store"

const check = z.object({
  name: z.string(),
  input: z.string(),
  actual: z.string(),
  expected: z.string(),
  ok: z.boolean(),
  elapsedMs: z.number().optional(),
  simulatedMs: z.number().nonnegative().optional(),
  startedAt: z.string().optional(),
  receivedAt: z.string().optional(),
  tx: z.string().optional(),
  rx: z.string().optional(),
  issue: z.string().optional(),
  value: z.number().nullable().optional(),
  step: z.number().optional(),
  attempt: z.number().optional(),
  observed: z.boolean().optional(),
  interrupted: z.boolean().optional()
})
const word = z.number().int().min(0).max(65535)
const step = z.strictObject({
  address: word,
  expected: word,
  times: z.number().int().min(1).max(100),
  timeout: z.number().int().min(50).max(5000),
  tolerance: word.optional(),
  observe: z.boolean().optional()
})
const label = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[^\r\n]+$/)
const base = step.extend({
  baud: z
    .number()
    .int()
    .refine((b) => [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200].includes(b)),
  unit: z.number().int().min(1).max(247),
  device: label,
  procedure: label,
  firmware: z
    .string()
    .trim()
    .max(160)
    .regex(/^[^\r\n]*$/),
  additional: z.array(step).max(99).optional(),
  retestOf: z.uuid().optional()
})
const total = (a: Bench) => a.times + (a.additional || []).reduce((n, b) => n + b.times, 0)
const bounded = (a: Bench) => total(a) <= 100 && (!a.injection || a.injection.at <= total(a))
export const plan = base.extend({ port: z.string().regex(/^COM[1-9]\d{0,2}$/) }).refine(bounded)
const simulation = base
  .extend({
    port: z.literal("SIM-RTU"),
    injection: z.strictObject({
      fault: z.enum(Object.keys(faults) as [keyof typeof faults, ...(keyof typeof faults)[]]),
      at: z.number().int().min(1).max(100),
      delayMs: z.number().int().min(0).max(5000)
    })
  })
  .refine(bounded)
type Kind = "bench" | "simulation"
export function parsePlan(kind: Kind, raw: unknown): Bench {
  const parsed = (kind === "bench" ? plan : simulation).safeParse(raw)
  if (!parsed.success) throw Error("串口类型、测试参数或请求总数无效，请核对计划和模拟条件")
  return parsed.data
}
function fingerprint(parameters: Bench) {
  return sha(JSON.stringify({ ...parameters, retestOf: undefined }))
}
export function benchPlans(store: Store, p: Project, kind: Kind, raw?: unknown) {
  current(p)
  const key = "plans/" + store.key(p) + "/" + p.active + "/" + kind
  const items = store.get<SavedPlan[]>(key, [])
  if (raw !== undefined) {
    const parameters = parsePlan(kind, raw)
    delete parameters.retestOf
    const hash = fingerprint(parameters)
    if (!items.some((x) => x.hash === hash)) {
      items.unshift({ hash, parameters, saved: new Date().toISOString() })
      store.set(key, items)
    }
  }
  return items
}
function matchingReplay(p: Project, source: string, prior: Report | undefined, b?: Build) {
  if (b && !b.passed) throw Error("上次构建失败，请先修复并重新构建")
  if (
    !prior?.passed || replayVerdict(prior) !== "已通过" ||
    prior.type !== "replay" ||
    !prior.cases.length ||
    prior.cases.some((c) => !c.ok) ||
    prior.target !== p.active ||
    prior.uid !== p.uid ||
    prior.root !== p.root ||
    prior.source !== source
  )
    throw Error("当前工程、目标与源码没有匹配的成功软件回归，请在 Agent 中运行该目标的软件回归")
  if (
    b?.outputs.length &&
    (b.source !== source ||
      prior.buildId !== b.id ||
      prior.firmwareHash !== b.outputs[0].hash ||
      prior.config !== b.config)
  )
    throw Error("软件回归与本次构建不匹配，请重新构建后运行软件回归")
  return prior.id
}
export function requireReplay(p: Project, source: string, prior: Report | undefined, b?: Build) {
  if (productCode(p) || prior?.productReplay) throw Error("产品回归必须同时核对 APP 和 IAP")
  return matchingReplay(p, source, prior, b)
}
export async function requireCurrentReplay(worker: Worker, p: Project, source: string, prior: Report | undefined,
  build: Build | undefined, latest: ReadBuild) {
  if (!productCode(p)) return requireReplay(p, source, prior, build)
  // 只有两份镜像均与记录一致时，才能把具体失败原因归到本次发布。
  if(build?.passed && prior?.productReplay && prior.type==="replay" && prior.status==="fail" &&
    prior.uid===p.uid && prior.root===p.root && prior.target===p.active && prior.source===source &&
    prior.buildId===build.id && prior.firmwareHash===build.outputs[0]?.hash && prior.config===build.config) {
    const fault=prior.cases.find(c=>!c.ok)
    if(fault){
      await verifyEvidence(worker,p,source,prior,latest)
      throw Error(("软件回归未通过 · "+fault.name+" · 预期 "+fault.expected+"，实测 "+fault.actual).slice(0,420))
    }
  }
  const id = matchingReplay(p, source, prior, build)
  if (!build || !prior || !prior.productReplay || prior.status !== "pass" ||
      prior.cases.length !== planSize[prior.productReplay.code] ||
      !uniqueCases(prior.cases))
    throw Error("产品回归缺少配套构建或完整用例，请重新执行")
  await verifyEvidence(worker, p, source, prior, latest)
  return id
}

// APP 和 IAP 有同名测试，输入中包含固件角色。
function uniqueCases(rows: Check[]) {
  return new Set(rows.map(c => JSON.stringify([c.input, c.name]))).size === rows.length
}

async function runProduct(worker: Worker, store: Store, p: Project, source: string, signal: AbortSignal,
  log: (s: string) => void): Promise<Pick<Report, "type" | "plan" | "scope" | "cases" | "passed" |
    "status" | "notRun" | "productReplay">> {
  const code = productCode(p)!, total = planSize[code]
  const base = { type: "replay" as const, plan: productPlan(code) }
  const latest = (q: Project) => store.lastBuild(q)
  const scope = code + " · APP + IAP 指令级软件回放，未连接实物"
  const completed: Check[] = []
  try {
    const { app, iap, evidence } = await verifiedPair(worker, p, source, latest)
    signal.throwIfAborted()
    log(scope + " · " + evidence.chain)
    const raw = await worker.run("productReplay", {
      code, root: p.root, app: app.file, iap: iap.file, chain: evidence.chain
    }, signal, row => {
      const parsed = check.safeParse(row)
      if (parsed.success && completed.length < total) {
        completed.push(parsed.data)
        log(code + " · " + completed.length + "/" + total + " · " + parsed.data.name)
      }
    })
    const cases = z.array(check).min(1).max(total).parse(raw)
    if (!uniqueCases(cases)) throw Error("产品回归返回重复用例")
    const after = await verifiedPair(worker, p, source, latest)
    signal.throwIfAborted()
    if (!sameEvidence(evidence, after.evidence)) throw Error("执行期间构建已改变，请重新回归")
    const failed = cases.filter(c => !c.ok)
    const notRun = total - cases.length
    const passed = !failed.length && !notRun && cases.every(c => !c.observed && !c.interrupted)
    for (const item of failed) log(item.name + " · " + item.actual)
    return { ...base, productReplay: evidence, cases, passed, notRun,
      status: failed.length ? "fail" : passed ? "pass" : "blocked",
      scope: scope + " · " + evidence.chain + (failed.length ? " · " + failed[0].name + " 未通过" : "") }
  } catch (error) {
    const reason = signal.aborted ? "已取消" : error instanceof Error ? error.message : String(error)
    return { ...base, passed: false, status: signal.aborted ? "cancelled" : "blocked",
      cases: completed, notRun: total - completed.length, scope: scope + " · " + reason }
  }
}
type Confirm = (title: string, message: string, detail: string, action: string) => Promise<void>
export async function runReport(
  worker: Worker,
  store: Store,
  p: Project,
  kind: Kind | "replay",
  raw: unknown,
  signal: AbortSignal,
  confirm: Confirm,
  log: (s: string) => void,
  progress?: (v: BenchProgress) => void
) {
  const id = randomUUID(),
    dir = store.folder(p),
    time = new Date().toISOString()
  const source = await sourceHash(worker, p, signal)
  const b = store.lastBuild(p)
  const completed: Check[] = []
  let replayId: string | undefined
  let parameters: Bench | { negative?: boolean }
  let result: Report
  if (kind === "bench" || kind === "simulation") {
    const a = parsePlan(kind, raw)
    const t = current(p)
    if (a.retestOf) {
      const previous = store.report(p, a.retestOf)
      const original = previous.parameters
      if (
        previous.type !== kind ||
        !original ||
        !("port" in original) ||
        fingerprint({ ...a, injection: original.injection }) !== previous.planHash ||
        (fingerprint(a) !== previous.planHash &&
          !(
            original.injection &&
            original.injection.fault !== "normal" &&
            a.injection?.fault === "normal" &&
            a.injection.at === 1 &&
            a.injection.delayMs === original.injection.delayMs
          ))
      )
        throw Error("重测必须使用同一目标、仪表和用例参数。更改计划请另行运行")
    }
    parameters = a
    const count = total(a)
    let pending: Check | undefined
    try {
      if (kind === "bench") {
        const run=inExecution()
        const generation=run?.scopeGeneration??0
        if(run)await grantCheck(sha(JSON.stringify(["bench",p.token,p.active,a,source])))
        replayId = await requireCurrentReplay(worker, p, source, store.lastReplay(p), b, q => store.lastBuild(q))
        await confirm(
          tr("实物仪表测试", "Instrument Test"),
          tr("已核对设备、规程和运行状态，允许读取？", "Have you verified the device, procedure and operating state and authorized the read?"),
          [
            p.title + " · " + t.label + " · " + t.backend,
            a.device + " · " + a.procedure,
            a.port + " · " + a.baud + tr(" 8N1 · 站号 ", " 8N1 · Unit ID ") + a.unit,
            tr("功能码 03 · 共 " + count + " 次请求，首次异常即停止", `Function 03 · ${count} requests. Stop at the first error.`),
            ...[a, ...(a.additional || [])].map(
              (v) =>
                "0x" +
                v.address.toString(16).toUpperCase() +
                " · " +
                (v.observe ? tr("仅观察", "Observe only") : v.expected + " ± " + (v.tolerance || 0)) +
                " · " +
                v.times +
                tr(" 次 · ", " reads · ") +
                v.timeout +
                " ms"
            ),
            tr("板上固件标识（人工填写） ", "Board firmware ID (entered manually) ") + (a.firmware || tr("未知", "Unknown")),
            tr("不写寄存器，不下载固件。板上版本未独立核验。", "No register writes or firmware downloads. The firmware version on the board has not been independently verified.")
          ].join("\n"),
          tr("连接并读取", "Connect and Read")
        )
        if (source !== (await sourceHash(worker, p, signal))) throw Error("工程已变化，请重新核对")
        if (productCode(p) && replayId !== await requireCurrentReplay(worker, p, source, store.lastReplay(p), b, q => store.lastBuild(q)))
          throw Error("确认期间回归记录已变化，请重新核对")
        if(run){
          coreApproval(true,false,generation)
          await dispatchCore()
          signal.throwIfAborted()
        }
      }
      const resource = kind === "bench" ? "Serial " + a.port : "Simulation " + store.key(p) + " " + p.active
      result = await usingResource(resource, p, () =>
        worker.run<Report>(kind, a, signal, (row) => {
          if (row && typeof row === "object" && "pending" in row) {
            pending = check.parse(row.pending)
            progress?.({ kind, total: count, row: pending, pending: true })
            return
          }
          const item = check.parse(row)
          pending = undefined
          completed.push(item)
          progress?.({ kind, total: count, row: item })
          log(item.name + " · " + item.input + " → " + item.actual + " · " + item.elapsedMs + " ms")
        })
      )
      const rows = z.array(check).max(count).parse(result.cases)
      if (
        result.type !== kind ||
        !rows.length ||
        rows.length + (result.notRun || 0) !== count ||
        (result.passed && (rows.length !== count || rows.some((r) => !r.ok || r.observed)))
      )
        throw Error("测试服务返回的通道或用例数量与计划不一致")
      result.cases = rows
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e)
      const status = signal.aborted || detail === "已取消" ? "cancelled" : "blocked"
      if (pending) {
        const issue = pending.tx ? pending.actual + "时中断" : "发送中断，无法确认已发字节数"
        completed.push({ ...pending, ok: false, interrupted: true, issue, actual: issue })
      }
      result = {
        type: kind,
        passed: false,
        plan: "RTU-03-v2",
        status,
        scope:
          (kind === "simulation" ? "软件模拟 · " : "实物测试 · ") +
          (status === "blocked"
            ? "测试受阻 · " + detail
            : completed.length
              ? "已停止后续请求"
              : "已取消，未开始收发"),
        cases: completed,
        notRun: Math.max(0, count - completed.length)
      } as Report
    }
    result.planHash = fingerprint(a)
    result.retestOf = a.retestOf
    if (result.notRun) {
      const cause =
        result.status === "cancelled" ? "取消后停止" : result.status === "blocked" ? "任务受阻" : "前序用例失败"
      result.skipped = [a, ...(a.additional || [])]
        .flatMap((v, index) =>
          Array.from({ length: v.times }, (_, j) => ({
            step: index + 1,
            attempt: j + 1,
            address: v.address,
            reason: cause
          }))
        )
        .slice(result.cases.length)
    }
  } else if (productCode(p)) {
    parameters = z.object({ negative: z.literal(false).optional() }).parse(raw)
    result = await runProduct(worker, store, p, source, signal, log) as Report
  } else {
    parameters = z.object({ negative: z.boolean().optional() }).parse(raw)
    result = await worker.run<Report>("replay", parameters, signal)
    const t = p.targets.find((t) => t.id === p.active)
    if (t?.groups.some((g) => g.files.includes("App工程/bsp/src/Bsp_User.c"))) {
      try {
        const host = await worker.run<NonNullable<Report["hostCheck"]>>("hostCheck", { root: p.root }, signal)
        result.hostCheck = host
        if (host.case) {
          result.cases.push(host.case)
          result.passed = result.passed && host.case.ok
          result.scope += " · 已运行 BSP 主机 CRC"
        } else {
          result.scope += " · CRC 受阻，" + (host.blocked || "未完成检测")
          result.status = "blocked"
          result.passed = false
          result.notRun = 1
        }
      } catch (e) {
        result.status = signal.aborted ? "cancelled" : "blocked"
        result.passed = false
        result.notRun = 1
        result.scope += " · CRC 主机测试 " + String(e)
      }
    }
    if (source !== (await sourceHash(worker, p, signal))) {
      result.passed = false
      result.status = "blocked"
      result.scope += " · 执行期间源码已改变，请重测"
    }
  }
  const linked = kind === "replay" && b?.passed && b.source === source && b.outputs.length ? b : undefined
  Object.assign(result, {
    id,
    time,
    completedAt: new Date().toISOString(),
    uid: p.uid,
    root: p.root,
    target: p.active,
    generation: p.token,
    source,
    binding: kind === "bench" ? "unverified" : "model",
    file: path.join(dir, "reports", id + ".json"),
    parameters,
    buildId: linked?.id,
    firmwareHash: linked?.outputs[0]?.hash,
    replayId,
    config: linked?.config,
    status: result.status || (result.passed ? "pass" : "fail")
  })
  // 同一轮双固件回放在两个目标下均可查，分别绑定各自构建。失败也须覆盖旧结论。
  if (kind === "replay" && productCode(p)) {
    let pair
    try { pair = replayPair(p) } catch { /* 无有效配对时仅记录当前目标受阻 */ }
    if (pair) {
      const other = { ...p, active: p.active === pair.app.id ? pair.iap.id : pair.app.id }
      const peer = store.lastBuild(other)
      const peerId = randomUUID()
      store.recordPair(p, result, other, { ...result, id: peerId, target: other.active,
        file: path.join(store.folder(other), "reports", peerId + ".json"),
        buildId: peer?.id, firmwareHash: peer?.outputs[0]?.hash, config: peer?.config })
      return result
    }
  }
  store.record(p, "test", result)
  return result
}
