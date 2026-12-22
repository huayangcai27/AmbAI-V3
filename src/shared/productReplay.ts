import type { Project, Report, Target } from "./types"

export const planSize = { "4660": 36, "4545": 38 } as const
export type ProductCode = keyof typeof planSize
type ImageRef = { target: string; buildId: string; hash: string }
export interface ReplayEvidence {
  code: ProductCode
  chain: "AC5" | "GCC"
  app: ImageRef
  iap: ImageRef
}

export function productPlan(code: ProductCode) {
  return code + (code === "4660" ? "-双固件回归-v2" : "-双固件回归-v1")
}

// 4660 的旧固件编号仍为 4786。按清单选择适配器，切勿按文件夹前缀或固件编号猜测。
export function productCode(p: Project): ProductCode | undefined {
  const meta = p.product
  if (!meta) return
  const model = meta.model?.trim().toUpperCase(), variant = meta.description?.trim().toUpperCase()
  if (model === "AMB500" && variant === "234S") return "4660"
  if (model === "AMB100-TX" && variant === "PDU测温") return "4545"
}

export function replayPair(p: Project): { app: Target; iap: Target; chain: "AC5" | "GCC" } {
  const meta = p.product, code = productCode(p)
  const chip = code === "4660" ? "AT32F423RCT7" : "AT32F423CCT7"
  if (!code || !meta || meta.schema !== 2 || meta.chip !== chip || meta.identityBlocked || meta.selectionBlocked)
    throw Error("请核对产品清单、型号和芯片")
  const chain = p.targets.find(t => t.id === p.active)?.backend
  if (chain !== "GCC" && chain !== "AC5") throw Error("请选择 GCC 或 AC5 目标")
  function target(role: "app" | "iap") {
    const candidates = p.targets.filter(t => t.backend === chain &&
      meta!.bindings.some(b => b.role === role && b.targetId === t.id && b.source === "manifest"))
    if (candidates.length !== 1 || candidates[0].device !== chip)
      throw Error("请确认 " + chain + " 有唯一匹配芯片的 " + role.toUpperCase() + " 目标")
    return candidates[0]
  }
  const app = target("app"), iap = target("iap")
  if (app.id === iap.id || ![app.id, iap.id].includes(p.active) ||
      app.flashOrigin !== (code === "4660" ? 0x08008000 : 0x08004000) || iap.flashOrigin !== 0x08000000)
    throw Error("所选目标或 APP/IAP 分区与产品计划不匹配")
  return { app, iap, chain }
}

// 仅对照同一工作目录、产品和目标的历史回放，不把旧判据重新计入当前通过数。
export function compareReplays(current: Report, prior: Report) {
  const a=current.productReplay, b=prior.productReplay
  if(!a || !b || current.id===prior.id || current.type!=="replay" || prior.type!=="replay" ||
     !current.root || prior.root!==current.root || prior.target!==current.target || current.uid!==prior.uid ||
     a.chain!==b.chain || a.code!==b.code || a.app.target!==b.app.target || a.iap.target!==b.iap.target) return
  function index(report:Report) {
    const rows=new Map<string,Report["cases"][number]>()
    for (const c of report.cases) {
      const key=JSON.stringify([c.input,c.name])
      if(rows.has(key))return
      rows.set(key,c)
    }
    return rows
  }
  const now=index(current), then=index(prior)
  if(!now || !then) return
  const diff=[]
  for(const key of new Set([...now.keys(),...then.keys()])) {
    const next=now.get(key), old=then.get(key)
    if(next && old && next.ok===old.ok && next.observed===old.observed && next.interrupted===old.interrupted &&
       next.actual===old.actual && next.expected===old.expected) continue
    diff.push({old,next})
  }
  return {diff,policy:current.plan!==prior.plan,app:a.app.hash!==b.app.hash,iap:a.iap.hash!==b.iap.hash}
}

export function replayVerdict(report: Report) {
  const ran = report.cases.filter(c => !c.interrupted && !c.observed)
  if (ran.some(c => !c.ok) || report.status === "fail") return "未通过"
  if (!ran.length) return "未验证"
  if (!report.passed || report.notRun || ran.length !== report.cases.length ||
      (report.status && report.status !== "pass") ||
      (report.productReplay && ran.length !== planSize[report.productReplay.code])) return "部分通过"
  return "已通过"
}
