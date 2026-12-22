import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { Target } from "../shared/types"
import { ac5Version, checkArmcc } from "./build"
import { compilerInventory, installedFile } from "./compilerInventory"
import { safe } from "./files"
import type { Worker } from "./tools"

type DependencyTarget = Pick<Target, "name" | "backend" | "device" | "pack" | "toolVersion"> & Partial<Pick<Target, "project">>
type Descriptor = { pack: string; devices: string[] }
const required = "5060960::" + ac5Version + "::"

async function inspectPack(w: Worker, pack: string, signal: AbortSignal): Promise<Descriptor | string> {
  const parts = /^([\w-]+)\.([\w-]+)\.(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)$/.exec(pack)
  if (!parts) return "无法核实 Pack 声明 " + pack
  const [, vendor, name, version] = parts
  const uv = w.tools.uv4
  const roots = [process.env.CMSIS_PACK_ROOT, process.env.ARM_PACK_ROOT,
    path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData/Local"), "Arm/Packs"),
    path.isAbsolute(uv) && path.resolve(path.dirname(uv), "../ARM/PACK"), "C:/Keil_v5/ARM/PACK"]
  let unreadable = false
  for (const root of new Set(roots)) {
    if (!root || !path.isAbsolute(root) || !fs.existsSync(root)) continue
    try {
      const file = safe(fs.realpathSync.native(root), path.join(vendor, name, version, vendor+"."+name+".pdsc"))
      if (!fs.statSync(file, {throwIfNoEntry:false})?.isFile()) continue
      const info = await w.run<Descriptor>("projectPackDevices", {file}, signal)
      if (info.pack.toLowerCase() !== pack.toLowerCase()) return "已安装的描述文件与声明不符 " + pack
      return info
    } catch {
      signal.throwIfAborted()
      unreadable = true
    }
  }
  return (unreadable ? "无法读取 Pack 描述 " : "在本机安装目录未找到指定版本的 Pack ") + pack
}

export async function projectDependencies(w: Worker, targets: DependencyTarget[], signal: AbortSignal): Promise<string[]> {
  signal.throwIfAborted()
  if (!targets.length) return []
  const issues: string[] = []
  const packs = new Map<string, Descriptor | string>()
  const uv = w.tools.uv4
  const tools = compilerInventory(uv)
  const installed = installedFile(uv)
  let ac5Issue = ""
  if (installed && tools.AC5 && targets.some(t => t.backend === "AC5")) {
    try {
      await checkArmcc(tools.AC5, signal)
    } catch (e) {
      signal.throwIfAborted()
      ac5Issue = e instanceof Error ? e.message : "未核实 " + ac5Version
    }
  }
  for (const t of targets) {
    signal.throwIfAborted()
    const device = t.device.trim().replace(/^-/, "")
    const prefix = [t.project, t.name, device].filter(Boolean).join(" · ") + "："
    if (!device) issues.push(prefix + "未声明器件，无法核实芯片")
    if (t.backend !== "AC5") {
      const missing = t.backend === "AC6" && !tools.AC6 ? "未发现 armclang，" : ""
      issues.push(prefix + missing + t.backend + " 目标仅供查看，当前构建仅支持 AC5 " + ac5Version)
    } else {
      if (!installed) issues.push(prefix + "未找到 µVision")
      else if (!tools.AC5) issues.push(prefix + "未找到 AC5 armcc")
      else if (ac5Issue) issues.push(prefix + ac5Issue)
      if (!t.toolVersion.startsWith(required))
        issues.push(prefix + "工程编译器 " + (t.toolVersion.split("::")[1] || "版本未核实") + "，当前构建需要 " + ac5Version)
    }
    const pack = t.pack.trim()
    if (!pack) continue
    if (!packs.has(pack)) packs.set(pack, await inspectPack(w, pack, signal))
    const info = packs.get(pack)!
    if (typeof info === "string") issues.push(prefix + info)
    else if (device && !info.devices.some(d => d.toLowerCase() === device.toLowerCase()))
      issues.push(prefix + "在 " + pack + " 中未核实该器件")
  }
  return issues
}

export async function creationDependencies(w: Worker, chip: string, custom: boolean, signal: AbortSignal, pack: string) {
  // 外部描述已由创建服务按所选文件和 stamp 验证，可位于标准 Pack 目录之外。
  return projectDependencies(w, [{name:"新建工程", device:chip, backend:"AC5", toolVersion:required,
    pack:custom ? "" : pack}], signal)
}
