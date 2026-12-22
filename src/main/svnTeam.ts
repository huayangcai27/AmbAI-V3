import fs from "node:fs"
import path from "node:path"
import { z } from "zod"
import type { Project } from "../shared/types"
import type { TeamPreview, TeamComparison } from "../shared/svn"
import { inside, sha } from "./files"
import { digest, repositoryUrl, revision, Versions } from "./svn"
import { needed, type Worker } from "./tools"
import type { Store } from "./store"

type Confirm = (title: string, message: string, detail: string, action: string) => Promise<void>
type Scan = Omit<TeamPreview, "ticket" | "last">
const folder = z.string().trim().min(1).max(120).refine(name =>
  !/[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(name) && !name.startsWith(".") &&
  !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name), "请填写有效的新目录名")

export async function checkoutTeam(worker: Worker, store: Store, parent: string,
  raw: unknown, confirm: Confirm, signal: AbortSignal, current?: Project) {
  const input = z.strictObject({ url: z.string().max(2048), name: folder, revision: revision.optional() }).parse(raw)
  const url = repositoryUrl(input.url)
  if (!url) throw Error("请填写 SVN 工程目录地址")
  const root = fs.realpathSync.native(parent)
  const dest = path.join(root, input.name)
  if (root.startsWith("\\\\") || inside(store.data, dest) || (current && inside(current.root, dest)) ||
      fs.existsSync(dest)) throw Error("请选择工程和应用数据目录以外的全新本机目录")
  await confirm("检出 SVN 工程", "检出到新目录？", [
    url, input.revision ? "r" + input.revision : "最新修订", dest,
    "不下载外部引用，不执行构建脚本，不上传文件。"
  ].join("\n"), "检出")
  return worker.run<string>("svnTeam", {
    ...input, action: "checkout", url, root, exe: needed(worker.tools.svn, "Subversion")
  }, signal)
}

export class Team {
  constructor(private worker: Worker, private store: Store, private p: Project,
    private versions: Versions, private signal: AbortSignal) {}

  private get key() { return "svn/team/" + this.store.key(this.p) }
  private run<T>(action: string, args: object = {}) {
    return this.worker.run<T>("svnTeam", {
      action, root: this.p.root, exe: needed(this.worker.tools.svn, "Subversion"), ...args
    }, this.signal)
  }

  private async review(expected?: string) {
    const result = await this.run<Scan>("preview", { history: expected === undefined })
    const local = await this.versions.status()
    const covered = new Set(local.snapshot?.files.map(f => f.path))
    for (const item of local.changes) {
      if (item.current) covered.add(item.path)
      else covered.delete(item.path)
    }
    for (const row of result.rows) {
      // 更新前核对远端身份。入口增删、替换及旧身份迁移留给用户单独核对。
      if (row.incoming && /^(?:[^/]+\.ambaiproj|\.ambai\/project-identity\.json)$/i.test(row.file)) {
        if (!row.both && row.incoming === "modified" && row.file === this.p.product?.manifest) {
          const change = await this.run<TeamComparison>("compare", { file: row.file, stamp: result.stamp })
          const productId = (content: string) => {
            try { return JSON.parse(content)?.project_id?.toLowerCase() } catch { return undefined }
          }
          if (productId(change.local) === this.p.uid && productId(change.incoming || "") === this.p.uid) continue
        }
        result.blocked.push(row.file)
      }
      if (row.both && (!covered.has(row.file) || !/\.(c|cc|cpp|h|hpp|s|asm|inc|txt|md|cmake)$/i.test(row.file)))
        result.blocked.push(row.file)
    }
    result.blocked = [...new Set(result.blocked)]
    const ticket = sha(JSON.stringify([this.store.key(this.p), this.p.active, local.digest, result.stamp]))
    if (expected !== undefined && ticket !== expected) throw Error("本地或服务器状态已变化，请重新预览")
    return { view: { ...result, ticket, last: this.store.get<string>(this.key, "") }, local, covered }
  }

  async preview(): Promise<TeamPreview> {
    return (await this.review()).view
  }
  async compare(raw: unknown) {
    const input = z.strictObject({ ticket: digest, file: z.string().min(1) }).parse(raw)
    const { view } = await this.review(input.ticket)
    if (!view.rows.some(r => r.file === input.file)) throw Error("请选择当前预览中的文件")
    return this.run<TeamComparison>("compare", { file: input.file, stamp: view.stamp })
  }

  async apply(raw: unknown, confirm: Confirm, protect: () => Promise<void>) {
    const { ticket, file } = z.strictObject({ ticket: digest, file: z.string().min(1).optional() }).parse(raw)
    const { view, covered } = await this.review(ticket)
    const affected = view.rows.filter(r => r.incoming)
    const both = affected.filter(r => r.both)
    if (file) {
      if (!covered.has(file) || !view.rows.some(r => r.file === file && r.local === "conflicted"))
        throw Error("请核对待解决文件及本地版本保护范围")
      await this.run("validateMerge", { file, stamp: view.stamp })
    } else if (view.blocked.length || !affected.length) throw Error("请先处理阻塞项或重新预览")
    await protect()
    await confirm(file ? "解决 SVN 冲突" : "更新 SVN 工程",
      file ? "已人工合并并保存，确认采用工作文件？" : "更新到服务器 r" + view.head + "？",
      [view.url, this.p.root, file || affected.length + " 项服务器变化",
        ...both.map(r => "双方修改 · " + r.file),
        file ? "SVN 将移除冲突标记状态及冲突辅助文件。请先核对编辑结果。" :
          "先建立本地 SVN 恢复点。双方修改由 SVN 三方合并，冲突保留供人工处理。不会提交服务器。"
      ].join("\n"), file ? "确认已解决" : "更新工作副本")
    // 确认窗口停留期间，其他 SVN 客户端或编辑器可能已经改变工作文件。
    const { local } = await this.review(ticket)
    await protect()
    const saved = local.head && !local.changes.length ? local :
      await this.versions.save(local.digest, file ? "解决冲突前 · " + file : "更新前 · 服务器 r" + view.head)
    if (!saved.head || saved.changes.length) throw Error("未能确认本地 SVN 恢复点，更新已停止")
    await protect()
    const after = await this.run<Scan>(file ? "resolve" : "update", { file, stamp: view.stamp })
    const conflicts = after.rows.filter(r => r.local === "conflicted").length
    const summary = (file ? "已确认合并 " + file : "已更新至 r" + after.base) +
      " · 本地恢复点 r" + saved.head + " · " + conflicts + " 项冲突"
    this.store.set(this.key, summary)
    const project = await this.worker.run<Project>("inspect", { entry: this.p.entry }, this.signal)
    if (project.uid !== this.p.uid || project.root !== this.p.root || project.product?.identityBlocked)
      throw Error(summary + "。工程身份变化，请重新打开并核对。")
    return { project, summary }
  }
}
