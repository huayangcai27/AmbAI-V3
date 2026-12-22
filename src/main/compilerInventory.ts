import fs from "node:fs"
import path from "node:path"

export function installedFile(file: string) {
  return !!file && path.isAbsolute(file) && !!fs.statSync(file, { throwIfNoEntry: false })?.isFile()
}

// 只列出当前 µVision 安装目录里的工具，不在首启时套用某个工程的版本约束。
export function compilerInventory(uv4: string) {
  const bin = (folder: string, exe: string) => {
    if (!path.isAbsolute(uv4)) return ""
    const file = path.resolve(path.dirname(uv4), "../ARM", folder, "bin", exe)
    return installedFile(file) ? file : ""
  }
  return { AC5: bin("ARMCC", "armcc.exe"), AC6: bin("ARMCLANG", "armclang.exe") }
}
