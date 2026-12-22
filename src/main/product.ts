import path from "node:path"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import type { Project } from "../shared/types"
import type { CopyRecord, Protection, ProductDraft, StagedProduct } from "../shared/product"
import type { Worker } from "./tools"
import type { Store } from "./store"

// 直接打开原生工程时不从其他工程借用上次目标，也不在 APP 和 IAP 间猜测。
export function initialTarget(p: Project, stored: string, fixture: boolean) {
  if (p.product?.selectionBlocked) return ""
  const file = p.file.toLowerCase().replace(/(^|\/)cmakelists\.txt$/, "$1cmakepresets.json")
  const native = /\.(?:uvprojx?|json)$/i.test(file)
  const direct = p.targets.filter((t) => t.project.toLowerCase() === file)
  const choices = direct.length || native ? direct : p.targets
  if (stored && choices.some((t) => t.id === stored)) return stored
  if (choices.length === 1) return choices[0].id
  if (fixture) return choices.find((t) => t.backend === "GCC")?.id || ""
  const bindings = p.product?.bindings.filter((b) => choices.some((t) => t.id === b.targetId)) || []
  if (bindings.length !== choices.length || new Set(bindings.map((b) => b.role)).size !== 1) return ""
  const primary = bindings.filter((b) => b.primary)
  return primary.length === 1 ? primary[0].targetId : ""
}

type Confirm = (title: string, message: string, details: string, action: string) => Promise<void>
type Saved = { id: string; digest: string; time: string; files: number; bytes: number }
const protection = z.object({
  files: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  digest: z.string().regex(/^[0-9a-f]{64}$/)
})
const copyId = z.string().regex(/^[0-9a-f]{32}$/)
const receipt = protection.extend({ id: copyId })
const field = z.string().trim().min(1).max(256)
const target = z.string().max(2048).optional()
export const productOptions = z.strictObject({
  name: field,
  model: field,
  chip: field,
  description: field,
  hardwareVersion: z.string().trim().max(256).optional(),
  primary: z.strictObject({ app: target, iap: target }).optional()
})

// 目的地由主进程固定，页面只传已预览的摘要或本工作副本已登记的备份 ID。
export async function productAction(
  p: Project,
  store: Store,
  worker: Worker,
  op: string,
  raw: unknown,
  confirm: Confirm,
  signal: AbortSignal
): Promise<CopyRecord | CopyRecord[] | Protection | ProductDraft | StagedProduct> {
  const folder = path.join(store.folder(p), "backups", "project")
  const key = "product/copies/" + store.key(p)
  const history = store.get<Saved[]>(key, [])
  const locate = (item: Saved) => ({ ...item, folder: path.join(folder, copyId.parse(item.id)) })
  if (op === "copyHistory") return history.map(locate)
  const input = { root: p.root, folder, uid: p.uid }
  if (op === "productDraft" || op === "productStage") {
    const request = {
      root: p.root,
      entry: p.entry,
      uid: p.uid,
      options: productOptions.parse((raw as { options?: unknown })?.options)
    }
    const preview = await worker.run<ProductDraft>("productDraft", request, signal)
    if (op === "productDraft") return preview
    const { id, digest } = z.strictObject({ options: productOptions, id: copyId, digest: protection.shape.digest }).parse(raw)
    const copy = history.find((c) => c.id === id)
    if (!copy || preview.digest !== digest) throw Error("副本或配置预览已变化，请重新核对。")
    const destination = path.join(store.data, "staging", "副本-" + randomUUID().slice(0, 8), path.basename(p.root))
    await confirm(
      "生成工程副本",
      "用已核验的备份生成一份独立工程？",
      [
        p.root,
        "备份于 " + new Date(copy.time).toLocaleString("zh-CN"),
        "只更新新副本中的 " + preview.manifest + "，排除版本库管理文件。不会改写原工程、编译或执行构建脚本。",
        "新副本位置 " + destination
      ].join("\n"),
      "生成副本"
    )
    return worker.run<StagedProduct>(
      "productStage",
      {
        ...request,
        destination,
        digest,
        id,
        folder,
        backupDigest: copy.digest
      },
      signal
    )
  }
  if (op === "copyVerify") {
    const { id } = z.strictObject({ id: copyId }).parse(raw)
    const copy = history.find((c) => c.id === id)
    if (!copy) throw Error("本工程没有登记此备份。")
    const checked = receipt.parse(
      await worker.run("copyVerify", { ...input, id, digest: copy.digest }, signal)
    )
    if (
      checked.id !== id ||
      checked.digest !== copy.digest ||
      checked.files !== copy.files ||
      checked.bytes !== copy.bytes
    )
      throw Error("副本与创建记录不一致，请保留现场并核查。")
    return locate(copy)
  }
  const preview = protection.parse(await worker.run("copyPreview", input, signal))
  if (op === "copyPreview") return preview
  const { digest } = z.strictObject({ digest: protection.shape.digest }).parse(raw)
  if (digest !== preview.digest) throw Error("工程内容已变化，请重新预览。")
  await confirm(
    "备份工程",
    "将磁盘上的整个工程复制到本机独立目录？",
    [
      p.root,
      preview.files + " 个文件，共 " + preview.bytes.toLocaleString("zh-CN") + " 字节",
      "包括隐藏文件、历史和可能含敏感数据的本机资料，不含未保存的编辑内容。请妥善保管。",
      "备份位置 " + folder
    ].join("\n"),
    "创建备份"
  )
  const result = receipt.parse(await worker.run("copyCreate", { ...input, digest }, signal))
  if (result.digest !== digest || result.files !== preview.files || result.bytes !== preview.bytes)
    throw Error("副本校验结果与预览不符，未登记为可用备份。")
  const record = { ...result, time: new Date().toISOString() }
  store.set(key, [record, ...history])
  return locate(record)
}
