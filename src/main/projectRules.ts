import fs from "node:fs"
import { z } from "zod"
import type { Project, SourceFile } from "../shared/types"
import { encodeText, readFile, safe, sha, writeVerified } from "./files"
import { loadRuleFile, validateRuleFile } from "./permissions"
import { PERMISSION_FILE, type PermissionRuleDoc } from "../shared/permissions"

const file = ".ambai/AGENTS.md"
const maxBytes = 8 * 1024 * 1024
const edit = z.strictObject({
  digest: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  text: z.string().max(maxBytes)
})

// 仅在此处给通用文本读写函数提供固定路径，不扩大工程文件清单或资料授权。
function scope(p: Project): Project {
  return { ...p, files: [file] }
}

function rulesDirectory(p: Project, create = false) {
  const dir = safe(p.root, ".ambai")
  if (create && !fs.existsSync(dir)) fs.mkdirSync(dir)
  const folder = fs.lstatSync(dir, { throwIfNoEntry: false })
  if (!folder) return false
  if (!folder.isDirectory() || fs.realpathSync.native(dir) !== dir)
    throw Error("工程 .ambai 必须是本工程内的普通目录。")
  return true
}

export function readProjectRules(p: Project): SourceFile | null {
  if (!rulesDirectory(p)) return null
  const source = safe(p.root, file)
  const item = fs.lstatSync(source, { throwIfNoEntry: false })
  if (!item) return null
  if (!item.isFile() || item.nlink !== 1 || fs.realpathSync.native(source) !== source)
    throw Error("工程规则必须是普通文件，不支持链接或路径别名。")
  return readFile(scope(p), file)
}

export function saveProjectRules(p: Project, backup: string, raw: unknown): SourceFile {
  if (p.product?.identityBlocked) throw Error("无法确认工程身份，请先核对工程清单。")
  const input = edit.safeParse(raw)
  if (!input.success) throw Error("规则参数无效或文本过长，请检查后重试。")
  const { digest, text } = input.data
  const original = readProjectRules(p)
  if ((original?.digest ?? null) !== digest)
    throw Error("磁盘上的工程规则已变化，未覆盖。请复制草稿后刷新核对。")
  const data = encodeText(original ?? { file, encoding: "UTF-8", eol: "LF", text: "", digest: "" }, text)
  if (data.length > maxBytes) throw Error("工程规则超过 8 MiB，请缩减后重试。")
  if (original) return writeVerified(scope(p), backup, original, data)

  // 仅在手动保存新文件时按需建目录。禁止覆盖预览后他人创建的同名文件。
  if (!rulesDirectory(p, true)) throw Error("工程目录已变化，请重新打开工程后核对。")
  fs.writeFileSync(safe(p.root, file), data, { flag: "wx", flush: true })
  const saved = readProjectRules(p)
  if (saved?.digest !== sha(data)) throw Error("新建工程规则校验失败，请核对工程目录。")
  return saved
}

const permissionMaxBytes = 65536

/** 读取 `.ambai/permissions.json`。无效文件也回显原文（≤64 KiB），便于在界面修正。 */
export function readPermissionRules(p: Project): PermissionRuleDoc {
  const loaded = loadRuleFile(p.root)
  let text = ""
  let digest: string | null = null
  if (loaded.exists) {
    try {
      const stat = fs.lstatSync(loaded.file)
      if (stat.isFile() && !stat.isSymbolicLink() && stat.size <= permissionMaxBytes) {
        const bytes = fs.readFileSync(loaded.file)
        text = bytes.toString("utf8")
        digest = sha(bytes)
      }
    } catch {
      text = ""
      digest = null
    }
  }
  return {
    file: PERMISSION_FILE,
    exists: loaded.exists,
    invalid: loaded.invalid,
    errors: loaded.errors,
    rules: loaded.rules,
    text,
    digest
  }
}

/** 校验并保存项目权限规则文件；覆盖前备份到工程备份目录，写入后回读校验。 */
export function savePermissionRules(p: Project, backup: string, raw: unknown): PermissionRuleDoc {
  if (p.product?.identityBlocked) throw Error("无法确认工程身份，请先核对工程清单。")
  const input = z
    .strictObject({ text: z.string().max(permissionMaxBytes), digest: z.string().regex(/^[a-f0-9]{64}$/).nullable() })
    .safeParse(raw)
  if (!input.success) throw Error("权限规则参数无效或文本过长，请检查后重试。")
  let parsed: unknown
  try {
    parsed = JSON.parse(input.data.text)
  } catch (e) {
    throw Error("规则文件 JSON 解析失败: " + (e as Error).message)
  }
  const validation = validateRuleFile(parsed)
  if (!validation.ok || !validation.value) throw Error("权限规则无效：" + validation.errors.join("；"))
  const normalized = JSON.stringify(validation.value, null, 2) + "\n"
  const current = readPermissionRules(p)
  if ((current.digest ?? null) !== input.data.digest)
    throw Error("磁盘上的权限规则已变化，未覆盖。请复制草稿后刷新核对。")
  if (!rulesDirectory(p, true)) throw Error("工程目录已变化，请重新打开工程后核对。")
  const scopeP: Project = { ...p, files: [PERMISSION_FILE] }
  const target = safe(p.root, PERMISSION_FILE)
  const item = fs.lstatSync(target, { throwIfNoEntry: false })
  if (item) {
    if (!item.isFile() || item.nlink !== 1 || fs.realpathSync.native(target) !== target)
      throw Error("权限规则必须是普通文件，不支持链接或路径别名。")
    const original = readFile(scopeP, PERMISSION_FILE)
    const data = encodeText(original, normalized)
    writeVerified(scopeP, backup, original, data)
  } else {
    const data = Buffer.from(normalized, "utf8")
    fs.writeFileSync(target, data, { flag: "wx", flush: true })
    const saved = readFile(scopeP, PERMISSION_FILE)
    if (saved.digest !== sha(data)) throw Error("新建权限规则校验失败，请核对工程目录。")
  }
  return readPermissionRules(p)
}
