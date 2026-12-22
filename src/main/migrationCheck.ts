import type { Project } from "../shared/types"
import { productOrder } from "../shared/keil"
import { roleLabel, type MigrationCheck } from "../shared/product"
import { productCode, replayVerdict } from "../shared/productReplay"
import { build, buildKey, sourceHash, trustKey, validateBuild, validateTarget } from "./build"
import { requireCurrentReplay, runReport } from "./reports"
import { usingResource } from "./resources"
import type { Store } from "./store"
import type { Worker } from "./tools"
import type { KeilBuildPort } from "./keilDriver"

type Confirm = (title: string, message: string, details: string, action: string) => Promise<void>

// 调用方从本次迁移回执重新解析副本。构建授权不沿用来源工程，也不切换当前工作区。
export async function checkMigration(
  p: Project, worker: Worker, store: Store, signal: AbortSignal, confirm: Confirm, driver: KeilBuildPort
): Promise<MigrationCheck[]> {
  signal.throwIfAborted()
  if (p.product?.schema !== 2 || p.product.selectionBlocked || p.product.identityBlocked ||
      !p.targets.length || p.issues.length)
    throw Error("请核对迁移副本的产品清单和构建目标。")
  const targets = productOrder({ ...p, active: p.active || p.targets[0].id }).map(t => {
    // 迁移副本的编译检查只走 Keil（AC5）执行链；旧工程的 GCC/CMake 仅作只读解析与迁移。
    if (t.backend !== "AC5") throw Error("迁移构建验证仅支持 AC5 工具链：" + t.backend)
    validateTarget(p, t, "rebuild")
    const scope = { ...p, active: t.id }
    const label = roleLabel(p.product, t)
    const detail = [
      [t.backend, label, t.device, t.project, t.preset].filter(Boolean).join(" · "),
      ...t.hooks.map(h => "自定义命令 " + h)
    ].join("\n")
    return { scope, label, detail, chain: t.backend, trustedKey: trustKey(scope) }
  })
  const code = productCode(p)
  const source = await sourceHash(worker, p, signal)
  await confirm(
    "验证迁移副本",
    "信任所列目标和自定义命令并重新构建？",
    [
      p.root,
      ...targets.map(t => t.detail),
      "仅在此副本中重新构建，可能执行工程脚本。请先核对命令。不会连接实物或发布。",
      code ? "随后执行 " + code + " 同工具链 APP 与 IAP 离线回归。" : "该产品暂无专属回归计划，仅验证构建。"
    ].join("\n\n"),
    "信任并验证副本"
  )
  signal.throwIfAborted()
  return usingResource("Build " + p.root, p, async () => {
    // 确认期间任一目标或源码变化，须在执行第一条工程命令前停止。
    for (const t of targets) {
      if (await buildKey(worker, t.scope, signal) !== t.trustedKey)
        throw Error("副本构建配置已变更，请重新确认。")
    }
    const unchanged = async () => {
      signal.throwIfAborted()
      if (source !== await sourceHash(worker, p, signal))
        throw Error("副本源码已变更，请重新核对后验证。")
    }
    const checks: MigrationCheck[] = []
    for (const chain of new Set(targets.map(t => t.chain))) {
      const group = targets.filter(t => t.chain === chain)
      const row: MigrationCheck = { chain, builds: [], verdict: "未验证", passed: 0, total: 0, detail: "" }
      checks.push(row)
      const failures: string[] = []
      for (const { scope, trustedKey, label } of group) {
        await unchanged()
        const record = await build({
          worker, signal, p: scope, dir: store.folder(scope), trustedKey, driver,
          emit: () => {}
        }, "rebuild")
        store.record(scope, "build", record)
        signal.throwIfAborted()
        row.builds.push(label + (record.passed ? " 构建通过，" + record.warnings + " 条警告" : " 构建失败"))
        if (!record.passed) { failures.push(label + " 构建日志 " + record.logFile); break }
        else await validateBuild(worker, scope, record)
      }
      if (failures.length) {
        row.verdict = "未通过"
        row.detail = "构建失败，未运行产品回归。" + failures.join("。")
        continue
      }
      if (!code) {
        row.detail = "已核对构建产物，该产品暂无专属回归计划。"
        continue
      }
      const { scope } = group[0]
      await unchanged()
      const report = await runReport(worker, store, scope, "replay", {}, signal,
        async () => { throw Error("副本验证仅允许离线回归") }, () => {})
      signal.throwIfAborted()
      row.verdict = replayVerdict(report)
      row.passed = report.cases.filter(c => c.ok && !c.interrupted && !c.observed).length
      row.total = report.cases.length + (report.notRun || 0)
      const failure = report.cases.find(c => !c.ok)
      row.detail = failure ? report.scope + "，预期 " + failure.expected + "，实际 " + failure.actual : report.scope
      if (row.verdict === "已通过")
        await requireCurrentReplay(worker, scope, source, report, store.lastBuild(scope), q => store.lastBuild(q))
    }
    await unchanged()
    return checks
  })
}
