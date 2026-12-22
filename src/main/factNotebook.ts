import fs from "node:fs"
import path from "node:path"
import { randomUUID } from "node:crypto"
import type { Project } from "../shared/types"
import type { Store } from "./store"
import { atomic, inside, sha } from "./files"

type Title = { key: string; time: string }
type Receipt = string | { hash: string; original: Title }
type Note = { id: string; data: unknown; edited: boolean; body: string; original?: Title }
const digest = /^[a-f0-9]{64}$/
const limit = 512
const maxBytes = 64 * 1024

// YAML 双引号字符串和流式映射采用 JSON 子集。不要把模型或用户内容直接拼进属性名。
function yamlValue(value: unknown) {
  return JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029]/g,
    char => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"))
}
function render(id: string, data: unknown, body: string) {
  const key = (data as { key?: unknown } | null)?.key
  const title = typeof key === "string" ? key : "工程事实"
  return ["---", "title: " + yamlValue(title), "id: " + yamlValue(id),
    "data: " + yamlValue(data), "---", body].join("\n")
}
function parse(id: string, bytes: Buffer, receipt: Receipt): Note {
  const edited = sha(bytes) !== (typeof receipt === "string" ? receipt : receipt.hash)
  const original = typeof receipt === "string" ? {} : { original: receipt.original }
  const text = bytes.toString("utf8")
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)
  const payload = header?.[1].split(/\r?\n/).find(line => line.startsWith("data: "))
  if (header && payload) {
    try {
      return { id, data: JSON.parse(payload.slice(6)), edited, ...(edited ? original : {}),
        body: text.slice(header[0].length) }
    } catch { /* 元数据损坏时保留原文，禁止自动覆盖。 */ }
  }
  return { id, data: undefined, edited: true, body: text, ...original }
}

function read(file: string) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes || fs.realpathSync.native(file) !== file)
    throw Error("事实笔记路径或大小异常")
  const bytes = fs.readFileSync(file)
  if (bytes.length !== stat.size) throw Error("事实笔记正在修改")
  return bytes
}

export function notebook(store: Store, p: Project, partition: string) {
  const project = store.key(p)
  const memory = !store.data || !path.isAbsolute(store.data)
  const prefix = "knowledge/notebook-v1/" + sha(project) + "/" + partition + "/"
  const receipt = (id: string) => store.get<Receipt>(prefix + id, "")
  const local = () => store.get<Record<string, string>>(prefix + "memory", {})

  // 逐层核对真实目录，避免目录联接或符号链接将笔记写回工程。
  function directory(create = false, history = false) {
    if (memory || !digest.test(partition) || !digest.test(project)) return ""
    let dir = fs.realpathSync.native(store.data)
    if (p.root && inside(p.root, dir)) return ""
    const parts = ["projects", project, "facts", partition]
    if (history) parts.push(".history")
    for (const part of parts) {
      dir = path.join(dir, part)
      if (p.root && inside(p.root, dir)) return ""
      if (!fs.lstatSync(dir, { throwIfNoEntry: false })) {
        if (!create) continue
        fs.mkdirSync(dir)
      }
      if (!fs.lstatSync(dir).isDirectory() || fs.realpathSync.native(dir) !== dir) return ""
    }
    return dir
  }
  function names(dir: string) {
    return fs.readdirSync(dir).filter(name => /^[a-f0-9]{64}\.md$/.test(name))
  }
  return {
    get folder() {
      try { return directory() } catch { return "" }
    },
    list(): Note[] {
      if (!digest.test(partition)) return []
      if (memory) return Object.entries(local()).map(([id, text]) => parse(id, Buffer.from(text), receipt(id)))
      const result: Note[] = []
      try {
        const dir = directory()
        if (!dir || !fs.existsSync(dir)) return []
        for (const name of names(dir)) {
          if (result.length >= limit) break
          try {
            const id = name.slice(0, -3)
            const bytes = read(path.join(dir, name))
            if (bytes) result.push(parse(id, bytes, receipt(id)))
          } catch { /* 单篇异常不应使其他笔记消失。 */ }
        }
      } catch { return [] }
      return result
    },
    put(id: string, data: unknown, body: string) {
      if (!digest.test(id) || !digest.test(partition) || typeof body !== "string" || body.includes("\0")) return false
      try {
        const text = render(id, data, body)
        if (Buffer.byteLength(text) > maxBytes) return false
        const previous = receipt(id)
        const expected = typeof previous === "string" ? previous : previous.hash
        if (memory) {
          const entries = local()
          if (!entries[id] && Object.keys(entries).length >= limit) return false
          if ((entries[id] ? sha(entries[id]) : "") !== expected) return false
          store.set(prefix + "memory", { ...entries, [id]: text })
        } else {
          const dir = directory(true)
          if (!dir) return false
          const file = path.join(dir, id + ".md")
          const old = read(file)
          // 来源信任只依赖本机登记的原文摘要，笔记内的属性不能为自身背书。
          if ((old ? sha(old) : "") !== expected) return false
          if (old) {
            if (sha(text) === expected) return true
            const archive = directory(true, true)
            if (!archive) return false
            const backup = path.join(archive, id + "-" + randomUUID() + ".md")
            fs.writeFileSync(backup, old, { flag: "wx", flush: true })
            if (sha(fs.readFileSync(backup)) !== expected) return false
            atomic(file, text, expected)
          } else {
            if (names(dir).length >= limit) return false
            fs.writeFileSync(file, text, { flag: "wx", flush: true })
          }
          if (!read(file)?.equals(Buffer.from(text))) return false
        }
        // 外部编辑甚至可能移除整段属性。登记项只保留原始标题、时间和摘要，不能从中恢复事实值。
        const info = data as Partial<Title> | null
        const original = {
          key: typeof info?.key === "string" ? info.key.slice(0, 100) : "工程事实",
          time: typeof info?.time === "string" ? info.time.slice(0, 48) : new Date().toISOString()
        }
        store.set(prefix + id, { hash: sha(text), original })
        return true
      } catch { return false }
    },
    remove(id: string) {
      if (!digest.test(id) || !digest.test(partition)) return false
      try {
        const expected = receipt(id)
        if (typeof expected !== "string" && !expected?.hash) return false
        if (memory) {
          const entries = local()
          if (!entries[id] || sha(entries[id]) !== (typeof expected === "string" ? expected : expected.hash)) return false
          const next = { ...entries }
          delete next[id]
          store.set(prefix + "memory", next)
          store.set(prefix + id, "disabled")
          return true
        }
        const dir = directory()
        if (!dir) return false
        const file = path.join(dir, id + ".md")
        const old = read(file)
        if (!old || sha(old) !== (typeof expected === "string" ? expected : expected.hash)) return false
        const archive = directory(true, true)
        if (!archive) return false
        const backup = path.join(archive, id + "-" + randomUUID() + ".md")
        fs.writeFileSync(backup, old, { flag: "wx", flush: true })
        if (!read(backup)?.equals(old)) return false
        fs.unlinkSync(file)
        store.set(prefix + id, "disabled")
        return true
      } catch { return false }
    }
  }
}
