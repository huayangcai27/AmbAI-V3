import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { stopChild } from "./tools"

const protocol = "2025-06-18"
const unavailable = "本机 mdkdebug 离线说明不可用，请核对用户配置、资料版本和项目同名配置。"

/** 一次握手只查一个说明。省略 name 时只检查工具清单，传空字符串时返回静态资料目录。 */
export async function mdkGuide(
  python: string,
  services: string | undefined,
  project: string,
  name?: string,
  signal?: AbortSignal
): Promise<string> {
  signal?.throwIfAborted()
  if (name !== undefined && (typeof name !== "string" || !/^[A-Za-z0-9_]{0,64}$/.test(name)))
    throw Error("请输入工具名，例如 /mdk_guide get_status。")
  const home = path.join(os.homedir(), ".codex")
  if (
    !services ||
    !path.isAbsolute(services) ||
    !path.isAbsolute(python) ||
    !/^[a-z]:[\\/]/i.test(project) ||
    (process.env.CODEX_HOME && path.relative(home, process.env.CODEX_HOME))
  )
    throw Error(unavailable)
  const script = path.join(services, "agent_mcp.py")
  if (
    !fs.lstatSync(script, { throwIfNoEntry: false })?.isFile() ||
    path.relative(script, fs.realpathSync.native(script))
  )
    throw Error(unavailable)

  // 程序和参数来自应用自身。绝不启动 MCP 配置中的 command，也不传递其 env 或用户凭据。
  const env: NodeJS.ProcessEnv = { USERPROFILE: os.homedir(), CODEX_HOME: home }
  for (const key of ["SystemRoot", "WINDIR", "LOCALAPPDATA", "APPDATA", "TEMP", "TMP"]) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return new Promise((resolve, reject) => {
    const proc = spawn(python, ["-I", "-B", "-X", "utf8", script, project], {
      cwd: services,
      shell: false,
      windowsHide: true,
      stdio: "pipe",
      env
    })
    let done = false,
      expected = 1,
      buffer = "",
      answer: string | undefined
    function finish(error?: unknown) {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener("abort", cancel)
      if (error || answer === undefined) {
        stopChild(proc)
        reject(error || Error(unavailable))
      } else resolve(answer)
    }
    const cancel = () => finish(signal?.reason || Error("查询已取消"))
    const fail = () => finish(Error(unavailable))
    const timer = setTimeout(() => finish(Error("本机离线说明查询超时。")), 10000)
    signal?.addEventListener("abort", cancel, { once: true })
    function send(method: string, params: object, id?: number) {
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params, id }) + "\n")
    }
    function accept(line: string) {
      const msg = JSON.parse(line)
      if (msg?.jsonrpc !== "2.0" || msg.id !== expected || !msg.result || msg.error || answer !== undefined)
        return fail()
      const result = msg.result
      if (expected === 1) {
        if (
          result.protocolVersion !== protocol ||
          result.serverInfo?.name !== "ambai-mdk-guide" ||
          !result.capabilities?.tools
        )
          return fail()
        send("notifications/initialized", {})
        send("tools/list", {}, ++expected)
      } else if (expected === 2) {
        const tool = result.tools?.[0]
        if (
          result.tools?.length !== 1 ||
          tool?.name !== "mdk_guide" ||
          tool.annotations?.readOnlyHint !== true ||
          tool.annotations?.openWorldHint !== false ||
          tool.inputSchema?.additionalProperties !== false
        )
          return fail()
        if (name !== undefined) {
          send("tools/call", { name: "mdk_guide", arguments: { topic: "tool", name } }, ++expected)
        } else {
          answer = ""
          proc.stdin.end()
        }
      } else {
        if (result.isError === true) return finish(Error("未收录此工具，请输入 /mdk_guide 查看清单。"))
        const item = result.content?.[0]
        if (
          result.isError !== false ||
          result.content?.length !== 1 ||
          item?.type !== "text" ||
          typeof item.text !== "string" ||
          !item.text ||
          item.text.length > 16000
        )
          return fail()
        answer = item.text
        proc.stdin.end()
      }
    }
    proc.stdout.setEncoding("utf8").on("data", (data: string) => {
      buffer += data
      if (buffer.length > 65536) return fail()
      const lines = buffer.split("\n")
      buffer = lines.pop()!
      try {
        for (const line of lines) if (!done) accept(line)
      } catch {
        fail()
      }
    })
    proc.stderr.resume()
    proc.on("error", fail)
    proc.stdin.on("error", fail)
    proc.on("close", (code) => (code === 0 && !buffer ? finish() : fail()))
    send(
      "initialize",
      { protocolVersion: protocol, capabilities: {}, clientInfo: { name: "AmbAI", version: "1" } },
      1
    )
  })
}
