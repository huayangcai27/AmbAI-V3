import fs from "node:fs"
import { tr } from "./dialogText"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { randomUUID, createHash } from "node:crypto"
import { z } from "zod"
import { atomic, decodeBytes, ensure, inside, safe, sha } from "./files"
import { handoffFile, handoffFiles, newScriptPath, restrictedFile, versionPath } from "./handoff"
import { execute, needed, type Worker } from "./tools"
import { type Store } from "./store"
import { current, sourceHash, validateBuild } from "./build"
import { requireCurrentReplay } from "./reports"
import { prepareDelivery } from "./productDelivery"
import type { Project } from "../shared/types"
import type {
  Entry,
  Delta,
  Snapshot,
  Revision,
  LocalInfo,
  ReleasePreview,
  Receipt,
  ArchiveCheck
} from "../shared/svn"

type Confirm = (title: string, message: string, details: string, action: string) => Promise<void>
export const revision = z.number().int().positive()
export const digest = z.string().regex(/^[\da-f]{64}$/)
const legacyPath = z.string().min(1).max(768).refine(legacyEligible, "不在旧版源码范围内")
const rel = z.string().min(1).max(768).refine(inScope, "不在本地版本管理范围内")
const historicalPath = z.union([legacyPath, rel])
const message = z
  .string()
  .trim()
  .min(1, "请填写本次变更说明")
  .max(524288)
  .refine((m) => !m.includes("\0"))
const entry = z.object({ path: legacyPath, hash: digest, size: z.number().int().nonnegative() })
const schema = z.object({
  scope: z.enum(["handoff/1", "handoff/2"]).optional(),
  project: z.string(),
  rev: revision,
  target: z.string(),
  message,
  time: z.string(),
  count: z.number().int(),
  files: z.array(entry.extend({ path: historicalPath }))
})
const version = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, "版本号请使用字母、数字、点、下划线或连字符")
  .refine(
    (s) => !s.endsWith(".") && !/^(con|aux|prn|nul|com\d|lpt\d)(\.|$)/i.test(s),
    "该版本号不能用作 Windows 归档目录"
  )
export const archiveOptions = z.object({ rev: revision, version, notes: message, includeBuild: z.boolean() })
const release = z.strictObject({
  productId:z.string().optional(),
  submission:z.uuid().optional(),
  format: z.literal(1),
  version,
  notes: message,
  revision,
  target: z.string(),
  sourceDigest: digest,
  files: z.array(entry),
  artifacts: z.array(
    entry.extend({
      path: z
        .string()
        .max(255)
        .regex(/^[^/\\:*?"<>|\x00-\x1f]+\.(?:elf|axf|hex|bin|map)$/i)
    })
  ),
  build: z.string().optional(),
  replay: z.string().optional()
})
const clientFlags = ["--non-interactive", "--no-auth-cache"]
const encode = (f: string) =>
  f
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/")
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n"
function legacyEligible(f: string) {
  if (
    /[\\:\x00-\x1f?*<>|"]/.test(f) ||
    f
      .split("/")
      .some((s) => !s || s.startsWith(".") || /[. ]$/.test(s) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s))
  )
    return false
  if (
    /(?:^|\/)(?:node_modules|build|dist|target|objects|listings|__pycache__|local-data|cmake-build-[^/]*)(?:\/|$)/i.test(
      f
    )
  )
    return false
  if (
    /(?:^|\/)(?:cmakecache\.txt|cmakeuserpresets\.json|(?:[^/]*[-_.])?(?:secrets?|credentials?|passwords?|private[-_]?key|tokens?|auth|license|settings\.local)(?:[._-][^/]*)?)$/i.test(
      f
    )
  )
    return false
  return /\.(?:c|cpp|cxx|cc|h|hpp|s|asm|inc|ld|sct|icf|cmake|txt|md|ini|json|xml|uvprojx?|ambaiproj|svd|py|cfg|rs|def)$/i.test(
    f
  )
}
// Agent 副本和服务器归档沿用原有源码范围。读取旧历史时仍需兼容当时的文件名。
export function eligible(file: string) {
  return legacyEligible(file) && !restrictedFile(file)
}
function inScope(file: string) {
  return eligible(file) || handoffFile(file)
}
export function repositoryUrl(raw: string) {
  if (!raw.trim()) return ""
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw Error("请填写服务器 SVN 的完整仓库目录地址")
  }
  if (
    !["https:", "http:", "svn:"].includes(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /[\s\\@\x00-\x1f]/.test(raw.trim()) ||
    /%(?:00|2f|5c)/i.test(raw) ||
    !url.pathname.replaceAll("/", "")
  )
    throw Error("请使用不含账号、密码、查询参数的 SVN 仓库目录地址。优先使用 HTTPS")
  return url.href.replace(/\/+$/, "")
}
function describe(s: Snapshot): Revision {
  return { rev: s.rev, message: s.message, time: s.time, target: s.target, count: s.count }
}
export function delta(now: Entry[], before: Entry[]): Delta[] {
  const a = new Map(now.map((e) => [e.path, e])),
    b = new Map(before.map((e) => [e.path, e]))
  const list: Delta[] = []
  for (const file of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    const current = a.get(file),
      previous = b.get(file)
    if (current?.hash !== previous?.hash)
      list.push({ path: file, current, previous, kind: !current ? "D" : previous ? "M" : "A" })
  }
  return list
}
function readExact(root: string, e: Entry) {
  const file = versionPath(root, e.path)
  const s = fs.lstatSync(file)
  if (!s.isFile() || s.isSymbolicLink() || s.size !== e.size) throw Error("文件状态已变化 " + e.path)
  const data = fs.readFileSync(file)
  if (sha(data) !== e.hash) throw Error("文件摘要不符，请刷新 " + e.path)
  return data
}
function verifyMissing(root: string, f: string) {
  if (fs.existsSync(versionPath(root, f))) throw Error("检测到新增的同名文件，请刷新 " + f)
}
function parseRev(out: string) {
  const match = /(?:^|\s)r(\d+)\s+committed\b|Committed revision (\d+)/im.exec(out)
  return match ? Number(match[1] || match[2]) : 0
}
async function fileHash(file: string) {
  const hash = createHash("sha256")
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  return hash.digest("hex")
}
const bundle = z.object({
  format: z.literal("AmbAI-SVN-1"),
  key: digest,
  uid: z.string(),
  head: revision,
  time: z.string(),
  sha256: digest,
  bytes: z.number().int().positive()
})

// 每次提交只有一次 svnmucc 事务。临时文件名为数字，URL 按路径段编码。
export class Transaction {
  private paths = new Set<string>()
  private args: string[] = []
  private count = 0
  readonly work: string
  constructor(
    private worker: Worker,
    base: string,
    known: string[] = []
  ) {
    // svnmucc 读取 actions 仍受 Windows 路径长度限制，用原子创建的短目录保留路径余量。
    this.work = fs.mkdtempSync(path.join(ensure(base), "tx-"))
    known.forEach((p) => this.parents(p, false))
  }
  private parents(file: string, add = true) {
    const parts = file.split("/").slice(0, -1)
    let name = ""
    for (const part of parts) {
      name = (name ? name + "/" : "") + part
      if (!this.paths.has(name)) {
        this.paths.add(name)
        if (add) this.args.push("mkdir", encode(name))
      }
    }
  }
  put(file: string, data: Buffer | string) {
    this.parents(file)
    const source = String(++this.count)
    fs.writeFileSync(path.join(this.work, source), data, { flag: "wx" })
    this.args.push("put", source, encode(file))
  }
  removeVersioned(file: string) {
    this.args.push("rm", encode(file))
  }
  async commit(url: string, comment: string, baseline?: number) {
    if (!this.args.length) throw Error("没有可提交的变更")
    fs.writeFileSync(path.join(this.work, "actions"), this.args.join("\n") + "\n", { flag: "wx" })
    fs.writeFileSync(path.join(this.work, "log.txt"), comment, {flag:"wx"})
    const exe = svnTool(this.worker, "svnmucc")
    const args = [
      ...clientFlags,
      "-U",
      url,
      "-F",
      "log.txt",
      ...(baseline === undefined ? [] : ["-r", String(baseline)]),
      "-X",
      "actions"
    ]
    const r = await execute(exe, args, this.work, { timeout: 300000 })
    if (r.code) throw Error("SVN 提交未确认。请先刷新，切勿直接重复提交。\n" + (r.err || r.text).slice(-1200))
    return parseRev(r.text)
  }
  cleanup() {
    // 只移除本事务按编号创建的文件，不递归处理任何输入路径。
    for (const file of ["actions", "log.txt", ...Array.from({ length: this.count }, (_, i) => String(i + 1))]) {
      const abs = path.join(this.work, file)
      if (fs.existsSync(abs)) fs.unlinkSync(abs)
    }
    if (!fs.readdirSync(this.work).length) fs.rmdirSync(this.work)
  }
}
function svnTool(w: Worker, name: string) {
  const svn = needed(w.tools.svn, "Subversion")
  return name === "svn"
    ? svn
    : needed(path.join(path.dirname(svn), name + ".exe"), name + "（选择完整的 SVN 命令行工具目录）")
}
export class Versions {
  readonly base: string
  readonly repo: string
  readonly key: string
  private working?: {
    digest: string
    saveDigest: string
    source: Entry[]
    head: number
    selected: number
    changes: Delta[]
  }
  private reviewed?: ReleasePreview
  constructor(
    private w: Worker,
    private store: Store,
    private p: Project,
    private confirm: Confirm,
    private context: "user" | "agent" = "user"
  ) {
    this.base = path.join(store.folder(p), "svn")
    this.repo = path.join(this.base, "repository")
    this.key = "svn/" + store.key(p)
    if (inside(p.root, this.base) || inside(this.base, p.root)) throw Error("本地仓库必须和工程分开存放")
  }
  get url() {
    return this.store.get(this.key + "/url", "")
  }
  setUrl(raw: string) {
    const url = repositoryUrl(raw)
    this.reviewed = undefined
    this.store.set(this.key + "/url", url)
    return url
  }
  private async cli(tool: string, args: string[], signal?: AbortSignal) {
    const r = await execute(svnTool(this.w, tool), args, ensure(this.base), { timeout: 90000, signal })
    if (r.code) throw Error((r.err || r.text || tool + " 执行失败").slice(-1500))
    return r.text.trim()
  }
  private async youngest() {
    if (!fs.existsSync(this.repo)) return 0
    const text = await this.cli("svnlook", ["youngest", this.repo])
    if (!/^\d+$/.test(text)) throw Error("无法确认本地版本号")
    return Number(text)
  }
  private async read(rev: number) {
    const body = await this.cli("svnlook", ["cat", "-r", String(revision.parse(rev)), this.repo, "snapshot.json"])
    const data = schema.parse(JSON.parse(body))
    if (
      data.project !== this.p.uid ||
      data.rev !== rev ||
      data.files.length !== data.count ||
      new Set(data.files.map((e) => e.path.toLowerCase())).size !== data.count
    )
      throw Error("本地 SVN 清单与当前工程不一致")
    return data
  }
  async inventory() {
    const outputs = this.p.targets
      .flatMap((t) => [t.binaryDir, t.listingDir])
      .filter((d) => d && d !== ".")
      .map((d) => d.toLowerCase().replaceAll("\\", "/").replace(/\/+$/, "") + "/")
    const [sources, extra] = await Promise.all([
      this.w.run<string[]>("inventory", { root: this.p.root }),
      handoffFiles(this.p.root, outputs)
    ])
    const files = [...new Set([...sources, ...extra])].sort()
    if (files.length > 35000) throw Error("本地 SVN 清单超过 35000 个文件，请检查工程目录")
    // 正式交付只有一个同名文件组。多组时不根据时间或文件名猜测当前版本。
    const releases = new Set(
      files.filter((f) => /^release\//i.test(f) && handoffFile(f)).map((f) => f.slice(0, -4).toLowerCase())
    )
    const excluded: string[] = [],
      list: Entry[] = []
    for (const f of files) {
      const additional = handoffFile(f)
      const output = outputs.some((s) => f.toLowerCase().startsWith(s))
      if (
        (!eligible(f) && !additional) ||
        (releases.size > 1 && /^release\//i.test(f)) ||
        (output && !(additional && /^\.ambai\/build\//i.test(f)))
      ) {
        excluded.push(f)
        continue
      }
      rel.parse(f)
      const file = versionPath(this.p.root, f)
      const s = fs.lstatSync(file)
      if (!s.isFile() || s.isSymbolicLink() || s.size > 32 * 1024 * 1024)
        throw Error("请检查版本文件类型或大小 " + f)
      list.push({ path: f, hash: sha(fs.readFileSync(file)), size: s.size })
    }
    if (new Set(list.map((e) => e.path.toLowerCase())).size !== list.length)
      throw Error("本地 SVN 清单存在仅大小写不同的同名文件")
    return { list, excluded }
  }
  private async history(head: number) {
    const records: Revision[] = []
    const cache = this.key + "/history/" + this.store.get(this.key + "/import", "")
    for (let i = head; i > Math.max(0, head - 50); i--) {
      const key = cache + i
      let row = this.store.get<Revision | undefined>(key, undefined)
      if (!row) {
        row = describe(await this.read(i))
        this.store.set(key, row)
      }
      records.push(row)
    }
    return records
  }
  async status(rev?: number): Promise<LocalInfo> {
    const head = await this.youngest(),
      selected = rev ? revision.parse(rev) : head
    if (selected > head) throw Error("未找到所选本地版本")
    const { list, excluded } = await this.inventory()
    const stored = selected ? await this.read(selected) : undefined
    const active = stored?.files.filter((e) => inScope(e.path)) ?? []
    const changes = delta(list, active)
    const activeChanges = changes.length
    const snapshot =
      stored && this.context === "agent" ? { ...stored, files: active, count: active.length } : stored
    // 旧清单的本机资料可从原修订手动比较和还原。后续版本只保留原修订字节。
    if (stored && !stored.scope && this.context === "user") {
      for (const old of stored.files) {
        if (inScope(old.path)) continue
        try {
          const file = versionPath(this.p.root, old.path)
          const stat = fs.lstatSync(file, { throwIfNoEntry: false })
          if (!stat) changes.push({ path: old.path, previous: old, kind: "D" })
          else if (stat.isFile() && stat.size <= 32 * 1024 * 1024) {
            const current = { path: old.path, hash: sha(fs.readFileSync(file)), size: stat.size }
            if (current.hash !== old.hash) changes.push({ path: old.path, previous: old, current, kind: "M" })
          }
        } catch {
          // 已换为链接或不可读的旧资料保持排除，不推断为删除。
          if (!excluded.includes(old.path)) excluded.push(old.path)
        }
      }
    }
    // 旧资料仅供比较和还原。保存时只重验实际要记录的清单及所选历史。
    const saveDigest = sha(json({ head, selected, list, snapshot }))
    const digest =
      activeChanges === changes.length ? saveDigest : sha(json([saveDigest, changes.slice(activeChanges)]))
    this.working = { digest, saveDigest, source: list, head, selected, changes }
    return {
      head,
      selected,
      history: await this.history(head),
      repo: this.repo,
      url: this.url,
      changes,
      currentCount: list.length,
      excluded,
      digest,
      snapshot,
      lastArchive: this.store.get<Receipt | undefined>(this.key + "/receipt", undefined)
    }
  }
  private async recheck(ticket: string, rev?: number) {
    const state = this.working
    if (!state || state.digest !== digest.parse(ticket) || (rev !== undefined && rev !== state.selected))
      throw Error("请刷新并重新核对文件差异")
    const now = await this.status(state.selected)
    if (now.digest !== ticket && (rev !== undefined || this.working?.saveDigest !== state.saveDigest))
      throw Error("文件或版本已经变化，请刷新后重试")
    return state
  }
  private async checkIdentity(list: Entry[], checkDrafts?: () => Promise<void>) {
    const root = this.p.root
    const identityNames = () => {
      const names = fs.readdirSync(root).filter((file) => /\.ambaiproj$/i.test(file))
      const legacy = ".ambai/project-identity.json"
      if (fs.lstatSync(versionPath(root, legacy), { throwIfNoEntry: false })) names.push(legacy)
      return new Set(names.map((file) => file.toLowerCase()))
    }
    const expected = list.filter((e) => /^[^/]+\.ambaiproj$|^\.ambai\/project-identity\.json$/i.test(e.path))
    const error = "工程身份已变化或无法确认，请重新打开工程并核对本地版本"
    if (!identityNames().size) {
      // 路径身份的普通目录没有清单。全量丢失后仍允许以空现场建立恢复点。
      if (expected.length || (list.length && this.p.product && this.p.product.identity !== "path"))
        throw Error(error)
    } else {
      const current = await this.w.run<Project>("inspect", { entry: root })
      if (path.relative(root, current.root) || current.uid !== this.p.uid || current.product?.identityBlocked)
        throw Error(error)
    }
    if (checkDrafts) await checkDrafts()
    const actual = identityNames()
    if (actual.size !== expected.length || expected.some((e) => !actual.has(e.path.toLowerCase())))
      throw Error(error)
    for (const item of expected) readExact(root, item)
  }
  private async record(list: Entry[], head: number, description: string) {
    if (!list.length && !head) throw Error("没有可保存的项目源文件")
    const previous = head ? await this.read(head) : undefined
    const before = previous?.files || []
    // 旧历史中的排除项继续引用原对象，不采集当前内容，也不推断历史条目已删除。
    const retained = before.filter((e) => !inScope(e.path))
    const next = [...list, ...retained]
    const changes = delta(next, before)
    if (!changes.length && previous?.target === this.p.active) return head
    if (!fs.existsSync(this.repo)) await this.cli("svnadmin", ["create", this.repo])
    if (head !== (await this.youngest())) throw Error("本地仓库刚刚发生变化，请刷新")
    const manifest: z.infer<typeof schema> = {
      scope: "handoff/2",
      project: this.p.uid,
      rev: head + 1,
      time: new Date().toISOString(),
      target: this.p.active,
      message: message.parse(description),
      count: next.length,
      files: next
    }
    const tx = new Transaction(
      this.w,
      path.join(this.base, "staging"),
      head ? ["source/", ...before.map((e) => "source/" + e.path)] : []
    )
    try {
      tx.put("snapshot.json", json(manifest))
      // 清单只包含文件。同步移除已空的目录，否则日后加回同名路径时 mkdir 会失败。
      const directories = new Set<string>(),
        removed = new Set<string>()
      for (const item of next) {
        for (let dir = path.posix.dirname(item.path); dir !== "."; dir = path.posix.dirname(dir))
          directories.add(dir)
      }
      for (const d of changes)
        if (!d.current) {
          // 旧版已记录的资料若因命名冲突或链接而被排除，不能当作磁盘删除提交。
          if (handoffFile(d.path)) verifyMissing(this.p.root, d.path)
          let gone = d.path
          for (
            let dir = path.posix.dirname(gone);
            dir !== "." && !directories.has(dir);
            dir = path.posix.dirname(dir)
          )
            gone = dir
          if (!removed.has(gone)) {
            tx.removeVersioned("source/" + gone)
            removed.add(gone)
          }
        }
      for (const d of changes) if (d.current) tx.put("source/" + d.path, readExact(this.p.root, d.current))
      await this.checkIdentity(list)
      const rev = await tx.commit(pathToFileURL(this.repo).href, manifest.message, head)
      if ((rev && rev !== head + 1) || json(await this.read(head + 1)) !== json(schema.parse(manifest)))
        throw Error("SVN 已提交，清单回读不一致。请刷新核对")
      return head + 1
    } finally {
      tx.cleanup()
    }
  }
  async save(ticket: string, description: string) {
    const { source, head } = await this.recheck(ticket)
    const next = await this.record(source, head, description)
    if (next === head) throw Error("当前文件与最新本地版本相同")
    return this.status()
  }
  private backupFolder(chosen: string) {
    const dest = fs.realpathSync.native(chosen)
    if (dest.startsWith("\\\\") || inside(this.p.root, dest) || inside(this.base, dest))
      throw Error("请在工程和仓库之外选择本机目录")
    return dest
  }
  async backup(chosen: string, signal?: AbortSignal) {
    const parent = this.backupFolder(chosen),
      head = await this.youngest()
    if (!head) throw Error("请先保存本地版本")
    const dest = fs.mkdtempSync(
      path.join(parent, "AmbAI-SVN-" + this.store.key(this.p).slice(0, 8) + "-r" + head + "-")
    )
    const file = path.join(dest, "history.svndump")
    await this.cli("svnadmin", ["verify", "--quiet", this.repo], signal)
    await this.cli(
      "svnadmin",
      ["dump", "--quiet", "--deltas", "-r", "0:" + head, "--file", file, this.repo],
      signal
    )
    const manifest = bundle.parse({
      format: "AmbAI-SVN-1",
      key: this.store.key(this.p),
      uid: this.p.uid,
      head,
      time: new Date().toISOString(),
      sha256: await fileHash(file),
      bytes: fs.statSync(file).size
    })
    atomic(path.join(dest, "backup.json"), json(manifest))
    return { path: dest, rev: head }
  }
  async importHistory(chosen: string, signal?: AbortSignal) {
    if (fs.existsSync(this.repo)) throw Error("本地仓库已存在，不允许覆盖")
    const folder = this.backupFolder(chosen)
    const meta = safe(folder, "backup.json"),
      file = safe(folder, "history.svndump")
    if (fs.statSync(meta).size > 16384) throw Error("备份说明无效")
    const manifest = bundle.parse(JSON.parse(fs.readFileSync(meta, "utf8")))
    const relocated = manifest.key !== this.store.key(this.p)
    if (manifest.uid !== this.p.uid || (relocated &&
        (this.p.product?.identity !== "manifest" || this.p.product.identityBlocked)))
      throw Error("备份与工程身份或路径不一致")
    if (fs.statSync(file).size !== manifest.bytes || (await fileHash(file)) !== manifest.sha256)
      throw Error("备份校验失败，未导入")
    await this.confirm(
      tr("导入本地 SVN 历史", "Import Local SVN History"),
      tr("在空仓库中导入至 r" + manifest.head + " 的历史？", `Import history through r${manifest.head} into an empty repository?`),
      [
        folder,
        this.p.root,
        manifest.time,
        ...(relocated ? ["跨目录交接。将核对产品 ID 和最新修订的全部受保护文件，不继承权限和任务。"] : []),
        tr("不会改动工程文件。导入完成后可另行选择还原。", "Project files will stay unchanged. You can restore them separately after the import.")
      ].join("\n"),
      tr("导入本地历史", "Import Local History")
    )
    const temp = path.join(this.base, "restore-" + randomUUID())
    await this.cli("svnadmin", ["create", temp], signal)
    await this.cli("svnadmin", ["load", "--quiet", "--file", file, temp], signal)
    await this.cli("svnadmin", ["verify", "--quiet", temp], signal)
    const head = Number(await this.cli("svnlook", ["youngest", temp], signal))
    const snapshot = schema.parse(JSON.parse(await this.cli("svnlook", ["cat", temp, "snapshot.json"], signal)))
    if (
      head !== manifest.head ||
      snapshot.rev !== head ||
      snapshot.project !== this.p.uid ||
      (await fileHash(file)) !== manifest.sha256
    )
      throw Error("导入核验失败，原工程未动")
    if (relocated) {
      const { list } = await this.inventory()
      if (!list.length || delta(list, snapshot.files.filter(e => inScope(e.path))).length)
        throw Error("当前工程与交接版本的受保护文件不同，未导入。请检出对应修订后重试。")
      await this.checkIdentity(list)
    }
    if (fs.existsSync(this.repo)) throw Error("本地仓库已存在，不允许覆盖")
    signal?.throwIfAborted()
    fs.renameSync(temp, this.repo)
    this.store.set(this.key + "/import", randomUUID() + "/")
    return this.status()
  }
  private async checkout(rev: number) {
    const snapshot = await this.read(rev)
    const dir = path.join(this.base, "exports", "r" + rev)
    const destination = path.join(dir, "source")
    if (!fs.existsSync(destination)) {
      const tmp = path.join(ensure(dir), "pending-" + randomUUID())
      await this.cli("svn", [
        "export",
        ...clientFlags,
        "--ignore-externals",
        "--ignore-keywords",
        "-q",
        "-r",
        String(rev),
        pathToFileURL(this.repo).href + "/source@" + rev,
        tmp
      ])
      for (const e of snapshot.files) readExact(tmp, e)
      fs.renameSync(tmp, destination)
    }
    return { snapshot, dir: destination }
  }
  async diff(rev: number, file: string, ticket: string) {
    const row = this.working
    const name = historicalPath.parse(file)
    const d = row?.changes.find((change) => change.path === name)
    if (!d || !row || row.selected !== rev || row.digest !== ticket) throw Error("请刷新并选择变更文件")
    const binary = /\.(?:schdoc|pdf|docx?|xlsx?|pptx?|rtf|png|jpe?g|bin)$/i.test(file)
    const describeFile = (root: string, item: Entry) => {
      const bytes = readExact(root, item)
      if (!binary && bytes.length <= 8 * 1024 * 1024) return decodeBytes(bytes)
      return {
        text: item.size + tr(" 字节", " bytes") + "\nSHA-256 " + item.hash,
        encoding: tr("文件摘要", "File digest")
      }
    }
    const older = d.previous ? describeFile((await this.checkout(rev)).dir, d.previous) : undefined
    const newer = d.current ? describeFile(this.p.root, d.current) : undefined
    return {
      original: older?.text || "",
      candidate: newer?.text || "",
      encoding: [older?.encoding, newer?.encoding].filter(Boolean).join(" → ")
    }
  }

  async restore(ticket: string, rev: number, files: string[], checkDrafts?: () => Promise<void>) {
    const state = await this.recheck(ticket, revision.parse(rev))
    const wanted = new Set(z.array(historicalPath).nonempty().max(35000).parse(files))
    const rows = state.changes.filter((c) => wanted.has(c.path))
    if (rows.length !== wanted.size) throw Error("选中范围与差异不一致")
    const dst = this.p.root
    const { dir, snapshot } = await this.checkout(rev)
    const untracked = (file: string) =>
      snapshot.scope === "handoff/1" ? newScriptPath(file) : !snapshot.scope && !legacyEligible(file)
    if (rows.some((d) => !d.previous && untracked(d.path)))
      throw Error("旧修订未跟踪交接资料。请取消选择新增的交接资料，保留原件。")
    const label = (row: Delta) =>
      (!row.previous ? tr("移出并备份 ", "Move out and back up ") : row.current ? tr("还原 ", "Restore ") : tr("重新创建 ", "Recreate ")) + row.path
    await this.confirm(
      tr("本地 SVN", "Local SVN"),
      tr("将 " + rows.length + " 个文件还原到 r" + rev + "？", `Restore the selected files (${rows.length}) to r${rev}?`),
      [
        dst,
        tr(
          "先记录当前工作状态，再逐字节备份受影响的文件。保留后续版本。",
          "The current working state will be recorded first, followed by a byte-for-byte backup of the affected files. Later revisions will be retained."
        ),
        ...rows.slice(0, 12).map(label),
        rows.length > 12 ? tr("其余 " + (rows.length - 12) + " 项见已核对的差异清单。", `See the reviewed differences for the remaining items (${rows.length - 12}).`) : ""
      ].join("\n"),
      tr("保存现场并还原", "Save Current State and Restore")
    )
    await this.recheck(ticket, rev)
    const verifySelection = () => {
      for (const d of rows) {
        if (d.previous) readExact(dir, d.previous)
        if (d.current) readExact(dst, d.current)
        else verifyMissing(dst, d.path)
      }
    }
    verifySelection()
    const backup = await this.record(state.source, state.head, "回滚到 r" + rev + " 前自动保存")
    const backupDir = ensure(
      path.join(this.store.folder(this.p), "backups", "svn-r" + backup + "-" + randomUUID())
    )
    atomic(path.join(backupDir, "restore.json"), json({ rev, backup, changes: rows }))
    const originals = ensure(path.join(backupDir, "source"))
    for (const d of rows) {
      if (d.current) {
        atomic(safe(originals, d.path), readExact(dst, d.current))
        readExact(originals, d.current)
      }
    }
    const changed: Delta[] = []
    const apply = (from: string, file: string, current?: Entry, next?: Entry) => {
      const to = versionPath(dst, file)
      if (current) readExact(dst, current)
      else verifyMissing(dst, file)
      if (next) {
        const data = readExact(from, next)
        if (current) atomic(to, data, current.hash)
        else {
          ensure(path.dirname(to))
          fs.writeFileSync(to, data, { flag: "wx", flush: true })
        }
      } else if (current) {
        // 删除仅适用于用户选中的新增项，已核验本地版本和独立的备份副本。
        readExact(originals, current)
        readExact(dst, current)
        fs.unlinkSync(to)
      }
    }
    // 用户确认和保存现场期间，独立 IDE 可能又产生了草稿。最后一次异步检查后同步核对全部原件。
    await this.checkIdentity(state.source, checkDrafts)
    verifySelection()
    try {
      for (const d of rows) {
        apply(dir, d.path, d.current, d.previous)
        changed.push(d)
        if (d.previous) readExact(dst, d.previous)
      }
    } catch (e) {
      const blocked: string[] = []
      for (const d of changed.reverse()) {
        try {
          if (!d.current && d.previous) {
            readExact(dst, d.previous)
            fs.unlinkSync(safe(dst, d.path))
          } else apply(originals, d.path, d.previous, d.current)
        } catch {
          blocked.push(d.path)
        }
      }
      throw Error(
        String(e) +
          "\n" +
          (blocked.length ? "请人工核对 " + blocked.join("、") : "已撤回这次文件还原") +
          "，备份 " +
          backupDir
      )
    }
    this.working = undefined
    this.reviewed = undefined
    const p = await this.w.run<Project>("inspect", { entry: fs.existsSync(this.p.entry) ? this.p.entry : dst })
    return { backup, restored: rows.length, project: p }
  }
  async draftLog(rev:number) {
    // 只读所选修订的导出，不从当前工程、文件名或相邻版本号猜测历史版本。
    const {snapshot,dir}=await this.checkout(revision.parse(rev))
    for(const row of snapshot.files) readExact(dir,row)
    const report=await this.w.run<import("../shared/product").StandardReport>("standard",{entry:dir})
    const app=report.firmware.find(f=>f.role==="app")
    if(!app || app.version==null || !(app.buildCode||app.code))throw Error("未能核实该修订的 APP 版本。")
    const code=app.buildCode||app.code
    const tag=((app.version&0x8000)?"T":"V")+(app.version&0x7fff)
    const before=rev>1?(await this.read(rev-1)).files:[]
    const changes=delta(snapshot.files.filter(f=>eligible(f.path)),before.filter(f=>eligible(f.path)))
    const lines=[`/*------ 软件编号：${code} 软件版本：${tag}------*/`]
    const names=changes.map(d=>path.basename(d.path))
    for(const [i,c] of changes.entries()){
      const label=names.indexOf(names[i])===names.lastIndexOf(names[i])?names[i]:c.path
      const verb={M:"修改",D:"移除",A:"新增"}[c.kind]
      lines.push("*"+label,"1."+verb+"文件"+(c.kind==="M"?"（"+c.previous!.size+" → "+c.current!.size+" 字节）":""))
    }
    const notes=lines.join("\n")
    if(!changes.length || notes.length>524288)throw Error("没有可列出的文件差异，或修改记录过长，请手动整理。")
    const warning=app.code && app.buildCode && app.code!==app.buildCode?
      "源码编号与输出编号不一致，当前按输出编号起草。请先核对。":""
    return {version:tag,notes,warning}
  }
  private get fixedFolder() {
    return this.p.product?.identity==="manifest" && this.p.targets.some(t=>t.backend==="AC5")
      ?"AmbAI-"+sha(this.p.uid).slice(0,16):undefined
  }
  async listServer(signal?: AbortSignal) {
    if (!this.url) throw Error("请先配置服务器 SVN 归档目录")
    const raw = await this.cli("svn", ["list", ...clientFlags, this.url + "@"], signal)
    return raw
      .split(/\r?\n/)
      .filter((f) => f.endsWith("/"))
      .map((s) => s.slice(0, -1))
  }
  // 手工核验读取当前快照，提交后回读则固定在刚收到的修订号，两者不改工作目录。
  async verifyServer(tag: string, signal?: AbortSignal, pin?: number, owned?:string[]): Promise<ArchiveCheck> {
    if (!this.url) throw Error("请先配置服务器 SVN 归档目录")
    const label = version.parse(tag),
      url = this.url + "/" + label
    const rev = revision.parse(
      pin ?? Number(await this.cli("svn", ["info", ...clientFlags, "--show-item", "revision", url + "@"], signal))
    )
    const receipt = this.store.get<Receipt | undefined>(this.key + "/sent/" + sha(url), undefined)
    const parent = fs.realpathSync.native(ensure(path.join(this.base, "verification")))
    const temp = fs.mkdtempSync(path.join(parent, "check-"))
    const folder = path.join(temp, "data")
    try {
      await this.cli(
        "svn",
        [
          "export",
          ...clientFlags,
          "--ignore-externals",
          "--ignore-keywords",
          "-q",
          "-r",
          String(rev),
          url + "@" + rev,
          folder
        ],
        signal
      )
      const manifest = safe(folder, "release.json")
      const stat = fs.lstatSync(manifest)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 32 * 1024 * 1024)
        throw Error("服务器归档清单无效")
      const bytes = fs.readFileSync(manifest),
        hash = sha(bytes)
      if (receipt && receipt.digest !== hash) throw Error("服务器归档清单与本机提交回执不一致")
      const data = release.parse(JSON.parse(bytes.toString("utf8")))
      if ((label===this.fixedFolder ? data.productId!==this.p.uid : data.version !== label) ||
          sha(json(data.files)) !== data.sourceDigest)
        throw Error("版本号或源码清单摘要不符")
      const pending = new Map<string, Entry>()
      const add = (prefix: string, e: Entry) => {
        const name = prefix + "/" + e.path
        if (pending.has(name)) throw Error("清单路径重复 " + name)
        pending.set(name, e)
      }
      data.files.forEach((e) => add("source", e))
      data.artifacts.forEach((e) => add("firmware", e))
      const walk = async (dir: string) => {
        for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
          signal?.throwIfAborted()
          const file = path.join(dir, f.name),
            name = path.relative(folder, file).replaceAll("\\", "/")
          if (f.isSymbolicLink()) throw Error("归档包含链接 " + name)
          if (f.isDirectory()) {
            await walk(file)
            continue
          }
          if (name === "release.json") continue
          const e = pending.get(name)
          if (!f.isFile() || !e) throw Error("归档包含清单外文件 " + name)
          if (fs.statSync(file).size !== e.size || (await fileHash(file)) !== e.hash)
            throw Error("归档文件摘要不符 " + name)
          pending.delete(name)
        }
      }
      const verifiedPaths=[...pending.keys()]
      await walk(folder)
      if (pending.size) throw Error("归档缺少文件 " + pending.keys().next().value)
      if(owned && receipt)owned.push(...["release.json",...verifiedPaths].map(f=>label+"/"+f))
      return {
        url,
        version: data.version,
        serverRevision: rev,
        sourceRevision: data.revision,
        target: data.target,
        notes: data.notes,
        sourceCount: data.files.length,
        artifactCount: data.artifacts.length,
        digest: hash,
        hasReceipt: !!receipt
      }
    } finally {
      // 仅清理由本调用独占创建且仍在同一父目录的随机临时目录。
      const actual = fs.realpathSync.native(temp)
      if (actual === temp && path.dirname(actual) === parent) fs.rmSync(actual, { recursive: true })
    }
  }
  async preview(options: z.infer<typeof archiveOptions>): Promise<ReleasePreview> {
    const a = archiveOptions.parse(options)
    if (!this.url) throw Error("请先保存服务器 SVN 归档目录")
    const { snapshot, dir } = await this.checkout(a.rev)
    const files = snapshot.files.filter((f) => eligible(f.path))
    if (!files.length) throw Error("所选本地版本没有源文件，仅可用于本地恢复，不能发布空归档")
    for (const f of files) readExact(dir, f)
    const artifacts: Entry[] = []
    const workingChanges = delta(
      (await this.inventory()).list,
      snapshot.files.filter((e) => inScope(e.path))
    ).length
    let buildId: string | undefined, testId: string | undefined
    if (a.includeBuild) {
      const t = current(this.p)
      if (t.id !== snapshot.target || workingChanges)
        throw Error("当前目标与磁盘文件须与所选版本一致。切换目标后可再保存一个本地版本。")
      const b = this.store.lastBuild(this.p)
      await validateBuild(this.w, this.p, b)
      const test = this.store.lastReplay(this.p)
      await requireCurrentReplay(this.w, this.p, await sourceHash(this.w, this.p), test, b, q => this.store.lastBuild(q))
      buildId = b!.id
      testId = test!.id
      if(this.fixedFolder){
        const {preview}=await prepareDelivery(this.w,this.p,q=>this.store.lastBuild(q),q=>this.store.lastReplay(q))
        if(preview.blocks.length || !preview.hardware)throw Error(preview.blocks.join("、") || "未核实硬件版本")
        if(!preview.stem.endsWith("_"+a.version+"_APP"))throw Error("归档版本与 APP 不一致。")
        for(const o of preview.outputs){
          const row=snapshot.files.find(f=>f.path==="Release/"+o.file)
          if(!row || row.hash!==o.hash || row.size!==o.bytes)throw Error("本地版本中没有匹配的正式交付文件。")
          readExact(this.p.root,row)
          artifacts.push(row)
        }
      }else for (const item of b!.outputs) {
        if (!/\.(axf|elf|hex|bin|map)$/i.test(item.file)) continue
        artifacts.push({ path: item.file, size: item.bytes, hash: item.hash })
      }
    }
    const history = (await this.history(a.rev)).slice(0, 20)
    const details = {
      rev: a.rev,
      version: a.version,
      notes: a.notes,
      directory:this.fixedFolder,
      productId:this.fixedFolder?this.p.uid:undefined,
      url: this.url + "/" + (this.fixedFolder||a.version),
      target: snapshot.target,
      files,
      localOnly: snapshot.files.length - files.length,
      workingChanges,
      sourceCount: files.length,
      sourceDigest: sha(json(files)),
      artifacts,
      buildId,
      testId,
      history
    }
    const result = { ...details, digest: sha(json(details)) }
    const metadata = release.parse(releaseData(result))
    if (new Set(metadata.artifacts.map((e) => e.path.toLowerCase())).size !== artifacts.length)
      throw Error("构建产物存在同名文件，无法安全归档")
    this.reviewed = result
    return result
  }
  async publish(ticket: string): Promise<Receipt> {
    const prev = this.reviewed
    if (!prev || prev.digest !== digest.parse(ticket) || prev.url !== this.url + "/" + (prev.directory||prev.version))
      throw Error("归档预览已失效，请重新核对")
    const verify = async () => {
      const next = await this.preview({
        rev: prev.rev,
        version: prev.version,
        notes: prev.notes,
        includeBuild: !!prev.buildId
      })
      if (next.digest !== ticket) throw Error("文件或构建结果已经变化，请刷新预览")
    }
    await verify()
    // 仅更新本产品已核验的归档。未知文件、不同产品、缺少本机回执时均停止。
    let baseline:number|undefined
    const known:string[]=[]
    let existing=false
    if(prev.directory){
      baseline=z.int().nonnegative().parse(Number(await this.cli("svn",["info",...clientFlags,"--show-item","revision",this.url+"@"])))
      const listing=await this.cli("svn",["list",...clientFlags,"-r",String(baseline),this.url+"@"+baseline])
      const found=listing.split(/\r?\n/).find(x=>x.toLowerCase()===prev.directory!.toLowerCase()+"/")
      if(found){
        existing=true
        if(found!==prev.directory+"/")throw Error("服务器目录大小写冲突。")
        const check=await this.verifyServer(prev.directory,undefined,baseline,known)
        if(!check.hasReceipt)throw Error("请先核对本机与服务器的归档历史。")
        // 旧目录可能已经没有文件，仍需登记，以免重复创建。
        const folders=await this.cli("svn",["list","-R",...clientFlags,"-r",String(baseline),prev.url+"@"+baseline])
        for(const name of folders.split(/\r?\n/))if(name.endsWith("/"))known.push(prev.directory+"/"+name)
      }
    }
    const summary = [
      prev.url,
      tr(
        "本地 r" + prev.rev + " · " + prev.sourceCount + " 个源文件 · " + prev.artifacts.length + " 个构建产物",
        `Local r${prev.rev} · Source files: ${prev.sourceCount} · Build artifacts: ${prev.artifacts.length}`
      ),
      prev.target,
      prev.notes.length>1500?prev.notes.slice(0,1500)+"…（完整说明见预览）":prev.notes,
      prev.localOnly
        ? tr(
            "另有 " + prev.localOnly + " 个文件仅保留在本地 SVN。",
            "Additional files retained in local SVN only: " + prev.localOnly
          )
        : "",
      prev.workingChanges ? tr("工作目录另有 " + prev.workingChanges + " 项差异，不会归档。", `Additional working directory changes excluded from this archive: ${prev.workingChanges}.`) : "",
      prev.directory ? tr("提交至固定工程目录，以 SVN 修订号区分同版记录。","Commit to the product directory as a new revision.") : tr(
        "将创建新版本目录，同名版本会被拒绝。请确认本次范围与服务器权限。",
        "A new version folder will be created. Duplicate version names will be rejected. Confirm the scope and server permissions."
      )
    ]
      .filter(Boolean)
      .join("\n")
    await this.confirm(
      tr("服务器 SVN · 最终归档", "SVN Server · Final Archive"),
      tr("确认将已核对的版本提交到服务器？", "Commit the reviewed version to the server?"),
      summary,
      tr("提交发布归档", "Commit Release Archive")
    )
    await verify()
    this.reviewed = undefined
    const { dir } = await this.checkout(prev.rev)
    const tx = new Transaction(this.w, path.join(this.base, "staging"),known)
    const payload = releaseManifest(prev.directory?{...prev,submission:randomUUID()}:prev)
    try {
      if(prev.directory){
        const next=new Set([prev.directory+"/release.json",
          ...prev.files.map(f=>prev.directory+"/source/"+f.path),
          ...prev.artifacts.map(f=>prev.directory+"/firmware/"+path.basename(f.path))])
        for(const file of known)if(!file.endsWith("/")&&!next.has(file))tx.removeVersioned(file)
      }
      stageRelease(tx, prev, payload, dir, this.p.root)
      // 审核窗口打开期间别人可能只新增文件，逐文件的 SVN 基线检查不会发现它。
      if(existing && baseline!==undefined){
        const changed=revision.parse(Number(await this.cli("svn",["info",...clientFlags,"--show-item","last-changed-revision",prev.url+"@"])))
        if(changed>baseline)throw Error("确认期间服务器工程目录已变化，请重新核对归档。")
      }
      const rev = await tx.commit(this.url, prev.directory?prev.notes:prev.version + " · " + prev.notes,baseline)
      const receipt: Receipt = {
        url: prev.url,
        version: prev.version,
        sourceRevision: prev.rev,
        digest: sha(payload),
        rev,
        time: new Date().toISOString(),
        verified: false,
        note: "提交已返回，尚未完成服务器清单回读"
      }
      this.store.set(this.key + "/receipt", receipt)
      this.store.set(this.key + "/sent/" + sha(prev.url), receipt)
      try {
        if (!receipt.rev) {
          receipt.rev = Number(
            await this.cli("svn", [
              "info",
              ...clientFlags,
              "--show-item",
              "last-changed-revision",
              prev.url + "/release.json@"
            ])
          )
          revision.parse(receipt.rev)
        }
        const check = await this.verifyServer(prev.directory||prev.version, undefined, receipt.rev)
        if (!check.hasReceipt || check.digest !== receipt.digest) throw Error("清单摘要不符")
        receipt.note =
          "清单、" + check.sourceCount + " 个源文件、" + check.artifactCount + " 个构建产物均已回读核对"
        receipt.verified = true
      } catch (e) {
        receipt.note = "提交可能已生效，请先核对，勿重复归档。" + String(e)
      }
      this.store.set(this.key + "/receipt", receipt)
      return receipt
    } finally {
      tx.cleanup()
    }
  }
}

function releaseData(p: ReleasePreview) {
  return {
    format: 1,
    version: p.version,
    productId:p.productId,
    submission:p.submission,
    notes: p.notes,
    revision: p.rev,
    target: p.target,
    sourceDigest: p.sourceDigest,
    files: p.files,
    artifacts: p.artifacts.map((a) => ({ ...a, path: path.basename(a.path) })),
    build: p.buildId,
    replay: p.testId
  }
}
export function releaseManifest(p: ReleasePreview) {
  return json(releaseData(p))
}
export function stageRelease(tx: Transaction, p: ReleasePreview, manifest: string, dir: string, root: string) {
  const tag = version.parse(p.directory||p.version)
  tx.put(tag + "/release.json", manifest)
  for (const item of p.files) tx.put(tag + "/source/" + item.path, readExact(dir, item))
  for (const item of p.artifacts) tx.put(tag + "/firmware/" + path.basename(item.path), readExact(root, item))
}
