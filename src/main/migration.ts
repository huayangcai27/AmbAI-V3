import path from "node:path"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import type { Project } from "../shared/types"
import type { CopyRecord, MigrationPlan, MigrationResult, ProductOptions } from "../shared/product"
import { productAction, productOptions } from "./product"
import { checkMigration } from "./migrationCheck"
import { withWorkspace } from "./workspaceLocks"
import type { Store } from "./store"
import type { Worker } from "./tools"
import type { KeilBuildPort } from "./keilDriver"

type Confirm = (title: string, message: string, details: string, action: string) => Promise<void>
type Saved = MigrationResult & { manifest: string; inventory: string }
type Input = { root: string; uid: string; folder: string; id: string; backupDigest: string; destination: string }
const name = z.string().min(1).max(255).refine(s =>
  s === s.trim() && !/^\.(svn|ambai|git)$/i.test(s) && !/[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(s) &&
  !/^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]) *(\.|$)/i.test(s), "请填写有效的新目录名，不要输入路径")
const selection = z.object({ id: z.string().regex(/^[a-f0-9]{32}$/), name })

// 页面只持有预览凭据。父目录由原生对话框选择，来源和已生成的副本均按当前工程隔离。
export function migrationSession(store: Store, worker: Worker, confirm: Confirm,
  choose: (title: string) => Promise<string>, staged: Set<string>, identities: Map<string, Pick<Project, "root" | "uid">>,
  driver: KeilBuildPort) {
  let preview: { token: string; plan: MigrationPlan; input: Input & { options: ProductOptions } } | undefined
  return async (p: Project, op: string, raw: unknown, signal: AbortSignal) => {
    const key = "product/migrated/" + store.key(p)
    if (op === "migrationApply") {
      const { digest } = z.strictObject({ digest: z.string().length(64) }).parse(raw)
      if (!preview || p.token !== preview.token || preview.plan.digest !== digest)
        throw Error("请在当前工程重新预览迁移方案。")
      const { plan, input } = preview
      await confirm("生成迁移副本", "按预览生成独立工程并检查引用？",
        [p.root, "新目录 " + plan.destination, plan.targets.join("、"),
          plan.files + " 个文件，" + plan.moves + " 个路径变更，" + plan.adapted.length + " 项配置或引用适配。",
          "仅从已核验的备份读取文件，不复制 SVN 管理数据，不执行构建。"].join("\n"), "生成迁移副本")
      signal.throwIfAborted()
      const result = await worker.run<Saved>("migrationApply", { ...input, confirm: digest }, signal)
      preview = undefined
      store.set(key, result)
      staged.add(result.entry)
      identities.set(result.entry, { root: result.destination, uid: p.uid })
      return result
    }
    if (op === "migrationLast" || op === "migrationCheck") {
      const saved = store.get<Saved | null>(key, null)
      if (op === "migrationLast") {
        if (saved) {
          identities.set(saved.entry, { root: saved.destination, uid: p.uid })
          staged.add(saved.entry)
        }
        return saved
      }
      if (!saved || z.strictObject({ entry: z.string() }).parse(raw).entry !== saved.entry)
        throw Error("请先在本工程生成迁移副本。")
      const copy = await worker.run<Project>("inspect", { entry: saved.entry }, signal)
      if (copy.uid !== p.uid || copy.root !== saved.destination || copy.entry !== saved.entry)
        throw Error("迁移入口或工程身份已变更。")
      return withWorkspace(copy, async () => {
        const fresh = await worker.run<Project>("migrationInspect", { ...saved, root: p.root, uid: p.uid }, signal)
        return checkMigration({ ...fresh, token: randomUUID() }, worker, store, signal, confirm, driver)
      })
    }
    const recovery = op === "copyRecover"
    const { id, name: folderName } = selection.parse(raw)
    const history = await productAction(p, store, worker, "copyHistory", {}, confirm, signal) as CopyRecord[]
    const backup = history.find(item => item.id === id)
    if (!backup) throw Error("请选择当前工程已登记的完整备份。")
    const parent = await choose(recovery ? "选择完整恢复副本的上级目录" : "选择迁移副本的上级目录")
    signal.throwIfAborted()
    const input = { root: p.root, uid: p.uid, folder: path.dirname(backup.folder), id,
      backupDigest: backup.digest, destination: path.join(parent, folderName) }
    if (recovery) {
      const plan = await worker.run<{destination: string; token: string; files: number}>("copyRecover", input, signal)
      await confirm("完整恢复", "将备份恢复到一个新目录？", [
        p.root, "备份于 " + new Date(backup.time).toLocaleString("zh-CN"),
        "恢复至 " + plan.destination, plan.files + " 个文件，包括备份中的本机资料和 SVN 管理数据。",
        "仅恢复文件和目录，不覆盖原工程，不连接服务器。"].join("\n"), "恢复到新目录")
      signal.throwIfAborted()
      return worker.run("copyRecover", { ...input, confirm: plan.token }, signal)
    }
    const { options } = selection.extend({ options: productOptions }).strict().parse(raw)
    const request = { ...input, options }
    const plan = await worker.run<MigrationPlan>("migrationPreview", request, signal)
    preview = { token: p.token, plan, input: request }
    return plan
  }
}
