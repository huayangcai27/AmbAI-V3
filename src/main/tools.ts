import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import iconv from "iconv-lite"
import { decodeBytes } from "./files"
import { keilView } from "../shared/keil"
import type { Tools } from "../shared/types"

const home = os.homedir()
function list(dir: string) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => path.join(dir, d.name))
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
  } catch {
    return []
  }
}
function find(exe: string, folders: string[] = []) {
  const env = (process.env.PATH || "")
    .split(path.delimiter)
    .filter((p) => path.isAbsolute(p) && !p.endsWith("WindowsApps"))
  return [...folders, ...env].map((p) => path.join(p, exe)).find((p) => fs.existsSync(p)) || ""
}
export function bundledCodex(base: string) {
  return path.join(base, "runtime", "tools", "codex", "bin", "codex.exe")
}
export function detect(base?: string): Tools {
  const python = path.join(home, ".cache/codex-runtimes/codex-primary-runtime/dependencies/python")
  return {
    python: find("python.exe", [...(base ? [path.join(base, "runtime/interpreter")] : []),
      python, ...list(path.join(home, "AppData/Local/Programs/Python"))]),
    uv4: find("UV4.exe", ["C:\\Keil_v5\\UV4", "C:\\Keil\\UV4"]),
    svn: find("svn.exe", ["C:\\Program Files\\TortoiseSVN\\bin"]),
    codex: base && fs.statSync(bundledCodex(base), { throwIfNoEntry: false })?.isFile()
      ? bundledCodex(base)
      : find("codex.exe")
  }
}
export function needed(p: string, tool: string) {
  if (!p || !path.isAbsolute(p) || !fs.existsSync(p))
    throw Error("未找到 " + tool + "，请在“工具 → 工具路径”中配置")
  return p
}
export function decodeLog(buf: Buffer) {
  try {
    return decodeBytes(buf).text
  } catch {
    return iconv.decode(buf, "cp936")
  }
}
export function stopChild(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === "win32") {
    const proc = spawn(
      path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"),
      ["/PID", String(child.pid), "/T", "/F"],
      { windowsHide: true, stdio: "ignore" }
    )
    proc.on("error", () => child.kill())
  } else child.kill()
}
export function execute(
  exe: string,
  args: string[],
  cwd: string,
  opt: {
    signal?: AbortSignal
    env?: NodeJS.ProcessEnv
    input?: string
    timeout?: number
    limit?: number
    onStderr?: (chunk: Buffer) => void
  } = {}
): Promise<{ code: number; text: string; err: string }> {
  opt.signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const proc = spawn(exe, args, {
      cwd,
      shell: false,
      windowsHide: true,
      env: opt.env || process.env,
      stdio: ["pipe", "pipe", "pipe"]
    })
    const stdout: Buffer[] = [],
      stderr: Buffer[] = []
    let size = 0,
      reason = ""
    const cancel = () => {
      if (!reason) {
        reason = "操作已取消"
        stopChild(proc)
      }
    }
    const timer = setTimeout(() => {
      if (!reason) {
        reason = "任务超时"
        stopChild(proc)
      }
    }, opt.timeout ?? 180000)
    const done = () => {
      clearTimeout(timer)
      opt.signal?.removeEventListener("abort", cancel)
    }
    const collect = (out: Buffer[]) => (b: Buffer) => {
      size += b.length
      if (size <= (opt.limit ?? 24 * 1024 * 1024)) out.push(b)
      else if (!reason) {
        reason = "输出过大，任务已停止"
        stopChild(proc)
      }
    }
    opt.signal?.addEventListener("abort", cancel, { once: true })
    proc.stdout.on("data", collect(stdout))
    proc.stderr.on("data", collect(stderr))
    if (opt.onStderr) proc.stderr.on("data", opt.onStderr)
    proc.stdin.on("error", () => {})
    proc.stdin.end(opt.input || "")
    proc.on("error", (e) => {
      done()
      reject(e)
    })
    proc.on("close", (code) => {
      done()
      if (reason) return reject(Error(reason))
      resolve({
        code: code ?? -1,
        text: decodeLog(Buffer.concat(stdout)),
        err: decodeLog(Buffer.concat(stderr))
      })
    })
  })
}
export class Worker {
  constructor(
    public base: string,
    public tools: Tools
  ) {}
  async run<T>(op: string, args: object, signal?: AbortSignal, progress?: (row: unknown) => void): Promise<T> {
    let rest = ""
    function onStderr(chunk: Buffer) {
      if (!progress) return
      const lines = (rest + chunk.toString("ascii")).split("\n")
      rest = lines.pop() || ""
      for (const line of lines) {
        if (!line.startsWith("CHECK ")) continue
        try {
          progress(JSON.parse(line.slice(6)))
        } catch {
          continue
        }
      }
    }
    const r = await execute(
      needed(this.tools.python, "Python 3.12+"),
      ["-I", "-B", "-X", "utf8", path.join(this.base, "services/worker.py")],
      this.base,
      {
        input: JSON.stringify({ version: 1, op, args: op === "standard" ? {...args, keilOnly:true} : args }),
        signal,
          timeout: op === "productReplay" ? 1000000
            : op === "svnTeam" || op === "library" ? 600000
            : op === "bench" || op === "simulation" ? 650000
            : op === "copyCreate" || op === "productStage" || op === "copyRecover" || op.startsWith("migration") ? 900000
            : op === "copyPreview" || op === "copyVerify" ? 300000
            : 60000,
        onStderr
      }
    )
    if (r.code !== 0) {
      // 已解析的进度帧留在用例表中，异常摘要只带退出码和实际错误信息。
      const detail = r.err
        .split(/\r?\n/)
        .filter((line) => !line.startsWith("CHECK "))
        .join("\n")
        .trim()
      throw Error("Python 服务异常退出（退出码 " + r.code + "）" + (detail ? " · " + detail : ""))
    }
    const reply = JSON.parse(r.text)
    if (reply.version !== 1) throw Error("分析接口版本不匹配")
    if (!reply.ok) throw Error(reply.error)
    return (op === "inspect" ? keilView(reply.value) : reply.value) as T
  }
}
