import fs from "node:fs"
import path from "node:path"
import type { Project } from "../shared/types"
import { acquire, type Release } from "./resources"

const normalize = (file: string) => (process.platform === "win32" ? file.toLowerCase() : file)

export function pathKey(file: string) {
  const absolute = path.resolve(file)
  let dir = absolute
  while (true) {
    try {
      const real = fs.realpathSync.native(dir)
      return normalize(dir === absolute ? real : path.join(real, path.relative(dir, absolute)))
    } catch {
      // 构建目录可能还没生成，仍须解析已有的上级目录，包括其联接点。
      const parent = path.dirname(dir)
      if (parent === dir) return normalize(absolute)
      dir = parent
    }
  }
}

type Wait = { signal: AbortSignal; waiting: (label: string) => void }
type Lease = { title: string; root: string; keys: Set<string>; released?: (owner: Lease) => void }
const requests = new Set<Lease>()

// 每次申请只对每个目录查一次物理路径及链接名，不逐个打开大工程里的数万份源文件。
function directory(dir: string) {
  const key = pathKey(dir)
  const prefix = key.endsWith(path.sep) ? key : key + path.sep
  const links = new Set<string>()
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }))
      if (entry.isSymbolicLink()) links.add(normalize(entry.name))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return { prefix, links: undefined }
  }
  return { prefix, links }
}

function resources(p: Project): Lease {
  const root = pathKey(p.root)
  const keys = new Set([root])
  const dirs = new Map<string, ReturnType<typeof directory>>()
  for (const file of p.files) {
    // 清单里的相对路径采用斜杠，另兼容 Windows 本地路径。目录只做一次 resolve。
    const start = Math.max(file.lastIndexOf("/"), file.lastIndexOf(path.sep)) + 1
    const parent = file.slice(0, start)
    let dir = dirs.get(parent)
    if (!dir) {
      dir = directory(path.resolve(p.root, parent))
      dirs.set(parent, dir)
    }
    const name = normalize(file.slice(start))
    keys.add(!dir.links || dir.links.has(name) ? pathKey(path.resolve(p.root, file)) : dir.prefix + name)
  }
  for (const t of p.targets) {
    // 联合编译和调试同时占用两个固件的输出目录。
    for (const dir of [t.binaryDir, t.listingDir]) if (dir) keys.add(pathKey(path.resolve(p.root, dir)))
  }
  return { root, keys, title: p.title }
}

function overlaps(a: Lease, b: Lease) {
  if (a.root === b.root) return true
  const [small, large] = a.keys.size <= b.keys.size ? [a.keys, b.keys] : [b.keys, a.keys]
  for (const key of small) if (large.has(key)) return true
  return false
}

function leave(lease: Lease) {
  if (!requests.delete(lease)) return
  for (const other of requests) other.released?.(lease)
}

// 只依赖更早且资源重叠的申请。等候者不持有管道，同时也不会被后来的共享资源申请插队。
function waitTurn(lease: Lease, owners: Set<Lease>, options: Wait) {
  const { signal } = options
  return new Promise<void>((resolve, reject) => {
    const cancel = (reason: unknown) => {
      signal.removeEventListener("abort", onAbort)
      leave(lease)
      reject(reason)
    }
    const onAbort = () => cancel(signal.reason)
    lease.released = (owner) => {
      if (!owners.delete(owner) || owners.size) return
      delete lease.released
      signal.removeEventListener("abort", onAbort)
      resolve()
    }
    signal.addEventListener("abort", onAbort, { once: true })
    try {
      options.waiting(owners.values().next().value!.title)
    } catch (error) {
      cancel(error)
    }
  })
}

async function enter(p: Project, options?: Wait): Promise<Release> {
  options?.signal.throwIfAborted()
  const lease = resources(p)
  const owners = new Set<Lease>()
  for (const held of requests) {
    if (!overlaps(held, lease)) continue
    if (!options) throw Error(held.title + " 正在使用这个工程、共享文件或构建目录，请在操作结束后重试。")
    owners.add(held)
  }
  requests.add(lease)
  try {
    if (options && owners.size) await waitTurn(lease, owners, options)
    options?.signal.throwIfAborted()
    const release = await acquire("Workspace " + lease.root, p)
    // 先关闭命名管道再通知下一个申请，重复调用返回同一个释放结果。
    let closing: Promise<void> | undefined
    return () => (closing ??= release().finally(() => leave(lease)))
  } catch (e) {
    leave(lease)
    throw e
  }
}

export function reserve(p: Project) {
  return enter(p)
}

export async function withWorkspace<T>(p: Project, run: () => Promise<T>, options?: Wait) {
  const release = await enter(p, options)
  try {
    options?.signal.throwIfAborted()
    return await run()
  } finally {
    await release()
  }
}
