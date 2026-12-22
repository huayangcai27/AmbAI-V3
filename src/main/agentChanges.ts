import { randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { current } from "./build"
import * as checkpoints from "./checkpoints"
import { encodeText, ensure, inside, readFile, safe, sha, sourcePath, writeVerified } from "./files"
import { Versions, eligible } from "./svn"
import { handoffFile, versionPath } from "./handoff"
import type { Worker } from "./tools"
import type { Store } from "./store"
import type { Project } from "../shared/types"
import type { Entry, LocalInfo } from "../shared/svn"
import type { AgentEdit, ChangeRecord, ChangeSet } from "../shared/agentChanges"

interface Context {
  dir: string
  worker: Worker
  store: Store
  dirty: (files: string[]) => Promise<string[]>
  sync: (files: string[]) => void
  log: (message: string) => void
  signal: AbortSignal
}

const source = /\.(c|cc|cpp|cxx|h|hpp|s|asm|inc|rs)$/i
const lf = (text: string) => text.replace(/\r\n/g, "\n")
const hashes = (files: Entry[]) => new Map(files.map((f) => [f.path, f.hash]))
// 旧工程靠此文件确定身份。只从本地版本清单取出，和构建输入一起校验。
function copyScope(p: Project) {
  const inputs = new Set(p.buildInputs)
  if (p.product?.identity === "legacy") inputs.add(".ambai/project-identity.json")
  return (file: string) => eligible(file) || (inputs.has(file) && handoffFile(file))
}
const digest = (files: Map<string, string>) =>
  sha(JSON.stringify([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))))

function working(info: LocalInfo) {
  const files = hashes(info.snapshot?.files || [])
  for (const change of info.changes) {
    if (change.current) files.set(change.path, change.current.hash)
    else files.delete(change.path)
  }
  return files
}

function candidate(files: Map<string, string>, changes: ChangeRecord[]) {
  const next = new Map(files)
  for (const c of changes) {
    if (files.get(c.file) !== c.digest) throw Error("文件发生变化或不在本地 SVN 保护范围内 " + c.file)
    next.set(c.file, c.expected)
  }
  return digest(next)
}

// 不允许用文件别名、指向其他目录的链接或只读文件替代候选中的原件。
function original(p: Project, file: string) {
  if (!source.test(file) || !eligible(file)) throw Error("仅可修改本地 SVN 保护范围内的工程源码 " + file)
  const abs = sourcePath(p, file)
  const stat = fs.lstatSync(abs)
  if (!stat.isFile() || stat.nlink !== 1 || path.relative(abs, fs.realpathSync.native(abs)) !== "")
    throw Error("工程文件存在链接或别名，未写入 " + file)
  const disk = readFile(p, file)
  if (p.readOnlyFiles?.[file] || disk.readOnly) throw Error("只读文件，未写入 " + file)
  return disk
}

function plan(p: Project, edits: AgentEdit[]): ChangeRecord[] {
  if (!edits.length) throw Error("没有可以应用的文件改动")
  const seen = new Set<string>()
  return edits.map(({ file, before, after }) => {
    if (seen.has(file.toLowerCase())) throw Error("候选中重复指定同一文件 " + file)
    seen.add(file.toLowerCase())
    const disk = original(p, file)
    if (lf(disk.text) !== lf(before)) throw Error("文件原文已经变化，请重新生成候选 " + file)
    if (!after.trim()) throw Error("候选会清空源文件，已停止 " + file)
    const data = encodeText(disk, after)
    if (data.length > 8 * 1024 * 1024) throw Error("写入后文件将超过编辑器读取上限 " + file)
    const expected = sha(data)
    if (expected === disk.digest) throw Error("候选与原文件相同 " + file)
    return { file, before: disk.text, after, digest: disk.digest, expected }
  })
}

// CMake 探测编译器时还要追加多级临时目录。任务保留完整 ID，副本目录独占创建。
export function trialPath(dir: string, id: string) {
  return safe(dir, path.join("agent-copies", id.replaceAll("-", "").slice(0, 12)))
}

export class AgentChanges {
  constructor(private ctx: Context) {}

  private versions(p: Project) {
    this.ctx.signal.throwIfAborted()
    current(p)
    if (inside(p.root, fs.realpathSync.native(this.ctx.store.data))) throw Error("本地数据目录不能位于工程内")
    return new Versions(
      this.ctx.worker,
      this.ctx.store,
      p,
      async () => {
        throw Error("Agent 无权自动回退或归档工程")
      },
      "agent"
    )
  }

  private check(p: Project, set: ChangeSet) {
    if (set.project !== this.ctx.store.key(p) || set.target !== p.active)
      throw Error("工程或目标已更换，请回到原任务对应的工程和目标")
  }

  /** 与 IDE 通信时统一使用绝对路径，同时核对未恢复的各目标草稿。 */
  private async noDrafts(p: Project, changes: ChangeRecord[]) {
    const files = changes.map((c) => sourcePath(p, c.file))
    const dirty = [...(await this.ctx.dirty(files))]
    this.ctx.signal.throwIfAborted()
    const names = new Set(changes.map((c) => c.file.toLowerCase()))
    for (const t of p.targets) {
      const pending = this.ctx.store.recover({ ...p, active: t.id })
      for (const draft of pending) if (names.has(draft.file.toLowerCase())) dirty.push(draft.file)
    }
    if (dirty.length)
      throw Error("IDE 中有未保存或待恢复的草稿，已停止写入 " + [...new Set(dirty)].join("、"))
  }

  async prepare(p: Project, edits: AgentEdit[], isolated: boolean): Promise<ChangeSet> {
    const versions = this.versions(p)
    const changes = plan(p, edits)
    const { list } = await versions.inventory()
    this.ctx.signal.throwIfAborted()
    const files = hashes(list)
    const set: ChangeSet = {
      id: randomUUID(),
      project: this.ctx.store.key(p),
      target: p.active,
      source: digest(files),
      candidate: candidate(files, changes),
      changes,
      phase: "prepared"
    }
    if (!isolated) return set
    const dest = trialPath(this.ctx.dir, set.id)
    if (process.platform === "win32" && current(p).backend === "GCC" && p.targets.some(t =>
      t.backend === "GCC" && path.join(dest, t.binaryDir, "CMakeFiles/CMakeScratch/TryCompile-xxxxxx/CMakeFiles/cmTC_xxxxx.dir/testCCompiler.c.obj").length >= 260
    )) throw Error("隔离副本的 GCC 临时路径过长，请缩短 AmbAI 数据目录路径")
    if (inside(p.root, dest)) throw Error("隔离副本不能放在原工程内")
    await this.noDrafts(p, changes)
    const state = await versions.status()
    if (digest(working(state)) !== set.source) throw Error("建立恢复点前工程已变化，请重新准备候选")
    await this.protect(versions, state, set)
    ensure(path.dirname(dest))
    fs.mkdirSync(dest)
    const modified = new Map(changes.map((c) => [c.file, c]))
    const include = copyScope(p)
    for (const entry of list) {
      this.ctx.signal.throwIfAborted()
      const file = entry.path
      if (!include(file)) continue
      const to = safe(dest, file)
      ensure(path.dirname(to))
      const change = modified.get(file)
      if (change) {
        const disk = original(p, file)
        if (disk.digest !== change.digest) throw Error("创建副本期间原件发生变化 " + file)
        await fs.promises.writeFile(to, encodeText(disk, change.after), { flag: "wx" })
      } else {
        await fs.promises.copyFile(versionPath(p.root, file), to, fs.constants.COPYFILE_EXCL)
      }
    }
    set.copy = dest
    await this.checkCopy(p, set, files)
    this.ctx.log("已在隔离副本应用 " + changes.length + " 个文件，原工程未改动。副本目录 " + dest)
    return set
  }

  private async checkCopy(p: Project, set: ChangeSet, files: Map<string, string>) {
    if (!set.copy) return
    if (
      set.copy !== trialPath(this.ctx.dir, set.id) ||
      path.relative(set.copy, fs.realpathSync.native(set.copy)) !== ""
    )
      throw Error("无法确认隔离副本位置")
    const { list } = await this.versions({ ...p, root: set.copy }).inventory()
    this.ctx.signal.throwIfAborted()
    const include = copyScope(p)
    const projected = new Map([...files].filter(([file]) => include(file)))
    if (digest(hashes(list)) !== candidate(projected, set.changes))
      throw Error("隔离副本已发生变化，请重新核对候选")
  }

  // 即使 svnmucc 超时或丢失返回，也只查证本次唯一说明与完整清单，绝不自动重试提交。
  private async save(v: Versions, state: LocalInfo, message: string, expected: string) {
    this.ctx.signal.throwIfAborted()
    let result: LocalInfo
    try {
      result = await v.save(state.digest, message)
    } catch (err) {
      let checked: LocalInfo | undefined
      try {
        checked = await v.status()
      } catch {
        throw Error("本地 SVN 提交结果不明，请先在本地版本中核查。" + String(err))
      }
      if (checked.head !== state.head + 1 || checked.snapshot?.message !== message)
        throw Error("未确认本次本地 SVN 提交，已停止。核查后再继续。" + String(err))
      result = checked
      this.ctx.log("已重新查询本地 SVN，正在核查提交清单")
    }
    if (
      result.head !== state.head + 1 ||
      result.snapshot?.message !== message ||
      digest(hashes(result.snapshot.files)) !== expected ||
      result.changes.length
    )
      throw Error("本地版本或工程在提交期间发生变化，请先核查本地 SVN")
    return result
  }

  private async protect(v: Versions, state: LocalInfo, set: ChangeSet) {
    if (!state.head || state.changes.length) {
      const label = state.head ? "任务前现场" : "初始版本"
      this.ctx.log("正在保存本地 SVN " + label)
      state = await this.save(v, state, "Agent " + label + " " + set.id, set.source)
    }
    if (!state.head || digest(hashes(state.snapshot?.files || [])) !== set.source)
      throw Error("本地 SVN 未完整保护待修改文件，原件未写入")
    set.baseline = "r" + state.head
    this.ctx.log("已核实原工程本地版本 " + set.baseline)
  }

  async inspectCopy(p: Project, set: ChangeSet) {
    this.check(p, set)
    if (!set.copy || set.phase !== "prepared" || !set.baseline)
      throw Error("缺少本次隔离副本或恢复点，请重新生成候选")
    const state = await this.versions(p).status()
    if ("r" + state.head !== set.baseline || state.changes.length ||
        digest(hashes(state.snapshot?.files || [])) !== set.source)
      throw Error("工程或本地 SVN 恢复点已变化，请重新生成候选")
    await this.checkCopy(p, set, working(state))
    const entry = safe(set.copy, path.relative(p.root, p.entry))
    const q = await this.ctx.worker.run<Project>("inspect", { entry }, this.ctx.signal)
    // 路径身份随副本目录改变。清单及旧版固定身份仍须与来源完全相同。
    if (q.root !== set.copy || q.entry !== entry || p.product?.identity !== q.product?.identity ||
        (!!p.product !== !!q.product) || (p.product && p.product.identity !== "path" && q.uid !== p.uid) ||
        q.product?.identityBlocked || p.product?.identityBlocked ||
        !q.targets.some(t => t.id === p.active) ||
        (p.buildInputs?.length ?? 0) !== (q.buildInputs?.length ?? 0) ||
        p.buildInputs?.some(file => !q.buildInputs?.includes(file)))
      throw Error("隔离副本的入口、产品、目标或构建输入不完整")
    return { ...q, active: p.active, token: randomUUID() }
  }

  /** 外层持有项目与文件独占锁。副本只有用户明确选择应用后才允许进入此处。 */
  async apply(p: Project, set: ChangeSet, checkpoint?: { taskId?: string; roundId?: string }): Promise<ChangeSet> {
    const { log, signal } = this.ctx
    const v = this.versions(p)
    this.check(p, set)
    if (set.phase !== "prepared" || set.changes.some((c) => c.result))
      throw Error("该候选已有执行记录，请先核查磁盘与版本，不可重复应用")
    await this.noDrafts(p, set.changes)
    const fresh = plan(p, set.changes)
    if (fresh.some((c, i) => c.digest !== set.changes[i].digest || c.expected !== set.changes[i].expected))
      throw Error("原件或候选与审阅内容不一致")
    const state = await v.status()
    signal.throwIfAborted()
    const files = working(state)
    if (digest(files) !== set.source) throw Error("原工程与准备候选时的文件清单不一致，请重新核对")
    if (candidate(files, fresh) !== set.candidate) throw Error("候选清单已变化，请重新核对")
    await this.checkCopy(p, set, files)
    this.check(p, set)
    if (set.copy && (!set.trial?.ticket || !set.baseline || state.changes.length ||
        "r" + state.head !== set.baseline || digest(hashes(state.snapshot?.files || [])) !== set.source))
      throw Error("隔离验证未通过或恢复点已变化，未应用")
    set.phase = "applying"
    if (!set.copy) await this.protect(v, state, set)
    const backup = path.join(this.ctx.store.folder(p), "backups")
    // §6.1：写入前必须成功记录检查点（不依赖 Git/SVN）；创建失败直接中止，不写任何文件。
    const checkpointTask = checkpoint?.taskId ?? set.id
    const manifest = checkpoints.record(this.ctx.store.data, p.root, {
      identity: p,
      taskId: checkpointTask,
      ...(checkpoint?.roundId ? { roundId: checkpoint.roundId } : {}),
      changeSetId: set.id,
      label: "A宝 写入前检查点",
      files: set.changes.map((c) => {
        const disk = readFile(p, c.file)
        return { file: c.file, encoding: disk.encoding, eol: disk.eol }
      })
    })
    set.checkpoint = { taskId: manifest.taskId, roundId: manifest.roundId, roundIndex: manifest.roundIndex }
    for (const change of set.changes) {
      signal.throwIfAborted()
      await this.noDrafts(p, [change])
      this.check(p, set)
      const disk = original(p, change.file)
      if (disk.digest !== change.digest) throw Error("原件已发生变化，未覆盖 " + change.file)
      const data = encodeText(disk, change.after)
      if (sha(data) !== change.expected) throw Error("候选与审阅内容不一致 " + change.file)
      signal.throwIfAborted()
      checkpoints.beginWrite(this.ctx.store.data, p.root, manifest.taskId, manifest.roundId, change.file, data, p)
      const saved = writeVerified(p, backup, disk, data)
      change.result = saved.digest
      checkpoints.commit(this.ctx.store.data, p.root, manifest.taskId, manifest.roundId, [
        { file: change.file, afterDigest: saved.digest, afterSize: data.length }
      ], p)
      if (change === set.changes.at(-1)) set.phase = "applied"
      log("已备份并写入 " + change.file)
      this.ctx.sync([sourcePath(p, change.file)])
    }
    return set
  }

  /** 只在外层已通过本次自动验证之后调用，任务外的任何受保护改动都会阻止自动保存。 */
  async complete(p: Project, set: ChangeSet): Promise<ChangeSet> {
    const v = this.versions(p)
    this.check(p, set)
    if (set.phase !== "applied" || !set.changes.length || set.changes.some((c) => c.result !== c.expected))
      throw Error("缺少本次完整写入记录，未自动保存完成版")
    const state = await v.status()
    if (
      "r" + state.head !== set.baseline ||
      digest(hashes(state.snapshot?.files || [])) !== set.source ||
      digest(working(state)) !== set.candidate
    )
      throw Error("版本基线变化或混入其他改动，未自动保存完成版，请核对本地差异")
    await this.noDrafts(p, set.changes)
    this.check(p, set)
    set.phase = "saving"
    this.ctx.log("正在保存已验证的本地完成版")
    const result = await this.save(v, state, "Agent 验证通过 " + set.id, set.candidate)
    set.version = "r" + result.head
    set.phase = "saved"
    this.ctx.log("已保存本地完成版 " + set.version)
    return set
  }
}
