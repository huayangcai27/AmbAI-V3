// 独立的假 CLI。测试进程只在专属临时目录保存请求，不调用外部模型。
import fs from "node:fs"
import path from "node:path"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { setTimeout as sleep } from "node:timers/promises"

export function buildFakeCli(dir) {
  fs.mkdirSync(dir, { recursive: true })
  const cwd = fs.mkdtempSync(path.resolve(dir, "fake-codex-"))
  const exe = path.join(cwd, "codex.exe")
  const csc = path.join(process.env.SystemRoot || "C:\\Windows", "Microsoft.NET/Framework/v4.0.30319/csc.exe")
  execFileSync(
    csc,
    [
      "/nologo",
      "/target:exe",
      "/out:" + exe,
      "/r:System.Web.Extensions.dll",
      fileURLToPath(new URL("./agentCli.fake.cs", import.meta.url))
    ],
    { cwd, windowsHide: true }
  )
  return exe
}
function fixture(exe, n, suffix) {
  if (!Number.isSafeInteger(n) || n < 1 || !path.basename(path.dirname(exe)).startsWith("fake-codex-"))
    throw Error("无效的假 CLI 请求")
  return path.join(path.dirname(exe), n + "." + suffix + ".json")
}
export function writeFakeReply(exe, n, response, { delay = 0, error = "" } = {}) {
  const output = typeof response === "string" ? response : JSON.stringify(response)
  const file = fixture(exe, n, "reply")
  fs.writeFileSync(file + ".tmp", JSON.stringify({ output, delay, error }), { flag: "wx" })
  fs.renameSync(file + ".tmp", file)
}
export function fakeRequest(exe, n) {
  const file = fixture(exe, n, "request")
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : undefined
}

// 接待和后台任务各自异步请求模型。预置回复时记住这一轮的序号，断言时再等对应请求。
export function fakeConversation(exe) {
  let count = 0
  function reply(response, options) {
    const n = ++count
    writeFakeReply(exe, n, response, options)
    return async () => {
      for (let i = 0; i < 250; i++) {
        const request = fakeRequest(exe, n)
        if (request) return request.input
        await sleep(60)
      }
      throw Error("等待模型请求超时，序号 " + n)
    }
  }
  function decision(mode, title, { answer = "", topic = 0 } = {}) {
    const read = reply({ mode, topic, corrects: 0, title, answer })
    return async () => {
      const input = await read()
      if (!input.includes("接待决策")) throw Error("预期收到接待决策请求")
      // 带有 $ 的工程材料会由 AgentCli 额外包一层 prompt/skills。
      const payload = JSON.parse(input.trim().split("\n").at(-1))
      return payload.prompt ? JSON.parse(payload.prompt.trim().split("\n").at(-1)) : payload
    }
  }
  return { reply, decision }
}
