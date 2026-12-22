import { zstdCompressSync } from "node:zlib"
import http from "node:http"
import https from "node:https"
import type { Account } from "../src/shared/account"
import fs from "node:fs"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { Learning } from "../src/main/learning"
import type { Store } from "../src/main/store"
import { AgentCli, gatewayFailure } from "../src/main/agentCli"
import * as tools from "../src/main/tools"
import { ensure } from "../src/main/files"
import { buildFakeCli, fakeRequest, writeFakeReply } from "./agentCli-fixture.mjs"

const out = ensure(path.resolve(process.env.AMBAI_TEST_DIR || "out/test/agent-cli"))
it("网关故障保留状态和固定分类，不回显响应正文", () => {
  expect(gatewayFailure(400, "model does not support image inputs")).toContain("未接受图片")
  expect(gatewayFailure(503, "no available channel for model synthetic-private")).toMatch(/503.*渠道/)
  expect(gatewayFailure(400, "reasoning.effort synthetic-private")).toContain("思考")
  expect(gatewayFailure(502, "synthetic-private")).not.toContain("synthetic-private")
})
const options = () => ({
  prompt: "只读检查",
  choice: { model: "", effort: "" },
  signal: new AbortController().signal,
  log: vi.fn()
})
let compiled: string, home: string, exe: string, root: string, data: string, cli: AgentCli

describe.skipIf(process.platform !== "win32")("本机 Codex 只读适配", () => {
  beforeAll(() => {
    compiled = buildFakeCli(out)
  }, 30000)
  beforeEach(() => {
    const folder = fs.mkdtempSync(path.join(out, "fake-codex-"))
    exe = path.join(folder, "codex.exe")
    fs.copyFileSync(compiled, exe)
    home = ensure(path.join(folder, "home"))
    data = ensure(path.join(folder, "本机数据"))
    root = ensure(path.join(folder, "APP"))
    vi.stubEnv("CODEX_HOME", home)
    cli = new AgentCli(data, exe)
  })
  afterEach(() => vi.unstubAllEnvs())

  const sample: Account = {
    userId: 123,
    name: "测试",
    quota: "1",
    tokens: [{ id: 7, name: "专用" }],
    tokenId: 7,
    models: ["other-model", "demo-codex"]
  }
  it("仅使用账号中的模型，未登录、无令牌、没有模型和内置程序时禁止发送", async () => {
    fs.writeFileSync(
      path.join(home, "models_cache.json"),
      JSON.stringify({
        models: [
          { slug: "unrelated", visibility: "list" },
          { slug: "demo-codex", visibility: "list", supported_reasoning_levels: ["high"] }
        ]
      })
    )
    fs.writeFileSync(path.join(home, "config.toml"), 'model_provider="private"\nmodel="unrelated"')
    let account: Account | undefined
    let key = ""
    const auth = () => ({ account, key })
    const service = new AgentCli(data, exe, undefined, path.resolve("services"), auth)
    await expect(service.run(options())).rejects.toThrow(/登录/)
    account = sample
    await expect(service.run(options())).rejects.toThrow(/令牌/)
    key = "fake-secret"
    account = { ...sample, models: [] }
    await expect(service.run(options())).rejects.toThrow(/模型/)
    account = sample
    await expect(
      new AgentCli(data, exe, undefined, path.join(data, "services"), auth).run(options())
    ).rejects.toThrow(/内置/)
    const catalog = await service.catalog()
    expect(catalog.models).toEqual([
      { id: "other-model", efforts: [] },
      { id: "demo-codex", efforts: [] }
    ])
    expect(catalog.defaultModel).toBe("demo-codex")
    await expect(service.run({ ...options(), choice: { model: "unrelated", effort: "" } })).rejects.toThrow(
      /可用列表/
    )
    expect(JSON.stringify(catalog)).not.toContain(key)
    expect(fakeRequest(exe, 1)).toBeUndefined()
  }, 25000)

  it("真实内置 CLI 使用每轮口令、隔离配置与公司或外网 Responses 流，拒绝重定向", async () => {
    const key = "sk-synthetic-internal-key"
    const body = "仅本轮测试"
    // 四位十六进制容易与 CLI 自动生成的会话 ID 重合。
    const privateMarker = "AMBAI_PRIVATE_INSTRUCTION_c8a7"
    fs.writeFileSync(path.join(home, "AGENTS.md"), "不得进入请求的原始指令 " + privateMarker)
    const received: { auth?: string; body: string }[] = []
    const requests: string[] = []
    let redirect = false
    let unavailable = false
    let reply = '{"answer":"LOCAL_OK"}'
    const server = http.createServer(async (req, res) => {
      let content = ""
      req.setEncoding("utf8")
      for await (const chunk of req) content += chunk
      received.push({ auth: req.headers.authorization, body: content })
      if(unavailable){
        res.writeHead(500,{"Content-Type":"application/json"})
        res.end(JSON.stringify({error:{message:"do_request_failed synthetic-private"}}))
        return
      }
      if (redirect) {
        res.writeHead(307, { location: "http://127.0.0.1:1/unexpected" })
        res.end()
        return
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" })
      const message = {
        type: "message",
        id: "msg_fixture",
        role: "assistant",
        content: [{ type: "output_text", text: reply }],
        status: "completed"
      }
      for (const data of [
        { type: "response.created", response: { id: "resp_fixture", status: "in_progress" } },
        { type: "response.reasoning_summary_text.delta", output_index: 0, summary_index: 0, item_id:"rs_fixture", delta: "公开摘要" },
        { type: "response.output_item.done", output_index: 0, item: message },
        {
          type: "response.completed",
          response: { id: "resp_fixture", status: "completed", output: [message],
            usage: {input_tokens:23,output_tokens:7,total_tokens:30,input_tokens_details:{cached_tokens:4},output_tokens_details:{reasoning_tokens:0}} }
        }
      ])
        res.write("event: " + data.type + "\ndata: " + JSON.stringify(data) + "\n\n")
      res.end()
    })
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
    const address = server.address()
    if (!address || typeof address === "string") throw Error()
    const direct = http.request
    // 两个传输层均替换到回环地址，避免触发实际登录、DNS 或外部请求。
    const local = (url: string, opts: http.RequestOptions, cb: (r: http.IncomingMessage) => void) => {
      requests.push(String(url))
      return direct(
        "http://127.0.0.1:" + address.port + "/v1/responses",
        { method: opts.method, headers: opts.headers, signal: opts.signal },
        cb
      )
    }
    const internal = vi.spyOn(http, "request").mockImplementation(local as typeof http.request)
    const external = vi.spyOn(https, "request").mockImplementation(local as typeof https.request)
    const run = vi.spyOn(tools, "execute")
    try {
      let account = sample
      const cli = new AgentCli(data, exe, undefined, path.resolve("services"), () => ({ account, key }))
      const req = {
        ...options(),
        prompt: body,
        progress: vi.fn(),
        schema: {
          type: "object",
          properties: { answer: { type: "string" } },
          required: ["answer"],
          additionalProperties: false
        }
      }
      const envs: string[] = []
      for (const mode of [false, true]) {
        if (mode) account = { ...sample, external: true, baseUrl: "https://example.org/api/v1/" }
        req.progress.mockClear()
        expect(await cli.run(req)).toBe('{"answer":"LOCAL_OK"}')
        expect(req.progress).toHaveBeenCalledWith({phase:"thinking",summary:"公开摘要"})
        const [program, args, cwd, opts] = run.mock.calls.at(-1)!
        expect(program).toBe(tools.bundledCodex(process.cwd()))
        expect(opts?.env?.CODEX_HOME).toBe(path.join(cwd, "profile"))
        expect(opts?.env?.HTTP_PROXY).toBeUndefined()
        expect(opts?.env?.AMBAI_TURN).toMatch(/^[a-f0-9]{64}$/)
        envs.push(opts!.env!.AMBAI_TURN!)
        expect(JSON.stringify([args, opts, req.log.mock.calls])).not.toContain(key)
        expect(fs.existsSync(cwd)).toBe(false)
        const latest = received.at(-1)!
        expect(latest.auth).toBe("Bearer " + key)
        expect(latest.body).toContain(body)
        expect(latest.body).not.toContain(privateMarker)
        expect(JSON.parse(latest.body).model).toBe(mode ? "other-model" : "demo-codex")
      }
      expect(new Set(envs).size).toBe(2)
      const officeUrl = "http://192.168.46.26:3000/v1/responses"
      const externalUrl = "https://example.org/api/v1/responses"
      expect(requests).toEqual([officeUrl, externalUrl])
      // 仅让真实内置 CLI 请求回环替身，学习材料与普通会话及公司路由分开。
      const saved=new Map<string,unknown>()
      const store={get:(k:string,f:unknown)=>saved.get(k)??f,set:(k:string,v:unknown)=>saved.set(k,v)} as unknown as Store
      const learning=new Learning(store,()=>account,(model,prompt,signal,usage)=>cli.run({
        ...options(),choice:{model,effort:""},prompt,signal,usage
      }),()=>false)
      const plan={enabled:true,start:"23:00",end:"05:00",model:account.models[0],material:"隔离学习验证",
        daily:1,monthly:2,dailyCents:40,monthlyCents:60,estimateCents:10}
      await learning.command({action:"save",plan})
      await learning.tick(new Date(2026,11,18,23,10))
      const study=await learning.command({action:"read"})
      expect(requests.slice(2)).toEqual([externalUrl])
      expect(received.at(-1)?.body).toContain(plan.material)
      expect(received.at(-1)?.body).not.toContain(body)
      expect(study.result).toContain("LOCAL_OK")
      expect(study.usage).toMatchObject({reported:1,input:23,output:7,cached:4})
      expect(study.reserved).toEqual({"2026-12-18":10})
      await learning.stop()
      // 来自真实截图编辑器的合成箭头和不透明遮挡，只发往上面的本机回环服务。
      const marked = path.join(ensure(path.join(data,"attachments")),"marked.png")
      fs.copyFileSync(path.resolve("tests/support/qa48-marked.png"),marked)
      expect(await cli.run({...req,images:[marked]})).toBe('{"answer":"LOCAL_OK"}')
      const parts = JSON.parse(received.at(-1)!.body).input.flatMap((r:{content?:unknown})=>r.content ?? [])
        .filter((c:{type?:string})=>c.type==="input_image")
      expect(parts).toHaveLength(1)
      const png = Buffer.from(parts[0].image_url.split(",")[1],"base64")
      expect(png.equals(fs.readFileSync(marked))).toBe(true)
      const sent = received.length
      const current = account
      account = {...current, imageInputs:{[current.models[0]]:false}}
      await expect(cli.run({...req,images:[marked]})).rejects.toThrow("不支持图片输入")
      expect(received).toHaveLength(sent)
      account = current
      const model = "deepseek-flash"
      const levels = ["none", "low", "high", "max"]
      for (const external of [false, true]) {
        if (external) {
          fs.writeFileSync(
            path.join(home, "models_cache.json"),
            JSON.stringify({ models: [{ slug: model, visibility: "list", supported_reasoning_levels: ["medium"] }] })
          )
        }
        account = {
          ...sample,
          external,
          baseUrl: external ? "https://example.org/api/v1/" : undefined,
          models: [model, "deepseek/deepseek-v4-pro", "gpt-6.2-sol", "deepseek-flash-custom"]
        }
        const catalog = await cli.catalog()
        expect(catalog.models.map((m) => m.efforts)).toEqual([
          levels, levels, ["low", "medium", "high", "xhigh", "max", "ultra"], []
        ])
        await expect(cli.run({ ...req, choice: { model, effort: "medium" } })).rejects.toThrow(/深度/)
        for (const effort of ["", ...levels]) {
          expect(await cli.run({ ...req, choice: { model, effort } })).toBe('{"answer":"LOCAL_OK"}')
          expect(requests.at(-1)).toBe(external ? externalUrl : officeUrl)
          const payload = JSON.parse(received.at(-1)!.body)
          expect(payload.model).toBe(model)
          expect(payload.reasoning?.effort).toBe(effort || undefined)
        }
        // 内网和自定义 API 都用真实内置 CLI 走本地回环，普通追问无结构约束、无重发。
        const before = requests.length
        reply = "建议先核对范围。"
        expect(await cli.run({ ...options(), prompt: "你推荐呢", choice: { model, effort: "" } })).toBe(reply)
        expect(requests.slice(before)).toEqual([external ? externalUrl : officeUrl])
        expect(JSON.parse(received.at(-1)!.body).text?.format?.type).not.toBe("json_schema")
        reply = '{"answer":"LOCAL_OK"}'
      }
      unavailable=true
      const calls=requests.length
      await expect(cli.run(req)).rejects.toThrow(/^模型网关 HTTP 500 · 上游请求失败（do_request_failed）。请核查该模型的网关渠道，或手动选择其他模型。（模型 [\w.-]+）$/)
      expect(requests.length).toBe(calls+1)
      unavailable=false
      redirect = true
      const beforeRedirect = requests.length
      await expect(cli.run(req)).rejects.toThrow()
      expect(requests.slice(beforeRedirect)).toEqual([externalUrl])
      expect(fakeRequest(exe, 1)).toBeUndefined()
    } finally {
      run.mockRestore()
      internal.mockRestore()
      external.mockRestore()
      server.close()
      server.closeAllConnections()
    }
  }, 90000)

  it("临时代理只接受本轮凭据、路径与模型，支持 zstd，取消会终止等待中的上游", async () => {
    let key = "test-secret"
    const controller = new AbortController()
    const cli = new AgentCli(data, exe, undefined, path.resolve("services"), () => ({ account: sample, key }))
    const direct = http.request
    const server = http.createServer(async (req, res) => {
      let content = ""
      for await (const chunk of req) content += chunk
      if (content === JSON.stringify({ model: "demo-codex", stream: true })) {
        res.writeHead(200, { "Content-Type": "text/event-stream" })
        res.write("data: test\n\n")
      } else res.end("wrong body")
    })
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
    const address = server.address()
    if (!address || typeof address === "string") throw Error()
    const local = vi
      .spyOn(http, "request")
      .mockImplementation(((_url: string, opts: http.RequestOptions, cb: (r: http.IncomingMessage) => void) =>
        direct(
          "http://127.0.0.1:" + address.port + "/v1/responses",
          { method: opts.method, headers: opts.headers, signal: opts.signal },
          cb
        )) as typeof http.request)
    let checked = false
    const run = vi.spyOn(tools, "execute").mockImplementation(async (_exe, args, _cwd, opts) => {
      const url = args.join(" ").match(/base_url="([^"]+)"/)![1]
      const secret = opts?.env?.AMBAI_TURN
      const request = (route = "/responses", model = "demo-codex", auth = secret) =>
        fetch(url + route, {
          method: "POST",
          headers: { authorization: "Bearer " + auth, "content-encoding": "zstd" },
          body: new Uint8Array(zstdCompressSync(Buffer.from(JSON.stringify({ model, stream: true }))))
        })
      expect((await request("/models")).status).toBe(403)
      expect((await request("/responses", "other-model")).status).toBe(403)
      expect((await request("/responses", "demo-codex", "other")).status).toBe(403)
      key = "replaced"
      expect((await request()).status).toBe(403)
      key = "test-secret"
      expect(local).not.toHaveBeenCalled()
      const response = await request()
      const stream = response.body!.getReader()
      expect(new TextDecoder().decode((await stream.read()).value)).toBe("data: test\n\n")
      controller.abort()
      await expect(stream.read()).rejects.toThrow()
      checked = !!local.mock.calls[0][1]?.signal?.aborted
      return { code: 1, text: "", err: "" }
    })
    try {
      await expect(cli.run({ ...options(), signal: controller.signal })).rejects.toMatchObject({
        name: "AbortError"
      })
      expect(checked).toBe(true)
    } finally {
      run.mockRestore()
      local.mockRestore()
      server.close()
      server.closeAllConnections()
    }
  }, 15000)

  it("不依赖缓存使用默认选项，正文走 stdin，输出结构和临时目录隔离", async () => {
    const schema = {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
      additionalProperties: false
    }
    const image = path.join(ensure(path.join(data, "attachments")), "sample.png")
    fs.writeFileSync(image, "synthetic")
    writeFakeReply(exe, 1, { text: "独立回复" })
    writeFakeReply(exe, 2, "第二次")
    vi.stubEnv("CODEX_THREAD_ID", "unrelated-thread")
    const req = { ...options(), root, schema, images: [image] }
    expect(await cli.run(req)).toBe('{"text":"独立回复"}')
    const record = fakeRequest(exe, 1)!
    expect(record.args).toEqual(
      expect.arrayContaining([
        "--ephemeral",
        "--sandbox",
        "read-only",
        "--ignore-user-config",
        "--strict-config",
        "shell_tool",
        "hooks",
        "unified_exec",
        "plugins",
        "memories",
        "view_image",
        "mcp_servers={}",
        "web_search='disabled'",
        "project_doc_max_bytes=0",
        "skills.include_instructions=false",
        "--image",
        "image-1.png"
      ])
    )
    expect(record.args.join(" ")).not.toContain(data)
    expect(fs.readFileSync(image, "utf8")).toBe("synthetic")
    expect(record.args.join(" ")).not.toContain(req.prompt)
    expect(record.args).not.toContain("--model")
    expect(record.input).toBe(req.prompt)
    expect(record.inheritedThread).toBe(false)
    expect(JSON.parse(record.schema!)).toEqual(schema)
    expect(fs.existsSync(record.cwd)).toBe(false)
    expect(record.cwd).not.toContain(root)
    expect(await cli.run(options())).toBe("第二次")
    expect(fakeRequest(exe, 2)?.cwd).not.toBe(record.cwd)
  }, 20000)

  it("仅显示本地公开模型，配置保留默认值，技能变更后旧授权失效，MCP 不暴露秘密", async () => {
    fs.writeFileSync(
      path.join(home, "models_cache.json"),
      JSON.stringify({
        models: [
          {
            slug: "demo",
            visibility: "list",
            supported_reasoning_levels: [{ effort: "high" }, { effort: "low" }]
          },
          { slug: "hidden", visibility: "hide" },
          { slug: "unavailable", visibility: "list", supported_in_api: false }
        ]
      })
    )
    fs.writeFileSync(
      path.join(home, "config.toml"),
      [
        'model = "demo"',
        'model_reasoning_effort = "high"',
        "[mcp_servers.reader]",
        'command = "private-command"',
        "[mcp_servers.reader.env]",
        'API_TOKEN = "synthetic-private-value"'
      ].join("\n")
    )
    const skill = path.join(ensure(path.join(root, ".agents/skills/local")), "SKILL.md")
    fs.writeFileSync(skill, "---\nname: local\ndescription: 项目内说明\n---\n仅供本轮使用")
    fs.writeFileSync(path.join(ensure(path.join(home, "skills/unused")), "SKILL.md"), "不应传播此段内容")
    const catalog = await cli.catalog(root)
    expect(catalog.available).toBe(true)
    expect(catalog.defaultModel).toBe("demo")
    expect(catalog.defaultEffort).toBe("high")
    expect(catalog.models).toEqual([{ id: "demo", efforts: ["high", "low"] }])
    expect(catalog.mcp).toMatchObject([{ id: "reader", disabled: true }])
    expect(JSON.stringify(catalog)).not.toMatch(/synthetic-private|private-command|仅供本轮使用|不应传播/)
    const id = catalog.skills.find((item) => item.name === "local")!.id
    const request = { ...options(), prompt: "$unused 不触发本机技能", root, skills: [id] }
    await expect(cli.run({ ...request, mcp: ["reader"] })).rejects.toThrow(/MCP/)
    await expect(cli.run({ ...request, choice: { model: "hidden", effort: "" } })).rejects.toThrow(/模型/)
    await expect(cli.run({ ...request, choice: { model: "demo", effort: "max" } })).rejects.toThrow(/深度/)
    await expect(cli.run({ ...request, root: undefined })).rejects.toThrow(/技能/)
    writeFakeReply(exe, 1, "答复")
    expect(await cli.run(request)).toBe("答复")
    const record = fakeRequest(exe, 1)!
    expect(record.args).toEqual(expect.arrayContaining(["--model", "demo", 'model_reasoning_effort="high"']))
    expect(record.input).toContain("仅供本轮使用")
    expect(record.input).not.toMatch(/不应传播|\$unused|private-command|synthetic-private/)
    expect(record.input).toContain("\\u0024unused")
    fs.appendFileSync(skill, "\n内容已改变")
    await expect(cli.run(request)).rejects.toThrow(/技能/)
    expect(fakeRequest(exe, 2)).toBeUndefined()
  }, 30000)

  it("拒绝越界图片、自定义服务、破损配置和失效的手选程序", async () => {
    const outside = path.join(root, "outside.png")
    fs.writeFileSync(outside, "synthetic")
    await expect(cli.run({ ...options(), images: [outside] })).rejects.toThrow(/图片/)
    expect((await new AgentCli(data, path.join(root, "missing.exe")).catalog()).available).toBe(false)
    const config = path.join(home, "config.toml")
    fs.writeFileSync(config, 'model_provider="custom"')
    await expect(cli.run(options())).rejects.toThrow(/自定义/)
    fs.writeFileSync(config, "[")
    await expect(cli.run(options())).rejects.toThrow(/配置/)
    expect(fakeRequest(exe, 1)).toBeUndefined()
  }, 15000)

  it("输出破损、登录失败不带回 stderr 和账号信息", async () => {
    const req = options()
    writeFakeReply(exe, 1, "not-json")
    await expect(cli.run({ ...req, schema: { type: "object" } })).rejects.toThrow(/结构化/)
    writeFakeReply(exe, 2, "", { error: "401 Not logged in; fake-sensitive-value" })
    await expect(cli.run(req)).rejects.toThrow(/^模型服务授权失效，请核对账号和令牌。$/)
    writeFakeReply(exe, 3, "   ")
    await expect(cli.run(req)).rejects.toThrow(/未返回回答/)
    expect(fakeRequest(exe, 4)).toBeUndefined()
    expect(JSON.stringify(req.log.mock.calls)).not.toContain("fake-sensitive-value")
  }, 20000)

  it("取消只终止指定调用，临时请求和并发结果彼此独立", async () => {
    const controller = new AbortController()
    writeFakeReply(exe, 1, "已过时", { delay: 30000 })
    writeFakeReply(exe, 2, "另一个任务")
    const first = cli.run({ ...options(), signal: controller.signal, prompt: "先分析 A" })
    for (let i = 0; !fakeRequest(exe, 1) && i < 200; i++) await delay(30)
    expect(fakeRequest(exe, 1)?.input).toBe("先分析 A")
    const second = cli.run({ ...options(), prompt: "分析 B" })
    controller.abort()
    await expect(first).rejects.toMatchObject({ name: "AbortError" })
    expect(await second).toBe("另一个任务")
    expect(fakeRequest(exe, 2)?.input).toBe("分析 B")
    await expect(cli.run({ ...options(), signal: controller.signal })).rejects.toMatchObject({
      name: "AbortError"
    })
    expect(fakeRequest(exe, 3)).toBeUndefined()
  }, 20000)
})
