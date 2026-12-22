import fs from "node:fs/promises"
import path from "node:path"
import { lstatSync } from "node:fs"
import type { Project, Result } from "../shared/types"
import { readFile } from "./files"
import { restrictedFile, versionPath } from "./handoff"

const document = /\.(?:schdoc|xlsx?|csv|pdf|docx?)$/i
const generated =
  /^(?:node_modules|build|dist|target|objects|listings|__pycache__|local-data|cmake-build-.*|cmakefiles|outputs?|obj|records|release|history|历史|历史版本)$/i
const hidden = /^\.|^~\$|[\\:\x00-\x1f?*<>|"]|[. ]$|^(?:cmakecache\.txt|cmakeuserpresets\.json|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i
const listed = new WeakMap<Project, Set<string>>()

// 只列本机路径。补充资料不会进入源码清单、资料授权或模型上下文。
export async function listProjectResources(
  p: Project,
  current = () => true
): Promise<Result<"projectResources">> {
  const sources = new Set(p.files)
  const outputs = new Set(
    [...p.targets, ...(p.hiddenTargets || [])]
      .flatMap((t) => [t.binaryDir, t.listingDir])
      .filter(Boolean)
      .map((d) => path.posix.normalize(d.replaceAll("\\", "/")).toLowerCase().replace(/\/$/, ""))
  )
  const files: string[] = []
  const folders = ["."]
  let skipped = 0
  let visited = 0
  // 按批检查硬链接，不在主线程上同步遍历整棵目录树。
  const batch: string[] = []
  async function checkFiles() {
    await Promise.all(batch.map(async (file) => {
      try {
        const info = await fs.lstat(path.join(p.root, file))
        if (info.isFile() && info.nlink === 1) files.push(file)
      } catch {
        skipped++
      }
    }))
    batch.length = 0
  }
  for (const folder of folders) {
    if (!current()) throw Error("当前工程已切换，请重新操作")
    try {
      const entries = await fs.opendir(versionPath(p.root, folder))
      for await (const entry of entries) {
        if (++visited > 50000 || !current()) break
        if (entry.isSymbolicLink() || hidden.test(entry.name)) continue
        const file = path.posix.join(folder, entry.name)
        if (restrictedFile(file)) continue
        if (entry.isDirectory()) {
          if (!generated.test(entry.name) && !outputs.has(file.toLowerCase())) folders.push(file)
        } else if (entry.isFile() && (sources.has(file) || document.test(file))) {
          batch.push(file)
          if (batch.length === 32) await checkFiles()
        }
      }
    } catch {
      skipped++
    }
    if (visited > 50000) break
  }
  if (batch.length) await checkFiles()
  if (!current()) throw Error("当前工程已切换，请重新操作")
  listed.set(p, new Set(files))
  return { files: files.sort(), truncated: visited > 50000, skipped }
}

function listedPath(p: Project, file: string) {
  if (!listed.get(p)?.has(file)) throw Error("请刷新工程资料后重新选择文件。")
  // 从列出到点击期间，文件或其上级目录可能已被换成链接。
  const absolute = versionPath(p.root, file)
  if (!lstatSync(absolute, { throwIfNoEntry: false })?.isFile())
    throw Error("资料已移动或删除，请刷新工程资料。")
  return absolute
}

export function projectResourcePath(p: Project, file: string) {
  if (!document.test(file)) throw Error("仅支持定位工程文档、原理图和表格。")
  return listedPath(p, file)
}

export function readProjectResource(p: Project, file: string) {
  if (document.test(file)) throw Error("此资料仅支持在资源管理器中定位。")
  listedPath(p, file)
  return readFile(p, file)
}
