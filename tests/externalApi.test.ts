import dns from "node:dns"
import https from "node:https"
import { EventEmitter } from "node:events"
import { Readable } from "node:stream"
import { it, expect, afterEach, vi } from "vitest"
import { ExternalApi, externalOptions } from "../src/main/externalApi"

const options = { baseUrl: "https://gateway.example.net", apiKey: "mock-secret" }
function respond(
  status = 200,
  body: unknown = { data: [{ id: "demo" }, { id: "vendor/other:free" }, { id: "demo" }] }
) {
  return vi.spyOn(https, "get").mockImplementation(((
    url: URL,
    opts: https.RequestOptions,
    done: (s: Readable) => void
  ) => {
    const req = new EventEmitter()
    const stream = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { statusCode: status })
    queueMicrotask(() => {
      if (opts.signal?.aborted) req.emit("error", new Error(options.apiKey))
      else done(stream)
    })
    void url
    return req
  }) as unknown as typeof https.get)
}
afterEach(() => {
  vi.restoreAllMocks()
})

it("仅调用用户指定的 HTTPS 地址，返回可选模型，不把密钥放入账号信息", async () => {
  const mock = respond()
  const api = new ExternalApi()
  expect(api.account()).toBeUndefined()
  const result = await api.login({ ...options, model: "vendor/other:free" })
  expect(result.models).toEqual(["vendor/other:free", "demo"])
  expect(result.name).toBe("gateway.example.net")
  expect(result.external).toBe(true)
  expect(JSON.stringify(result)).not.toContain(options.apiKey)
  expect(JSON.stringify(api)).not.toContain(options.apiKey)
  expect(api.key()).toBe(options.apiKey)
  const args = mock.mock.calls[0] as unknown as [URL, https.RequestOptions]
  expect(args[0].href).toBe("https://gateway.example.net/v1/models")
  expect(args[1]).toMatchObject({
    agent: false,
    rejectUnauthorized: true,
    headers: { Authorization: "Bearer " + options.apiKey }
  })
  await api.refresh()
  expect(mock).toHaveBeenCalledTimes(2)
  await api.logout()
  expect(api.key()).toBe("")
  expect(api.account()).toBeUndefined()
  await expect(api.refresh()).rejects.toThrow(/登录/)
})

it("无模型列表允许手填且标注未验证，路径保留服务前缀", async () => {
  const mock = respond(404)
  const api = new ExternalApi()
  await expect(api.login(options)).rejects.toThrow(/手动/)
  const a = await api.login({ ...options, baseUrl: options.baseUrl + "/compatible/api/v3/", model: "demo" })
  expect(a.warning).toContain("尚未验证")
  expect(a.models).toEqual(["demo"])
  expect(String(mock.mock.calls[1][0])).toBe(options.baseUrl + "/compatible/api/v3/models")
})

it("拒绝网络边界之外的 URL 和嵌入式凭据", async () => {
  const mock = respond()
  for (const baseUrl of [
    "http://api.example.org",
    "https://127.1",
    "https://0x7f000001",
    "https://[::ffff:192.168.0.1]",
    "https://[::1]",
    "https://[fc00::2]",
    "https://169.254.169.254",
    "https://192.168.46.26:3000",
    "https://10.0.0.1",
    "https://172.20.1.2",
    "https://localhost",
    "https://intranet.local",
    "https://test:abc@gateway.example.net",
    options.baseUrl + "?query=bad",
    options.baseUrl + "#fragment",
    options.baseUrl + "/mock-secret"
  ]) {
    await expect(new ExternalApi().login({ ...options, baseUrl })).rejects.toThrow()
  }
  expect(mock).not.toHaveBeenCalled()
})

it("实际建连时阻止解析到内网或混合地址的域名", async () => {
  let ans = [{ family: 4, address: "1.1.1.1" }]
  vi.spyOn(dns, "lookup").mockImplementation(((
    _n: string,
    _o: unknown,
    done: (e: null, r: typeof ans) => void
  ) => done(null, ans)) as typeof dns.lookup)
  const lookup = externalOptions(new URL(options.baseUrl)).lookup!
  const cb = vi.fn()
  lookup("gateway.example.net", { all: true }, cb)
  expect(cb).toHaveBeenCalledWith(null, ans)
  ans = [...ans, { family: 4, address: "192.168.0.7" }]
  lookup("gateway.example.net", {}, cb)
  expect(cb).toHaveBeenLastCalledWith(expect.any(Error), "")
})

it.each([401, 403, 302, 500])("HTTP %s 不回显服务错误，不重定向，不降级到手填模型", async (status) => {
  const mock = respond(status, { error: options.apiKey })
  const api = new ExternalApi()
  await expect(api.login({ ...options, model: "demo" })).rejects.toThrow(
    status === 302 ? /重定向/ : status === 500 ? /500/ : /权限/
  )
  expect(mock).toHaveBeenCalledTimes(1)
  expect(api.key()).toBe("")
  expect(api.account()).toBeUndefined()
})

it("失效的密钥在刷新时清除，退出后迟到的结果不能恢复登录", async () => {
  respond()
  const api = new ExternalApi()
  await api.login(options)
  respond(503)
  await expect(api.refresh()).rejects.toThrow(/503/)
  expect(api.account()?.name).toBe("gateway.example.net")
  respond(401)
  await expect(api.refresh()).rejects.toThrow(/权限/)
  expect(api.key()).toBe("")
  respond()
  const login = api.login(options)
  await api.logout()
  await expect(login).rejects.toThrow(/取消/)
  expect(api.account()).toBeUndefined()
})

it("自定义服务返回的模型 ID 不能泄露令牌", async () => {
  respond(200, { data: [{ id: options.apiKey }, { id: "--unsafe" }, { id: "demo" }] })
  expect((await new ExternalApi().login(options)).models).toEqual(["demo"])
})

it("快照只含可恢复设置，重启重新核对服务模型，退出清除快照", async () => {
  respond()
  const api = new ExternalApi()
  await api.login({ ...options, model: "demo" })
  const saved = api.snapshot()
  expect(saved).toEqual({ ...options, baseUrl: options.baseUrl + "/v1", model: "demo" })
  const next = new ExternalApi()
  respond(200, { data: [{ id: "new" }, { id: "demo" }] })
  expect((await next.restore(saved)).models).toEqual(["demo", "new"])
  await next.logout()
  expect(next.snapshot()).toBeUndefined()
})

it("拒绝损坏快照或非公网地址，不发出请求", async () => {
  const mock = respond()
  const api = new ExternalApi()
  for (const item of [
    null,
    {},
    { ...options, apiKey: 5 },
    { ...options, model: "--arg" },
    { ...options, models: ["demo"] },
    { ...options, baseUrl: "https://localhost" }
  ]) {
    await expect(api.restore(item)).rejects.toThrow()
    expect(api.snapshot()).toBeUndefined()
  }
  expect(mock).not.toHaveBeenCalled()
})

it("恢复时临时断网保留快照但不授予调用权限，明确失效则清除", async () => {
  respond(503)
  const api = new ExternalApi()
  await expect(api.restore(options)).rejects.toThrow(/503/)
  expect(api.snapshot()).toMatchObject({ apiKey: options.apiKey })
  expect(api.account()).toBeUndefined()
  expect(api.key()).toBe("")
  respond(401)
  await expect(api.restore(api.snapshot())).rejects.toThrow(/权限/)
  expect(api.snapshot()).toBeUndefined()
  respond()
  const pending = api.restore(options)
  await api.logout()
  await expect(pending).rejects.toThrow(/取消/)
  expect(api.snapshot()).toBeUndefined()
})
