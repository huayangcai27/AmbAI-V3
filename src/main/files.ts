import fs from "node:fs"
import path from "node:path"
import { createHash, randomUUID } from "node:crypto"
import iconv from "iconv-lite"
import type { Project, SourceFile } from "../shared/types"

export const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex")
export function ensure(p: string) {
  fs.mkdirSync(p, { recursive: true })
  return p
}
export function inside(root: string, p: string) {
  const rel = path.relative(root, p)
  return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep)
}
export function safe(root: string, rel: string) {
  if (typeof rel !== "string" || path.isAbsolute(rel) || rel.includes(":") || rel.includes("\0"))
    throw Error("无效的工程相对路径")
  const p = path.resolve(root, rel)
  if (!inside(root, p)) throw Error("此文件在工程之外")
  let existing = p
  while (!fs.existsSync(existing) && path.dirname(existing) !== existing) existing = path.dirname(existing)
  if (!inside(root, fs.realpathSync.native(existing))) throw Error("拒绝工程外的链接")
  return p
}
export function sourcePath(project: Project, file: string) {
  if (!project.files.includes(file)) throw Error("请从当前工程重新选择文件")
  return safe(project.root, file)
}
export function decodeBytes(b: Buffer): Pick<SourceFile, "encoding" | "text"> {
  if (b.includes(0)) throw Error("文件包含 NUL，不按文本打开")
  if (b.subarray(0, 3).equals(Buffer.from([239, 187, 191])))
    return {
      encoding: "UTF-8 BOM",
      text: new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(b.subarray(3))
    }
  try {
    return { encoding: "UTF-8", text: new TextDecoder("utf8", { fatal: true }).decode(b) }
  } catch {
    const text = iconv.decode(b, "cp936")
    if (text.includes("\uFFFD") || !iconv.encode(text, "cp936").equals(b))
      throw Error("文件编码无法无损解析，已阻止写入")
    return { text, encoding: "GBK" }
  }
}
export function encodeText(file: SourceFile, input: string) {
  if (input.includes("\uFFFD") || input.includes("\0")) throw Error("内容有替换符或空字符，无法安全保存")
  if (file.eol === "Mixed") throw Error("换行格式混合，已阻止改写。请先在外部确认原始换行。")
  const text = input.replace(/\r\n?|\n/g, file.eol === "CRLF" ? "\r\n" : "\n")
  if (file.encoding === "GBK") {
    const b = iconv.encode(text, "cp936")
    if (iconv.decode(b, "cp936") !== text) throw Error("部分字符无法编码为 GBK，未写入")
    return b
  }
  const encoded = Buffer.from((file.encoding === "UTF-8 BOM" ? "\uFEFF" : "") + text)
  if (encoded.toString("utf8") !== (file.encoding === "UTF-8 BOM" ? "\uFEFF" : "") + text)
    throw Error("字符无效，未写入")
  return encoded
}
export function readFile(project: Project, file: string): SourceFile {
  const p = sourcePath(project, file)
  const stat = fs.statSync(p)
  if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw Error("仅支持 8 MiB 以内的文本文件")
  const b = fs.readFileSync(p)
  const { text, encoding } = decodeBytes(b)
  const rest = text.replace(/\r\n/g, "")
  const eol =
    rest.includes("\r") || (rest.includes("\n") && text.includes("\r\n"))
      ? "Mixed"
      : text.includes("\r\n")
        ? "CRLF"
        : "LF"
  return { file, text, encoding, eol, digest: sha(b), readOnly: (stat.mode & 0o222) === 0 }
}
export function atomic(p: string, data: string | Buffer, expected?: string) {
  ensure(path.dirname(p))
  const temp = p + "." + randomUUID() + ".tmp"
  try {
    fs.writeFileSync(temp, data, { flag: "wx", flush: true })
    if (expected && sha(fs.readFileSync(p)) !== expected)
      throw Error("磁盘内容已变化，保留你的草稿，请比较后重试")
    fs.renameSync(temp, p)
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp)
  }
}
export function saveFile(project: Project, backupDir: string, file: string, digest: string, draft: string) {
  const original = readFile(project, file)
  if (original.digest !== digest) throw Error("文件已被外部修改，未覆盖原件。请先比较磁盘内容。")
  if (original.text === draft || original.text.replace(/\r\n/g, "\n") === draft.replace(/\r\n/g, "\n"))
    return original
  return writeVerified(project, backupDir, original, encodeText(original, draft))
}
export function writeVerified(project: Project, backupDir: string, original: SourceFile, data: Buffer) {
  const { file, digest } = original
  const p = sourcePath(project, file)
  if (sha(data) === digest) return original
  // 打开后也可能被改成只读。先检查磁盘属性，再进入备份和替换流程。
  if ((fs.statSync(p).mode & 0o222) === 0) throw Error("文件为只读，未写入 " + file)
  const backup = path.join(backupDir, Date.now() + "-" + randomUUID(), file)
  ensure(path.dirname(backup))
  fs.copyFileSync(p, backup, fs.constants.COPYFILE_EXCL)
  if (sha(fs.readFileSync(backup)) !== digest) throw Error("原件在备份期间发生变化，已停止")
  atomic(p, data, digest)
  const check = readFile(project, file)
  if (check.digest !== sha(data)) throw Error("写入校验失败，备份在 " + backup)
  return check
}
