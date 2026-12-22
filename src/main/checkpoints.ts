/**
 * 改前快照与逐轮回滚（§6.1）：不依赖 Git/SVN，按 任务->轮次->文件 保存原始字节。
 * 存储布局：<storeDir>/checkpoints/<taskId>/<roundId>/{manifest.json, files/<相对路径>}
 */

import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { atomic, safe } from "./files"
import { collectIncludes, connectDependencies, describeDiff } from "./checkpointDiff"
import type {
  CheckpointIdentity,
  CheckpointCommitUpdate,
  CheckpointFileRecord,
  CheckpointInputFile,
  CheckpointManifest,
  CheckpointRecordInput,
  CheckpointReview,
  CheckpointReviewFile,
  CheckpointSelection,
  CheckpointSummary,
  RollbackResult
} from "../shared/checkpoints"

export type CheckpointErrorCode = "CHECKPOINT_FAILED" | "CHECKPOINT_CONFLICT" | "INVALID_PARAM"

export interface CheckpointNextAction {
  code: string
  label: string
  tool?: string | null
}

export class CheckpointError extends Error {
  code: CheckpointErrorCode
  nextActions: CheckpointNextAction[]
  data?: Record<string, unknown>

  constructor(code: CheckpointErrorCode, message: string, nextActions: CheckpointNextAction[] = [], data?: Record<string, unknown>) {
    super(message)
    this.name = "CheckpointError"
    this.code = code
    this.nextActions = nextActions
    this.data = data
  }
}

const ID_PATTERN = /^[A-Za-z0-9._-]{1,80}$/

// 会话可切换工程，落盘身份必须包含实际目录、工程入口和目标，不能只依赖任务编号。
function projectKey(root: string, identity?: CheckpointIdentity) {
  const real = fs.realpathSync.native(root)
  return sha256Hex(JSON.stringify([process.platform === "win32" ? real.toLowerCase() : real,
    identity?.uid, identity?.entry, identity?.active]))
}

export function sha256Hex(data: Buffer | string): string {
  return crypto.createHash("sha256").update(data).digest("hex")
}

export function digestFile(file: string): string | null {
  try {
    const stat = fs.lstatSync(file)
    if (!stat.isFile()) return null
    return sha256Hex(fs.readFileSync(file))
  } catch {
    return null
  }
}

function checkId(value: string, name: string): string {
  if (typeof value !== "string" || !ID_PATTERN.test(value) || value.endsWith(".")) {
    throw new CheckpointError("INVALID_PARAM", `${name} 只能包含字母、数字、点、下划线和连字符（1..80）`, [
      { code: "retry", label: "使用合法的任务/轮次标识后重试" }
    ])
  }
  return value
}

function normalizeRel(projectRoot: string, file: string): { rel: string; abs: string } {
  if (typeof file !== "string" || !file.trim()) {
    throw new CheckpointError("CHECKPOINT_FAILED", "检查点文件路径为空", [{ code: "retry", label: "检查变更文件列表" }])
  }
  if (path.isAbsolute(file) || file.split(/[\\/]/).some(part => /[. ]$/.test(part))) {
    throw new CheckpointError("INVALID_PARAM", `检查点只接受工程相对路径: ${file}`, [
      { code: "fix_path", label: "改为工程内相对路径" }
    ])
  }
  const root = path.resolve(projectRoot)
  const abs = path.resolve(root, file)
  const rel = path.relative(root, abs)
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new CheckpointError("INVALID_PARAM", `检查点路径越出工程范围: ${file}`, [
      { code: "fix_path", label: "只允许工程目录内的文件" }
    ])
  }
  try {
    const realRoot = fs.realpathSync.native(root)
    const disk = safe(realRoot, rel)
    let cursor = disk
    while (cursor !== realRoot) {
      const stat = fs.lstatSync(cursor, { throwIfNoEntry: false })
      if (stat?.isSymbolicLink() || (stat?.isFile() && stat.nlink !== 1)) throw Error("链接")
      if (path.dirname(cursor) === cursor) throw Error("路径")
      cursor = path.dirname(cursor)
    }
  } catch {
    throw new CheckpointError("INVALID_PARAM", "检查点路径不安全：" + file)
  }
  return { rel: rel.split(path.sep).join("/"), abs }
}

function taskDir(storeDir: string, taskId: string): string {
  return path.join(storeDir, "checkpoints", taskId)
}

function roundDir(storeDir: string, taskId: string, roundId: string): string {
  return path.join(taskDir(storeDir, taskId), roundId)
}

function manifestPath(storeDir: string, taskId: string, roundId: string): string {
  return path.join(roundDir(storeDir, taskId, roundId), "manifest.json")
}

function writeJsonAtomic(file: string, value: unknown): void {
  atomic(file, JSON.stringify(value, null, 2) + "\n")
}

function readManifest(file: string): CheckpointManifest {
  return JSON.parse(fs.readFileSync(file, "utf8")) as CheckpointManifest
}

function listManifests(storeDir: string, taskId?: string, strict = false): CheckpointManifest[] {
  const base = path.join(storeDir, "checkpoints")
  const rows: CheckpointManifest[] = []
  if (!fs.existsSync(base)) return rows
  const taskNames = taskId
    ? [checkId(taskId, "taskId")]
    : fs.readdirSync(base, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  for (const task of taskNames) {
    const dir = path.join(base, task)
    if (!fs.existsSync(dir)) continue
    for (const round of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!round.isDirectory()) continue
      const file = path.join(dir, round.name, "manifest.json")
      if (!fs.existsSync(file)) continue
      try {
        const manifest = readManifest(file)
        if (manifest?.version !== 1 || manifest.taskId !== task || manifest.roundId !== round.name ||
            !Number.isSafeInteger(manifest.seq) || !Array.isArray(manifest.files)) throw Error("清单格式错误")
        rows.push(manifest)
      } catch {
        if (strict) throw new CheckpointError("CHECKPOINT_CONFLICT", "任务检查点记录损坏，拒绝跨轮恢复：" + round.name)
        // 损坏的检查点不阻塞其它轮次读取。
      }
    }
  }
  rows.sort((a, b) => a.seq - b.seq || a.createdAt.localeCompare(b.createdAt))
  return rows
}

function nextRoundMeta(storeDir: string, taskId: string): { seq: number; roundIndex: number } {
  const rows = listManifests(storeDir, taskId)
  const seq = rows.reduce((max, row) => Math.max(max, row.seq), 0) + 1
  const roundIndex = rows.reduce((max, row) => Math.max(max, row.roundIndex), 0) + 1
  return { seq, roundIndex }
}

function copyBytes(src: string, dest: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.copyFileSync(src, dest)
}

export function record(storeDir: string, projectRoot: string, input: CheckpointRecordInput): CheckpointManifest {
  const taskId = checkId(input.taskId, "taskId")
  if (!Array.isArray(input.files) || input.files.length === 0) {
    throw new CheckpointError("INVALID_PARAM", "检查点需要至少一个文件", [{ code: "retry", label: "传入将修改的文件列表" }])
  }
  const meta = nextRoundMeta(storeDir, taskId)
  if (input.changeSetId && listManifests(storeDir, taskId).some(row =>
    row.changeSetId === input.changeSetId && row.projectKey === projectKey(projectRoot, input.identity)))
    throw new CheckpointError("CHECKPOINT_CONFLICT", "已有该批写入记录，先核对检查点，不重复执行")
  const roundId = checkId(input.roundId ?? `r${String(meta.roundIndex).padStart(3, "0")}-${Date.now()}`, "roundId")
  const dir = roundDir(storeDir, taskId, roundId)
  if (fs.existsSync(dir)) {
    throw new CheckpointError("CHECKPOINT_FAILED", `检查点轮次已存在: ${roundId}`, [
      { code: "retry", label: "使用新的轮次标识" }
    ])
  }
  const files: CheckpointFileRecord[] = []
  const seen = new Set<string>()
  try {
    fs.mkdirSync(path.join(dir, "files"), { recursive: true })
    for (const item of input.files as CheckpointInputFile[]) {
      const { rel, abs } = normalizeRel(projectRoot, item.file)
      if (seen.has(rel.toLowerCase())) throw new CheckpointError("INVALID_PARAM", `重复的文件: ${rel}`, [])
      seen.add(rel.toLowerCase())
      let exists = false
      let bytes: Buffer | null = null
      try {
        const stat = fs.lstatSync(abs)
        if (stat.isSymbolicLink() || !stat.isFile()) {
          throw new CheckpointError("CHECKPOINT_FAILED", `拒绝为非常规文件创建检查点: ${rel}`, [
            { code: "exclude_file", label: "从变更列表中排除该路径" }
          ])
        }
        exists = true
        bytes = fs.readFileSync(abs)
      } catch (err) {
        if (err instanceof CheckpointError) throw err
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
          throw new CheckpointError("CHECKPOINT_FAILED", `读取文件失败: ${rel}: ${(err as Error).message}`, [
            { code: "close_file", label: "关闭占用该文件的程序（如 Keil）后重试" }
          ])
        }
      }
      const backupRel = exists ? `files/${rel}` : null
      if (bytes !== null && backupRel) {
        const backupAbs = path.join(dir, ...backupRel.split("/"))
        copyBytes(abs, backupAbs)
        const copied = fs.readFileSync(backupAbs)
        if (sha256Hex(copied) !== sha256Hex(bytes)) {
          throw new CheckpointError("CHECKPOINT_FAILED", `检查点复制校验失败: ${rel}`, [
            { code: "retry", label: "重试创建检查点" }
          ])
        }
      }
      files.push({
        file: rel,
        beforeExists: exists,
        beforeDigest: bytes ? sha256Hex(bytes) : null,
        beforeSize: bytes ? bytes.length : 0,
        backupPath: backupRel,
        encoding: item.encoding,
        eol: item.eol,
        status: "prepared"
      })
    }
    const manifest: CheckpointManifest = {
      version: 1,
      projectKey: projectKey(projectRoot, input.identity),
      taskId,
      roundId,
      changeSetId: input.changeSetId ?? roundId,
      label: input.label ?? `第 ${input.roundIndex ?? meta.roundIndex} 轮修改`,
      roundIndex: input.roundIndex ?? meta.roundIndex,
      seq: meta.seq,
      kind: "edit",
      createdAt: new Date().toISOString(),
      files,
      status: "prepared",
      base: { kind: "none" }
    }
    writeJsonAtomic(path.join(dir, "manifest.json"), manifest)
    return manifest
  } catch (err) {
    // 只清理本次刚创建、尚未完成的轮次目录。
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // 忽略清理失败，保留原始错误
    }
    if (err instanceof CheckpointError) throw err
    throw new CheckpointError("CHECKPOINT_FAILED", `创建检查点失败: ${(err as Error).message}`, [
      { code: "retry", label: "检查磁盘空间与文件权限后重试" }
    ])
  }
}

function persistAfter(dir: string, file: string, bytes: Buffer) {
  const dest = normalizeRel(dir, "after/" + file).abs
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  if (!fs.existsSync(dest)) fs.writeFileSync(dest, bytes, { flag: "wx", flush: true })
  if (digestFile(dest) !== sha256Hex(bytes)) throw new CheckpointError("CHECKPOINT_FAILED", "改后快照校验失败：" + file)
}

/** 在物理替换前落盘候选，退出后只报告字节是否吻合，不补写、不补造成功回执。 */
export function beginWrite(storeDir: string, projectRoot: string, taskId: string, roundId: string,
  file: string, bytes: Buffer, identity?: CheckpointIdentity) {
  const manifestFile = manifestPath(storeDir, checkId(taskId, "taskId"), checkId(roundId, "roundId"))
  const manifest = readManifest(manifestFile)
  const { rel, abs } = normalizeRel(projectRoot, file)
  const item = manifest.files.find(record => record.file === rel)
  if (manifest.projectKey !== projectKey(projectRoot, identity) || manifest.taskId !== taskId ||
      manifest.roundId !== roundId || !item || item.status !== "prepared" || item.beforeDigest !== digestFile(abs))
    throw new CheckpointError("CHECKPOINT_CONFLICT", "写入前检查点与现场不一致：" + file)
  persistAfter(path.dirname(manifestFile), rel, bytes)
  item.intentDigest = sha256Hex(bytes)
  item.status = "writing"
  writeJsonAtomic(manifestFile, manifest)
}

export function commit(
  storeDir: string,
  projectRoot: string,
  taskId: string,
  roundId: string,
  updates: CheckpointCommitUpdate[],
  identity?: CheckpointIdentity
): CheckpointManifest {
  const file = manifestPath(storeDir, checkId(taskId, "taskId"), checkId(roundId, "roundId"))
  if (!fs.existsSync(file)) {
    throw new CheckpointError("CHECKPOINT_FAILED", `检查点不存在: ${taskId}/${roundId}`, [])
  }
  const manifest = readManifest(file)
  if (manifest.projectKey !== projectKey(projectRoot, identity) || manifest.taskId !== taskId ||
      manifest.roundId !== roundId || manifest.status === "rolledBack")
    throw new CheckpointError("CHECKPOINT_CONFLICT", "检查点来源与当前工程或目标不符")
  const map = new Map<string, CheckpointCommitUpdate>()
  for (const update of updates) {
    const { rel } = normalizeRel(projectRoot, update.file)
    if (map.has(rel) || !manifest.files.some(item => item.file === rel))
      throw new CheckpointError("CHECKPOINT_CONFLICT", "写入记录与检查点范围不一致：" + rel)
    map.set(rel, update)
  }
  for (const item of manifest.files) {
    const update = map.get(item.file)
    if (update) {
      const bytes = fs.readFileSync(normalizeRel(projectRoot, item.file).abs)
      if (sha256Hex(bytes) !== update.afterDigest || item.afterDigest !== undefined ||
          (item.intentDigest !== undefined && update.afterDigest !== item.intentDigest))
        throw new CheckpointError("CHECKPOINT_CONFLICT", "改后快照与写入回执不一致：" + item.file)
      persistAfter(path.dirname(file), item.file, bytes)
      item.afterDigest = update.afterDigest
      item.afterSize = bytes.length
      item.status = "applied"
    }
  }
  manifest.status = manifest.files.every(item => item.afterDigest !== undefined) ? "applied" : "prepared"
  delete manifest.rolledBackAt
  writeJsonAtomic(file, manifest)
  return manifest
}

export function verify(
  storeDir: string,
  taskId: string,
  roundId: string,
  extra?: { build?: Record<string, unknown>; versionLabel?: string }
): CheckpointManifest {
  const file = manifestPath(storeDir, checkId(taskId, "taskId"), checkId(roundId, "roundId"))
  const manifest = readManifest(file)
  manifest.status = "verified"
  if (extra?.build) manifest.build = extra.build
  if (extra?.versionLabel) manifest.versionLabel = extra.versionLabel
  writeJsonAtomic(file, manifest)
  return manifest
}

export function list(storeDir: string, taskId?: string, project?: CheckpointIdentity & {root: string}): CheckpointSummary[] {
  const key = project && projectKey(project.root, project)
  return listManifests(storeDir, taskId).filter(m => !key || m.projectKey === key).map((manifest) => ({
    taskId: manifest.taskId,
    roundId: manifest.roundId,
    roundIndex: manifest.roundIndex,
    seq: manifest.seq,
    label: manifest.label,
    status: manifest.status,
    kind: manifest.kind,
    createdAt: manifest.createdAt,
    files: manifest.files
  }))
}

interface DiskPlan {
  file: string
  abs: string
  expectedDigest: string | null
  beforeExists: boolean
  beforeDigest: string | null
  backupFile: string
}

interface Revision {
  row: CheckpointManifest
  item: CheckpointFileRecord
}

function beforeImage(dir: string, item: CheckpointFileRecord): Buffer | null {
  const { file, backupPath, beforeExists, beforeDigest } = item
  if (!beforeExists && beforeDigest === null && !backupPath) return null
  if (!beforeExists || backupPath !== "files/" + file || !beforeDigest)
    throw new CheckpointError("CHECKPOINT_FAILED", "缺少改前备份：" + file)
  const backup = normalizeRel(dir, backupPath).abs
  if (digestFile(backup) !== beforeDigest)
    throw new CheckpointError("CHECKPOINT_FAILED", "改前备份校验失败：" + file)
  const bytes = fs.readFileSync(backup)
  if (sha256Hex(bytes) !== beforeDigest) throw new CheckpointError("CHECKPOINT_FAILED", "读取期间备份变化：" + file)
  return bytes
}

function fileState(abs: string): Buffer | null {
  const stat = fs.lstatSync(abs, { throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8 * 1024 * 1024)
    throw new CheckpointError("CHECKPOINT_CONFLICT", "文件类型、链接或大小不符合检查点限制：" + path.basename(abs))
  return fs.readFileSync(abs)
}

/** 恢复范围包含后续轮、已撤回轮和反向安全点，展示本轮差异时仍按该轮独立取证。 */
function inspect(storeDir: string, root: string, taskId: string, roundId: string, identity?: CheckpointIdentity, focus?: string) {
  const task = checkId(taskId, "taskId")
  const round = checkId(roundId, "roundId")
  const key = projectKey(root, identity)
  const rows = listManifests(storeDir, task, true).filter(row => row.projectKey === key)
  const target = rows.find(row => row.roundId === round)
  if (!target)
    throw new CheckpointError("CHECKPOINT_CONFLICT", "检查点缺失、未绑定来源或属于其他工程或目标，未恢复")
  const history = rows.filter(row => row.seq >= target.seq)
  const revisions = new Map<string, Revision[]>()
  const seen = new Map<string, string>()
  for (const row of history) {
    for (const item of row.files) {
      const file = normalizeRel(root, item.file).rel
      const name = file.toLowerCase()
      const chain = revisions.get(file) ?? []
      if (file !== item.file || (seen.has(name) && seen.get(name) !== file) || chain.at(-1)?.row.seq === row.seq)
        throw new CheckpointError("CHECKPOINT_CONFLICT", "检查点中的路径或顺序不唯一：" + file)
      seen.set(name, file)
      chain.push({ row, item })
      revisions.set(file, chain)
    }
  }
  if (focus !== undefined && !revisions.has(focus))
    throw new CheckpointError("INVALID_PARAM", "文件不属于当前检查点")
  const affected = history.filter(row => row.status !== "rolledBack")
  const review: CheckpointReview = { ticket: "", files: [], rounds: affected.map(row => row.roundId) }
  const plans: DiskPlan[] = []
  const live: (string | null)[] = []
  const includes = new Map<string, Set<string>>()
  for (const [file, chain] of revisions) {
    const { abs } = normalizeRel(root, file)
    const disk = fileState(abs)
    const actual = disk && sha256Hex(disk)
    live.push(actual)
    const first = chain[0]
    const dir = (r: Revision) => roundDir(storeDir, task, r.row.roundId)
    const original = beforeImage(dir(first), first.item)
    let expected = first.item.beforeDigest
    let interrupted = false, externalGap = false
    let last: Revision | undefined
    for (const [i, revision] of chain.entries()) {
      const { item } = revision
      if (expected !== item.beforeDigest) externalGap = true
      expected = item.beforeDigest
      if (item.afterDigest !== undefined) {
        expected = item.afterDigest
        last = revision
      } else if (item.intentDigest !== undefined) {
        // 恰在替换与回执之间退出。以后一次快照或现场字节核对，不把未知写入当成已提交。
        const observed = i + 1 < chain.length ? chain[i + 1].item.beforeDigest : actual
        if (observed === item.intentDigest && observed !== item.beforeDigest) {
          expected = observed
          interrupted = true
          last = revision
        }
      }
    }
    const changed = expected !== first.item.beforeDigest
    const external = externalGap || actual !== expected
    const entry: CheckpointReviewFile = {
      file, own: first.row === target, requires: [],
      state: external ? "external" : interrupted ? "unconfirmed" : last ? "confirmed" : "unchanged",
      restore: !changed ? "none" : !first.item.beforeExists ? "remove" : expected === null ? "create" : "replace"
    }
    if (externalGap) entry.blocked = "两轮写入之间有外部修改，不能跨轮覆盖"
    else if (external) entry.blocked = "检查点之后被外部修改或写入状态不明，拒绝覆盖"
    else if (target.status === "rolledBack") entry.blocked = "该轮已回滚"
    else if (disk && (fs.statSync(abs).mode & 0o222) === 0) entry.blocked = "文件为只读"
    review.files.push(entry)
    const afterImage = (rev: Revision | undefined, digest: string | null) => {
      if (digest === null) return null
      if (digest === actual) return disk
      if (rev) {
        const stored = normalizeRel(dir(rev), "after/" + file).abs
        if (fs.existsSync(stored)) {
          const bytes = fileState(stored)
          if (!bytes || sha256Hex(bytes) !== digest)
            throw new CheckpointError("CHECKPOINT_FAILED", "改后快照校验失败：" + file)
          return bytes
        }
      }
      // qa-48 仅保存改前字节。仅在摘要吻合时引用下一轮的原件。
      const next = chain.find(r => r.item.beforeDigest === digest)
      return next && beforeImage(dir(next), next.item)
    }
    const expectedImage = afterImage(last, expected)
    includes.set(file, collectIncludes([original, expectedImage, disk]))
    if (file === (focus ?? revisions.keys().next().value)) {
      const detail: NonNullable<CheckpointReview["detail"]> = { file }
      if (entry.own) {
        const committed = first.item.afterDigest
        const proposed = committed === undefined ? first.item.intentDigest : committed
        const label = first.row.kind === "edit" ? "A 宝写入后" : "用户恢复后"
        detail.round = proposed === undefined ? "没有发出写入的记录。" :
          describeDiff(original, afterImage(first, proposed), "本轮之前", committed === undefined ? "拟写入内容（缺少回执）" : label)
      }
      if (external) detail.external = externalGap ? "两轮之间有外部修改，请逐轮核对原件与用户改动。" :
        describeDiff(expectedImage, disk, "最后记录", "当前磁盘（外部修改，来源未确认）")
      if (changed && !entry.blocked) detail.rollback = describeDiff(disk, original, "当前磁盘", "恢复后")
      review.detail = detail
    }
    if (changed) plans.push({
      file, abs, expectedDigest: expected, beforeExists: first.item.beforeExists,
      beforeDigest: first.item.beforeDigest, backupFile: first.item.backupPath ? path.join(dir(first), first.item.backupPath) : ""
    })
  }
  connectDependencies(review.files, includes)
  review.ticket = sha256Hex(JSON.stringify([key, history, live, review.files]))
  return { task, round, rows, history, affected, key, review, plans }
}

export function review(storeDir: string, root: string, taskId: string, roundId: string, identity?: CheckpointIdentity, file?: string) {
  return inspect(storeDir, root, taskId, roundId, identity, file).review
}

export function rollbackScope(storeDir: string, root: string, taskId: string, roundId: string,
  identity?: CheckpointIdentity, selection?: CheckpointSelection) {
  const scope = inspect(storeDir, root, taskId, roundId, identity)
  const { review } = scope
  if (selection && selection.ticket !== review.ticket)
    throw new CheckpointError("CHECKPOINT_CONFLICT", "现场或检查点已变化，请重新预览")
  const chosen = new Set(selection?.files ?? scope.plans.map(plan => plan.file))
  for (const item of review.files) {
    if (!chosen.has(item.file) && selection) continue
    if (item.blocked)
      throw new CheckpointError("CHECKPOINT_CONFLICT", item.blocked + "：" + item.file,
        [{ code: "inspect_diff", label: "重新核对差异与原件" }], { file: item.file })
    const missing = item.requires.filter(required => !chosen.has(required))
    if (missing.length)
      throw new CheckpointError("CHECKPOINT_CONFLICT", "文件存在依赖，需连同恢复：" + missing.join("、"))
  }
  const plans = scope.plans.filter(plan => chosen.has(plan.file))
  if (!plans.length || plans.length !== chosen.size || (selection && selection.files.length !== chosen.size))
    throw new CheckpointError("INVALID_PARAM", "请选择当前预览内可恢复的文件，不可重复选择")
  const affected = scope.affected.filter(row => row.files.some(item => chosen.has(item.file)))
  return { ...scope, affected, plans, files: plans.map(plan => plan.file) }
}

export function rollback(storeDir: string, projectRoot: string, taskId: string, roundId: string,
  identity?: CheckpointIdentity, approvedRounds?: string[], selection?: CheckpointSelection): RollbackResult {
  const { task, round, rows, affected, key, plans } = rollbackScope(storeDir, projectRoot, taskId, roundId, identity, selection)
  if (approvedRounds && JSON.stringify(approvedRounds) !== JSON.stringify(affected.map(row => row.roundId)))
    throw new CheckpointError("CHECKPOINT_CONFLICT", "确认后检查点范围已变化，请刷新后重新确认")

  // 回滚前安全点：保存当前磁盘字节，回滚本身可再被撤销。
  const meta = nextRoundMeta(storeDir, task)
  const safetySeq = Math.max(meta.seq, ...rows.map((row) => row.seq + 1))
  const safetyRoundId = `safety-${Date.now()}-${safetySeq}`
  const safetyDir = roundDir(storeDir, task, safetyRoundId)
  fs.mkdirSync(path.join(safetyDir, "files"), { recursive: true })
  const safetyFiles: CheckpointFileRecord[] = []
  const restorePlan: { plan: DiskPlan; restored: Buffer | null }[] = []
  for (const plan of plans) {
    const current = fileState(normalizeRel(projectRoot, plan.file).abs)
    const preDigest = current && sha256Hex(current)
    if (preDigest !== plan.expectedDigest)
      throw new CheckpointError("CHECKPOINT_CONFLICT", "准备恢复时文件已改变：" + plan.file)
    const backupRel = `files/${plan.file}`
    const backupAbs = path.join(safetyDir, ...backupRel.split("/"))
    if (current) {
      copyBytes(plan.abs, backupAbs)
      if (digestFile(backupAbs) !== preDigest) throw new CheckpointError("CHECKPOINT_FAILED", "安全点校验失败：" + plan.file)
    }
    let restored: Buffer | null = null
    if (plan.beforeExists) {
      restored = fs.readFileSync(plan.backupFile)
      if (plan.beforeDigest && sha256Hex(restored) !== plan.beforeDigest) {
        throw new CheckpointError("CHECKPOINT_FAILED", `检查点备份摘要校验失败: ${plan.file}`, [])
      }
    }
    // 先保存所有原件，再逐个记录写入意图与回执。中断时不能让安全点看起来已全部执行。
    if (restored) persistAfter(safetyDir, plan.file, restored)
    safetyFiles.push({
      file: plan.file,
      beforeExists: current !== null,
      beforeDigest: preDigest,
      beforeSize: current?.length ?? 0,
      backupPath: current ? backupRel : null,
      status: "prepared"
    })
    restorePlan.push({ plan, restored })
  }
  const safety: CheckpointManifest = {
    version: 1,
    projectKey: key,
    taskId: task,
    roundId: safetyRoundId,
    changeSetId: `safety:${round}`,
    label: `回滚前安全点（回滚 ${round}）`,
    roundIndex: meta.roundIndex,
    seq: safetySeq,
    kind: "rollback-safety",
    createdAt: new Date().toISOString(),
    files: safetyFiles,
    status: "prepared",
    base: { kind: "checkpoint", ref: round }
  }
  const safetyManifest = path.join(safetyDir, "manifest.json")
  writeJsonAtomic(safetyManifest, safety)

  // 恢复文件（按字节，保留编码/EOL），再标记受影响轮次已回滚。
  const restoredFiles: string[] = []
  for (const [i, entry] of restorePlan.entries()) {
    const { plan, restored } = entry
    const item = safetyFiles[i]
    item.intentDigest = plan.beforeDigest
    item.status = "writing"
    writeJsonAtomic(safetyManifest, safety)
    const current = fileState(normalizeRel(projectRoot, plan.file).abs)
    if ((current && sha256Hex(current)) !== plan.expectedDigest)
      throw new CheckpointError("CHECKPOINT_CONFLICT", "恢复时文件已改变，请核对安全点：" + plan.file)
    if (restored) {
      if (plan.expectedDigest) atomic(plan.abs, restored, plan.expectedDigest)
      else {
        fs.mkdirSync(path.dirname(plan.abs), { recursive: true })
        fs.writeFileSync(plan.abs, restored, { flag: "wx", flush: true })
      }
    } else {
      fs.unlinkSync(plan.abs)
    }
    const saved = fileState(plan.abs)
    if ((saved && sha256Hex(saved)) !== plan.beforeDigest)
      throw new CheckpointError("CHECKPOINT_FAILED", "恢复回读失败，请核对安全点：" + plan.file)
    item.afterDigest = plan.beforeDigest
    item.afterSize = restored?.length ?? 0
    item.status = "applied"
    if (i === restorePlan.length - 1) safety.status = "applied"
    writeJsonAtomic(safetyManifest, safety)
    restoredFiles.push(plan.file)
  }
  const rolledBackRounds: string[] = []
  const now = new Date().toISOString()
  for (const row of affected) {
    const file = manifestPath(storeDir, task, row.roundId)
    const manifest = readManifest(file)
    for (const item of manifest.files) if (restoredFiles.includes(item.file)) item.status = "rolledBack"
    manifest.status = manifest.files.every(item => item.status === "rolledBack" ||
      (item.afterDigest === undefined && item.intentDigest === undefined)) ? "rolledBack" : "partial"
    if (manifest.status === "rolledBack") {
      manifest.rolledBackAt = now
      rolledBackRounds.push(row.roundId)
    }
    writeJsonAtomic(file, manifest)
  }
  return { rolledBackRounds, safetyRoundId, restoredFiles }
}

export function latestManifest(storeDir: string, taskId: string, roundId: string): CheckpointManifest | null {
  const file = manifestPath(storeDir, checkId(taskId, "taskId"), checkId(roundId, "roundId"))
  if (!fs.existsSync(file)) return null
  return readManifest(file)
}
