import { validateBuild } from "./build"
import type { Worker } from "./tools"
import type { Build, Project, Report } from "../shared/types"
import { productCode, productPlan, replayPair, type ReplayEvidence } from "../shared/productReplay"

export type ReadBuild = (q: Project) => Build | undefined

// 重读两个目标的构建记录并校验磁盘文件。配套固件单独重编译也会使旧报告失效。
export async function verifiedPair(worker: Worker, p: Project, source: string, latest: ReadBuild) {
  const pair = replayPair(p)
  async function read(role: "app" | "iap") {
    const scope = { ...p, active: pair[role].id }
    const build = latest(scope)
    try {
      if (!build?.passed || build.cancelled || !["build", "rebuild"].includes(build.action) || build.source !== source)
        throw Error("请先构建当前源码的 " + pair.chain + " 目标")
      const file = await validateBuild(worker, scope, build)
      return { file, build, ref: { target: scope.active, buildId: build.id, hash: build.outputs[0].hash } }
    } catch (error) {
      throw Error(role.toUpperCase() + " · " + (error instanceof Error ? error.message : String(error)))
    }
  }
  const [app, iap] = await Promise.all([read("app"), read("iap")])
  const evidence: ReplayEvidence = { code: productCode(p)!, chain: pair.chain, app: app.ref, iap: iap.ref }
  return { app, iap, evidence }
}

export function sameEvidence(a: ReplayEvidence | undefined, b: ReplayEvidence) {
  return a?.code === b.code && a.chain === b.chain && (["app", "iap"] as const).every(role =>
    a[role]?.target === b[role].target && a[role]?.buildId === b[role].buildId && a[role]?.hash === b[role].hash)
}

export async function verifyEvidence(worker: Worker, p: Project, source: string, report: Report, latest: ReadBuild) {
  const code = productCode(p)
  if (!code) return
  if (report.plan !== productPlan(code) || !report.productReplay)
    throw Error("需要 " + code + " 产品专属回归，通用模型不能代替")
  const { evidence } = await verifiedPair(worker, p, source, latest)
  if (!sameEvidence(report.productReplay, evidence)) throw Error("APP 或 IAP 构建已变化，请重新运行产品回归")
}
