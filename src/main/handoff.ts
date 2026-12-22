import fs from "node:fs"
import path from "node:path"
import { safe } from "./files"

// 常规源目录只补 project.walk 未覆盖的脚本与链接输入，避免把它们授权给编辑器或模型。
const supplemental = /\.(?:ps1|psm1|psd1|cmd|bat|sh|bash|js|mjs|cjs|vbs|mk|lds)$/i
const script = (name: string) => supplemental.test(name) || /\.(?:py|cmake|ld|sct|icf)$/i.test(name)
const managed = /^(?:docs|release|\.ambai)\//i
const generated = /^(?:build|records|release|cmakefiles|obj)$/i
const documents = /\.(?:schdoc|pdf|docx?|xlsx?|pptx?|rtf|png|jpe?g|svg|csv|md|txt)$/i
const restricted =
  /(?:^|[-_\s.])(?:secrets?|credentials?|passwords?|api[-_\s]?keys?|private[-_\s]?key|tokens?|auth|license|local|private|sessions?|connections?|readings?|raw|cache|backups?|tmp|temp|results?|logs?|workbench)(?:$|[-_\s.])|个人|私有|现场配置|原始读数|备份|缓存|密码|凭据|密钥/i
const excludedDir =
  /^(?:node_modules|objects|listings|__pycache__|cmake-build-.*|dist|target|outputs?|history|历史|历史版本)$/i
const hiddenGroups = /^(?:scripts|build|knowledge|hardware|tests)$/i

export function restrictedFile(file: string) {
  if (/^release\//i.test(file)) return true
  const parts = file.toLowerCase().split("/")
  if (parts[0] === "docs") return !valid(parts) || !directoryAllowed(parts.slice(0, -1))
  // 普通源码仍按原规则处理，App_log.c 等模块名不是采集记录。
  if (/\.(?:c|cpp|cxx|cc|h|hpp|s|asm|inc|ld|sct|icf|cmake|uvprojx?|ambaiproj|rs|def)$/i.test(file))
    return false
  return parts.some((name) => restricted.test(name))
}

function directoryAllowed(parts: string[]) {
  const [root, folder, group] = parts
  if (parts.some((name) => excludedDir.test(name))) return false
  if (root === "docs") return !parts.includes("build")
  if (root === "release") return parts.length === 1
  if (root !== ".ambai") return !parts.some((name) => generated.test(name))
  if (parts.length === 1) return true
  if (!hiddenGroups.test(folder)) return false
  if (folder === "build" || folder === "scripts")
    return !parts.slice(2).some((name) => generated.test(name))
  // 老工程 instrument/ 中是现场服务配置和仪器数据库，工况文件位于同级 instrument-presets/。
  if (folder === "tests" && /^(?:instrument|devices?|reports?|runs?|data)$/.test(group)) return false
  return !parts.slice(2).includes("build")
}

function valid(parts: string[]) {
  return !parts.some(
    (name, index) =>
      !name ||
      (name.startsWith(".") && !(index === 0 && name === ".ambai")) ||
      /[\\:\x00-\x1f?*<>|"]|[. ]$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name) ||
      restricted.test(name)
  )
}

export function handoffFile(file: string) {
  const ordinary = !managed.test(file)
  if (ordinary && !supplemental.test(file) && !/(?:^|\/)makefile$/i.test(file)) return false
  const parts = file.toLowerCase().split("/")
  if (!valid(parts) || !directoryAllowed(parts.slice(0, -1))) return false
  if (ordinary) return true
  const [root, folder] = parts
  const name = parts.at(-1)!
  if (root === "docs") return documents.test(name) && !name.startsWith("~$")
  if (root === "release") return /^\d+_[^_]+_[^_]+_.+_[vt]\d+_(?:app|iap)\.(?:hex|bin)$/.test(name)
  if (parts.length === 2)
    return /^(?:agents\.md|asset-lock\.yaml|project-identity\.json|board-functions\.json|knowledge-[0-9a-f]{16}\.json)$/.test(
      name
    )
  if (folder === "build" || folder === "scripts") {
    // 与 build_inputs.py 一致，旧 build 中工具生成的 Makefile 和安装脚本不交接。
    if (folder === "build" && (name === "makefile" || name === "cmake_install.cmake")) return false
    return (
      script(name) ||
      name === "cmakelists.txt" ||
      name === "makefile" ||
      (folder === "scripts" && /\.(?:json|ya?ml|cfg|ini)$/.test(name))
    )
  }
  // 本地交接须带上已上传的页组，否则恢复时只有清单、没有图纸。
  if (folder === "hardware" && parts[2] === "schematics")
    return (parts.length === 4 && name === "current.json") ||
      (parts.length === 5 && /^[a-f0-9]{32}$/.test(parts[3]) && name.endsWith(".schdoc"))
  if (folder === "knowledge" || folder === "hardware") return /\.(?:md|json|ya?ml|csv)$/.test(name)
  if (folder !== "tests") return false
  // 工具边界测试依赖自行编译的替身源码，不保留临时 EXE 或模拟工程。
  if (parts.length === 4 && parts[2] === "tools" && name.endsWith(".cs")) return true
  if (script(name) || name.endsWith(".md")) return true
  if (!/\.(?:json|csv|ya?ml)$/.test(name)) return false
  if (/(?:^|[-_.])(?:service|settings?|ports?|device|database)(?:$|[-_.])/.test(name)) return false
  return parts
    .slice(2)
    .some((part) =>
      /(?:^|[-_.])(?:plans?|fixtures?|presets?|cases?|criteria|acceptance|instrument|判据|工况|夹具|测试计划)(?:$|[-_.])/.test(
        part
      )
    )
}

export function newScriptPath(file: string) {
  return !managed.test(file) && handoffFile(file)
}

export async function handoffFiles(root: string, outputs: string[]) {
  const files: string[] = []
  const generatedFolders = new Set(outputs)
  async function scan(relative: string) {
    const folder = relative ? safe(root, relative) : root
    for (const item of await fs.promises.readdir(folder, { withFileTypes: true })) {
      if (item.isSymbolicLink()) continue
      const file = relative ? relative + "/" + item.name : item.name
      if (item.isDirectory()) {
        if (generatedFolders.has(file.toLowerCase() + "/") && !/^\.ambai\/build(?:\/|$)/i.test(file)) continue
        const parts = file.toLowerCase().split("/")
        if (valid(parts) && directoryAllowed(parts)) await scan(file)
      } else if (item.isFile() && handoffFile(file)) {
        if (files.length >= 35000) throw Error("本地 SVN 交接文件超过 35000 个，请检查资料目录")
        files.push(file)
      }
    }
  }
  await scan("")
  return files
}

// 历史文件可能已被换成工程内部的目录链接，不能经由别名覆盖其它路径。
export function versionPath(root: string, relative: string) {
  const file = safe(root, relative)
  let current = root
  for (const name of path.relative(root, file).split(path.sep)) {
    current = path.join(current, name)
    const info = fs.lstatSync(current, { throwIfNoEntry: false })
    if (!info) break
    if (info.isSymbolicLink() || (info.isFile() && info.nlink !== 1))
      throw Error("版本文件存在链接 " + relative)
  }
  return file
}
