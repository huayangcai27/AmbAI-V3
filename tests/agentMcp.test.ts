import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { AgentCli } from "../src/main/agentCli"
import { ensure } from "../src/main/files"
import { detect, execute } from "../src/main/tools"

const base = ensure(path.resolve(process.env.AMBAI_TEST_DIR || "out/test/agent-mcp"))
const services = path.resolve("services")
const script = path.join(services, "agent_mcp.py")
const python = detect().python
const installed = fs.existsSync(path.join(os.homedir(), "Desktop/Dev_tools/mdk_agnet_mcp/mdkdebug/server.py"))
const fresh = () => fs.mkdtempSync(path.join(base, "offline-"))
const signal = () => new AbortController().signal
const initialize = [
  {
    jsonrpc: "2.0",
    method: "initialize",
    id: 1,
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "local-test", version: "1" }
    }
  },
  { jsonrpc: "2.0", method: "notifications/initialized" },
  { jsonrpc: "2.0", method: "tools/list", id: 2, params: {} }
]
const call = (id: number, name: string, args: object) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: args }
})
const messages = (rows: object[]) => rows.map((x) => JSON.stringify(x) + "\n").join("")

describe.skipIf(process.platform !== "win32")("离线 mdkdebug 说明", () => {
  afterEach(() => vi.unstubAllEnvs())

  it("用户目录以外的配置、项目同名覆盖和非法命令均不开放", async () => {
    const root = fresh()
    const cli = new AgentCli(root, process.execPath, python, services)
    const name = path.join(ensure(path.join(root, ".codex")), "config.toml")
    fs.writeFileSync(name, '[mcp_servers.mdkdebug]\ncommand = "never-start-this"')
    const catalog = await cli.catalog(root)
    expect(catalog.mcp.find((x) => x.id === "mdkdebug")?.disabled).toBe(true)
    await expect(cli.guide(root, "get_status", signal())).rejects.toThrow(/不可用/)
    fs.writeFileSync(name, '[profiles.alternate.mcp_servers.mdkdebug]\ncommand = "never-start-this"')
    await expect(cli.guide(root, "get_status", signal())).rejects.toThrow(/不可用/)
    await expect(cli.guide(path.join(root, "missing"), "get_status", signal())).rejects.toThrow(/不可用/)
    await expect(cli.guide(root, "../private", signal())).rejects.toThrow(/工具名/)
    await expect(cli.guide(root, "x".repeat(65), signal())).rejects.toThrow(/工具名/)
    await expect(cli.guide(root, "", AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" })
    fs.writeFileSync(name, '[mcp_servers.mdkdebug]\ncommand = "never-start-this"')
    vi.stubEnv("CODEX_HOME", path.dirname(name))
    const alternate = fresh()
    expect((await cli.catalog(alternate)).mcp.find((x) => x.id === "mdkdebug")?.disabled).toBe(true)
    await expect(cli.guide(alternate, "get_status", signal())).rejects.toThrow(/不可用/)
    await expect(
      cli.run({
        root,
        prompt: "测试",
        choice: { model: "", effort: "" },
        signal: signal(),
        mcp: ["mdkdebug"],
        log: vi.fn()
      })
    ).rejects.toThrow(/MCP/)
  }, 20000)

  it("入口内容未通过哈希校验时不运行原服务、不读入工具说明", async () => {
    const home = fresh()
    const root = fresh()
    const codex = ensure(path.join(home, ".codex"))
    const setup = ensure(path.join(home, "Desktop/Dev_tools/mdk_agnet_mcp"))
    const entry = path.join(setup, "run_server.py")
    fs.writeFileSync(entry, 'raise RuntimeError("never import me")')
    fs.writeFileSync(
      path.join(codex, "config.toml"),
      [
        "[mcp_servers.mdkdebug]",
        "command=" + JSON.stringify(path.join(home, "Desktop/Dev_tools/mdkdebug-env/Scripts/python.exe")),
        "cwd=" + JSON.stringify(setup),
        "args=" +
          JSON.stringify([
            "-X",
            "utf8",
            entry,
            "--host",
            "127.0.0.1",
            "--port",
            "4823",
            "--uv4-path",
            "UV4.exe"
          ])
      ].join("\n")
    )
    const result = await execute(python, ["-I", "-B", "-X", "utf8", script, root], services, {
      input: messages(initialize),
      timeout: 5000,
      env: { SystemRoot: process.env.SystemRoot, USERPROFILE: home, CODEX_HOME: codex }
    })
    expect(result).toEqual({ code: 3, text: "", err: "" })
  }, 10000)

  it.skipIf(!installed)(
    "真实用户配置经 stdio 握手后仅开放静态清单和原文",
    async () => {
      const root = fresh()
      const cli = new AgentCli(root, process.execPath, python, services)
      const service = (await cli.catalog(root)).mcp.find((x) => x.id === "mdkdebug")
      expect(service).toMatchObject({ name: "mdkdebug · 离线说明", disabled: false })
      const list = await cli.guide(root, "", signal())
      expect(list).toContain("共 133 项")
      expect(list).toContain("get_status")
      expect(list.length).toBeLessThan(16000)
      const text = await cli.guide(root, "get_status", signal())
      expect(text).toContain("仅查静态资料")
      expect(text).toContain("mdkdebug/server.py:3395")
      expect(text).not.toContain(os.homedir())
      await expect(cli.guide(root, "toolset", signal())).rejects.toThrow(/未收录/)
    },
    20000
  )

  it.skipIf(!installed)(
    "协议只允许固定 topic 和工具名，拒绝执行、额外参数及任意路径",
    async () => {
      const input = messages([
        ...initialize,
        call(3, "get_status", {}),
        call(4, "mdk_guide", { topic: "", name: "" }),
        call(5, "mdk_guide", { topic: "tool", name: "get_status", path: "outside" }),
        call(6, "mdk_guide", { topic: "tool", name: "../../config" }),
        { jsonrpc: "2.0", id: 7, method: "resources/read", params: { uri: "file:///outside" } },
        call(8, "mdk_guide", { topic: "tool", name: "mdk_guide" })
      ])
      // 实际握手期间，若尝试创建子进程或套接字，立即让测试失败。
      const wrapper = [
        "import runpy,sys",
        "def audit(name,args):",
        "    if name.startswith(('socket.','subprocess.','os.spawn','os.system')): raise RuntimeError(name)",
        "sys.addaudithook(audit)",
        "sys.argv=sys.argv[1:]",
        "runpy.run_path(sys.argv[0],run_name='__main__')"
      ].join("\n")
      const result = await execute(
        python,
        ["-I", "-B", "-X", "utf8", "-c", wrapper, script, fresh()],
        services,
        {
          input,
          timeout: 10000,
          env: { SystemRoot: process.env.SystemRoot, USERPROFILE: os.homedir() }
        }
      )
      expect(result.code).toBe(0)
      expect(result.err).toBe("")
      const rows = result.text
        .trim()
        .split(/\r?\n/)
        .map((x) => JSON.parse(x))
      expect(rows[1].result.tools).toHaveLength(1)
      expect(rows[1].result.tools[0].name).toBe("mdk_guide")
      expect(rows.slice(2, 7).map((x) => x.error?.code)).toEqual([-32602, -32602, -32602, -32602, -32601])
      expect(rows[7].result.isError).toBe(false)
      expect(rows[7].result.content[0].text).toContain("mdkdebug/server.py:10038")
    },
    15000
  )
})
