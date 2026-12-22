import path from "node:path"
import { createTwoFilesPatch } from "diff"
import { decodeBytes, sha } from "./files"
import type { CheckpointReviewFile } from "../shared/checkpoints"

type Image = Buffer | null | undefined

function version(bytes: Image) {
  if (bytes === undefined) return { info: "旧记录缺少该版本" }
  if (bytes === null) return { info: "文件不存在", text: "" }
  try {
    const { text, encoding } = decodeBytes(bytes)
    const crlf = text.includes("\r\n")
    const rest = text.replace(/\r\n/g, "")
    const eol = rest.includes("\r") || (crlf && rest.includes("\n")) ? "混合换行" : crlf ? "CRLF" : "LF"
    return { info: encoding + " · " + eol + " · " + bytes.length + " B", text }
  } catch {
    return { info: "非文本或编码不明 · " + bytes.length + " B" }
  }
}

// 差异只显示，不作为写入依据。读取原始字节时即使遇到编码不明也不会替换字符。
export function describeDiff(from: Image, to: Image, before: string, after: string): string {
  const a = version(from), b = version(to)
  const head = before + " (" + a.info + ")\n" + after + " (" + b.info + ")\n"
  if (a.text === undefined || b.text === undefined) return head + "无法准确展示文本差异。"
  if (from === to || (from && to && sha(from) === sha(to))) return head + "字节一致。"
  const patch = createTwoFilesPatch(before, after, a.text, b.text, "", "", {
    context: 3, timeout: 200, maxEditLength: 3000
  })
  if (patch === undefined) return head + "差异过大，请在外部核对原件与快照。"
  if (patch.length > 120_000) return head + patch.slice(0, 120_000) + "\n… 预览已截断，请核对原件与快照。"
  return head + patch
}

/** 历史两端均检查。重名头文件保守关联，宏展开或不可解码时不拆分。 */
export function collectIncludes(images: Image[]): Set<string> {
  const names = new Set<string>()
  for (const bytes of images) {
    if (bytes === null) continue
    if (bytes === undefined) { names.add("*"); continue }
    const source = version(bytes).text
    if (source === undefined) { names.add("*"); continue }
    const lines = source.replace(/\\\r?\n/g, "").replace(/\/\*[\s\S]*?\*\//g, " ")
    for (const hit of lines.matchAll(/^[\t ]*#\s*include(?:_next)?\b([^\n\r]*)/gm)) {
      const name = hit[1].trim().match(/^["<]([^">]+)[">]/)?.[1]
      names.add(name ? path.win32.basename(name).toLowerCase() : "*")
    }
  }
  return names
}

export function connectDependencies(files: CheckpointReviewFile[], includes: Map<string, Set<string>>) {
  const candidates = files.filter(item => item.restore !== "none" || item.state === "external")
  for (const a of candidates) {
    const refs = includes.get(a.file)!
    for (const b of candidates) {
      if (a === b || (!refs.has("*") && !refs.has(path.win32.basename(b.file).toLowerCase()))) continue
      if (!a.requires.includes(b.file)) a.requires.push(b.file)
      if (!b.requires.includes(a.file)) b.requires.push(a.file)
    }
  }
}

