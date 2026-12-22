import net from "node:net"
import path from "node:path"
import os from "node:os"
import { sha } from "./files"
import type { Project } from "../shared/types"

export type Release = () => Promise<void>
function address(name: string) {
  const key = sha(name.toLowerCase()).slice(0, 32)
  return process.platform === "win32"
    ? "\\\\.\\pipe\\ambai-next-" + key
    : path.join(os.tmpdir(), "ambai-next-" + key + ".sock")
}
function holder(file: string) {
  return new Promise<string>((resolve) => {
    const client = net.connect(file)
    const finish = (who = "") => {
      client.destroy()
      resolve(who)
    }
    client.setTimeout(500, () => finish())
    client.once("error", () => finish())
    client.once("data", (b) => finish(String(b).slice(0, 120).replace(/\s+/g, " ")))
  })
}
// 命名管道随本进程退出而回收，不扫描、删除或接管旧版锁文件。
export async function acquire(name: string, p: Pick<Project, "title">): Promise<Release> {
  const pipe = address(name)
  const server = net.createServer((s) => {
    s.on("error", () => {})
    s.end("PID " + process.pid + " · " + p.title.slice(0, 80))
  })
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen({ path: pipe, exclusive: true }, () => resolve())
    })
  } catch (error) {
    if (["EADDRINUSE", "EACCES"].includes((error as NodeJS.ErrnoException).code || "")) {
      const owner = await holder(pipe)
      const label = name
        .replace(/^Serial /, "串口 ")
        .replace(/^Build /, "工程构建 ")
        .replace(/^Simulation /, "模拟端口 ")
      throw Error(
        "资源正被占用或不可访问 · " +
          label +
          (owner ? " · " + owner : "") +
          "。请在原窗口正常结束对应任务后重试。"
      )
    }
    throw error
  }
  return () =>
    new Promise<void>((resolve) => {
      if (server.listening) server.close(() => resolve())
      else resolve()
    })
}
export async function usingResource<T>(name: string, p: Project, run: () => Promise<T>) {
  const release = await acquire(name, p)
  try {
    return await run()
  } finally {
    await release()
  }
}
