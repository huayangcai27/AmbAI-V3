import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { SharedResources } from "../shared/sharedResources"

// 仅读取安装目录中已解压的包和随应用分发的模板。项目引用不参与清单。
export async function sharedResources(base: string): Promise<SharedResources> {
  const root = process.env.CMSIS_PACK_ROOT || path.join(os.homedir(), "AppData/Local/Arm/Packs")
  const result: SharedResources = { packs: [], incomplete: false, templates: [], assets: [], freeRTOS: false }
  const entries = async (dir: string) => {
    try {
      return await fs.readdir(dir, { withFileTypes: true })
    } catch (e) {
      if (dir !== root || (e as NodeJS.ErrnoException).code !== "ENOENT") result.incomplete = true
      return []
    }
  }
  async function scan(parts: string[]) {
    for (const item of await entries(path.join(root, ...parts))) {
      if (item.name.startsWith(".") || item.isSymbolicLink()) continue
      if (parts.length < 3 && item.isDirectory()) await scan([...parts, item.name])
      if (parts.length === 3 && item.isFile() && /\.pdsc$/i.test(item.name)) {
        const [vendor, family, version] = parts
        result.packs.push({ vendor, family, version, descriptor: item.name })
      }
    }
  }
  if (path.resolve(root).startsWith("\\\\")) result.incomplete = true
  else await scan([])
  result.packs.sort((a, b) => a.vendor.localeCompare(b.vendor) || a.family.localeCompare(b.family) ||
    b.version.localeCompare(a.version, "en", { numeric: true }))
  result.freeRTOS = result.packs.some(p => p.vendor === "ARM" && p.family === "CMSIS-FreeRTOS" && p.version === "10.3.1")

  const folder = path.join(base, "services/platforms/f423")
  const files = new Set((await entries(folder)).filter(d => d.isFile()).map(d => d.name))
  if (files.has("keil.txt") && files.has("startup-keil.txt")) result.templates.push("Keil AC5")
  const names = {
    fifo: "串口 FIFO", master: "Modbus RTU 主站（03 / 06）", slave: "Modbus RTU 从站（03 / 06）",
    storage: "存储读写接口", watchdog: "看门狗任务检查", log: "调试日志", upgrade: "升级镜像入口检查"
  }
  for (const [id, name] of Object.entries(names)) {
    const file = id + ".txt"
    if (!files.has(file)) continue
    try {
      const text = await fs.readFile(path.join(folder, file), "utf8")
      result.assets.push({ name, description: text.match(/^\/\*\s*(.+?)\s*\*\//)?.[1] || "" })
    } catch {
      result.incomplete = true
    }
  }
  if ((await entries(path.join(base, "services"))).some(d => d.isFile() && d.name === "project_create.py"))
    result.assets.push({ name: "Modbus CRC16", description: "随主站和从站自动加入，也可单独选择。" })
  return result
}
