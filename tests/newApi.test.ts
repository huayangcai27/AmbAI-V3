import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NewApi, gatewayUrl } from "../src/main/newApi"

const credentials = { username: " demo ", password: "test-password" }
const settings = {
  password_login_enabled: true,
  password_login_encryption_enabled: false,
  turnstile_check: false,
  quota_display_type: "USD",
  quota_per_unit: 500000
}
const profile = { id: 81, username: "demo", quota: 235000 }
const bundle = {
  user: profile,
  session: { sid: "test-sid" },
  access_token: "dashboard-token",
  access_expires_at: Math.floor(Date.now() / 1000) + 600
}
const token = {
  id: 31,
  user_id: 81,
  name: "ABC",
  status: 1,
  expired_time: -1,
  unlimited_quota: true,
  remain_quota: 0
}
const send = vi.fn<typeof fetch>()
const success = (data: unknown, cookie = "") =>
  send.mockResolvedValueOnce(
    Response.json(
      { success: true, data },
      {
        headers: cookie
          ? { "Set-Cookie": "new_api_refresh=" + cookie + "; HttpOnly; Path=/api/user/auth" }
          : {}
      }
    )
  )
const login = () => {
  success(settings)
  success(bundle, "test-cookie")
  success(profile)
}
const tokens = (items: object[]) => success({ items, total: items.length })
const models = () =>
  send.mockResolvedValueOnce(Response.json({ data: [
    { id: "gpt-test", pricing: { currency: "CNY", unit: "per_million_tokens", input: 2, output: 4,
      cache_read: 0, off_peak: { input: 1 }, off_peak_hours: "00:00-06:00", privateValue: "test-secret" } },
    { id: "gpt-test", pricing: { currency: "USD", input: 8 } }
  ] }))
const args = (i: number) => send.mock.calls[i][1]!
const headers = (i: number) => new Headers(args(i).headers)
let account: NewApi
describe("公司网关 · 隔离请求", () => {
  beforeEach(() => {
    account = new NewApi()
    send.mockReset()
    vi.stubGlobal("fetch", send)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    for (const [url, options] of send.mock.calls) {
      expect(new URL(String(url)).origin).toBe(gatewayUrl)
      expect(options?.redirect).toBe("error")
      expect(options?.credentials).toBe("omit")
    }
  })
  it("快照只包含管理会话、设置和所选编号，重启后按编号重新获取推理令牌", async () => {
    login()
    tokens([token])
    success({ key: "secret-before" })
    models()
    await account.login(credentials)
    const saved = account.snapshot()
    expect(Object.keys(saved!).sort()).toEqual(["session", "settings", "tokenId"])
    expect(JSON.stringify(saved)).not.toMatch(/secret-before|test-password|gpt-test/)
    const restored = new NewApi()
    success(profile)
    tokens([{ ...token, id: 55, name: "AmbAI" }, token])
    success({ key: "secret-after" })
    models()
    expect((await restored.restore(saved)).tokenId).toBe(token.id)
    expect(restored.key()).toBe("sk-secret-after")
    expect(send.mock.calls[8][0]).toBe(gatewayUrl + "/api/token/31/key")
  })

  it("续期后离线保留最新 Cookie 和原选项，明确拒绝后丢弃快照", async () => {
    const session = { ...bundle, access_expires_at: 1, cookie: "new_api_refresh=old" }
    success({ ...bundle, access_token: "fresh-token" }, "rotated")
    send.mockRejectedValueOnce(Error("offline"))
    await expect(account.restore({ session, settings, tokenId: 31 })).rejects.toThrow(/连接失败/)
    expect(account.snapshot()).toMatchObject({
      tokenId: 31,
      session: { access_token: "fresh-token", cookie: "new_api_refresh=rotated" }
    })
    expect(account.key()).toBe("")
    expect(account.account()).toBeUndefined()
    send.mockResolvedValueOnce(new Response(null, { status: 401 }))
    await expect(account.restore(account.snapshot())).rejects.toThrow(/失效/)
    expect(account.snapshot()).toBeUndefined()
  })

  it("并发续期合并为一次，保留账号、额度、模型与推理密钥", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    login()
    tokens([token])
    success({ key: "model-only" })
    models()
    await account.login(credentials)
    const before = account.account()
    expect(account.nextRefreshMs()).toBe(bundle.access_expires_at * 1000 - Date.now() - 60000)
    success({ ...bundle, access_token: "rotated-access" }, "rotated-cookie")
    await Promise.all([account.renew(), account.renew(), account.renew()])
    expect(send).toHaveBeenCalledTimes(7)
    expect(account.account()).toBe(before)
    expect(account.key()).toBe("sk-model-only")
    expect(account.snapshot()).toMatchObject({
      session: { access_token: "rotated-access", cookie: "new_api_refresh=rotated-cookie" }
    })
    success(bundle, "should-not-return")
    success({})
    const pending = account.renew()
    await account.logout()
    await expect(pending).rejects.toThrow(/取消/)
    expect(account.snapshot()).toBeUndefined()
    expect(account.nextRefreshMs()).toBeUndefined()
  })
  it("拒绝损坏的快照、过期会话和轮换时身份变化", async () => {
    await expect(
      account.restore({ session: { ...bundle, cookie: "new_api_refresh=a; extra=bad" }, settings })
    ).rejects.toThrow(/失效/)
    await expect(account.restore({ session: { ...bundle, access_expires_at: 1 }, settings })).rejects.toThrow(
      /失效/
    )
    expect(send).not.toHaveBeenCalled()
    success({ ...bundle, user: { id: 44 } }, "rotated")
    await expect(
      account.restore({ session: { ...bundle, cookie: "new_api_refresh=x", access_expires_at: 1 }, settings })
    ).rejects.toThrow(/失效/)
    expect(account.snapshot()).toBeUndefined()
    expect(account.key()).toBe("")
  })
  it("会话达到绝对期限时清空资料与推理令牌，无需等待刷新", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    success(settings)
    success({ ...bundle, session: { ...bundle.session, expires_at: Date.now() / 1000 + 30 } }, "session")
    success(profile)
    tokens([token])
    success({ key: "test" })
    models()
    await account.login(credentials)
    expect(account.key()).toBe("sk-test")
    vi.setSystemTime(Date.now() + 31000)
    expect(account.key()).toBe("")
    expect(account.account()).toBeUndefined()
  })
  it("动态验证码后选择 AmbAI、区分管理凭据和推理令牌，退出时只注销当前会话", async () => {
    success(settings)
    success({ require_verification: true, flow_token: "flow", methods: [{ method: "2fa", available: true }] })
    expect(await account.login(credentials)).toBe("2fa")
    expect(account.account()).toBeUndefined()
    expect(JSON.parse(String(args(1).body))).toEqual({ username: "demo", password: "test-password" })
    success(bundle, "test-cookie")
    success(profile)
    tokens([token, { ...token, id: 44, name: "AmbAI" }])
    success({ key: "test-secret" })
    models()
    const info = await account.verify("012345")
    expect(info).toMatchObject({ userId: 81, quota: "$0.4700", tokenId: 44, models: ["gpt-test"] })
    expect(info.rates?.["gpt-test"]).toMatchObject({ currency: "CNY", input: 2, output: 4, cached: 0,
      offPeak: { input: 1 }, window: "00:00-06:00" })
    expect(JSON.stringify(info)).not.toMatch(/test-secret|test-cookie|dashboard-token/)
    expect(account.key()).toBe("sk-test-secret")
    expect(JSON.parse(String(args(2).body))).toEqual({ flow_token: "flow", method: "2fa", code: "012345" })
    expect(send.mock.calls[5][0]).toBe(gatewayUrl + "/api/token/44/key")
    expect(args(5).method).toBe("POST")
    expect(headers(5).get("Authorization")).toBe("Bearer dashboard-token")
    expect(headers(6).get("Authorization")).toBe("Bearer sk-test-secret")
    expect(headers(6).has("Cookie")).toBe(false)
    success({})
    await account.logout()
    expect(headers(7).get("Cookie")).toBe("new_api_refresh=test-cookie")
    expect(headers(7).get("X-Auth-Session")).toBe("test-sid")
    expect(account.key()).toBe("")
    expect(account.account()).toBeUndefined()
  })
  it("自动选首枚有效令牌，保留手动选择，失效后切回可用令牌", async () => {
    login()
    const valid = [token, { ...token, id: 38, name: "C" }]
    tokens([
      { ...token, id: 41, status: 2 },
      { ...token, id: 42, expired_time: 1 },
      { ...token, id: 43, unlimited_quota: false },
      ...valid
    ])
    success({ key: "first" })
    models()
    expect(await account.login(credentials)).toMatchObject({
      tokens: [
        { id: 31, name: "ABC" },
        { id: 38, name: "C" }
      ],
      tokenId: 31,
      models: ["gpt-test"]
    })
    expect(account.key()).toBe("sk-first")
    success(profile)
    tokens(valid)
    success({ key: "sk-test" })
    models()
    expect((await account.refresh(38)).tokenId).toBe(38)
    expect(account.key()).toBe("sk-test")
    success(profile)
    tokens(valid)
    models()
    expect((await account.refresh()).tokenId).toBe(38)
    expect(account.key()).toBe("sk-test")
    success(profile)
    tokens([token])
    success({ key: "fallback" })
    models()
    expect(await account.refresh()).toMatchObject({ tokenId: 31, models: ["gpt-test"] })
    expect(account.key()).toBe("sk-fallback")
  })
  it("完整清单为空时创建 AmbAI，重读清单后获取密钥和模型", async () => {
    login()
    tokens([])
    success({})
    tokens([{ ...token, name: "AmbAI" }])
    success({ key: "created" })
    models()
    const info = await account.login(credentials)
    expect(info).toMatchObject({ tokenId: 31, models: ["gpt-test"] })
    expect(send.mock.calls[4][0]).toBe(gatewayUrl + "/api/token/")
    expect(args(4).method).toBe("POST")
    expect(JSON.parse(String(args(4).body))).toMatchObject({ name: "AmbAI" })
    expect(headers(4).get("Authorization")).toBe("Bearer dashboard-token")
    expect(headers(4).has("Cookie")).toBe(false)
    expect(args(5).method).toBe("GET")
    expect(send.mock.calls[6][0]).toBe(gatewayUrl + "/api/token/31/key")
    expect(headers(7).get("Authorization")).toBe("Bearer sk-created")
    expect(JSON.stringify(info)).not.toMatch(/created|dashboard-token/)
  })
  it("创建后网关暂未返回新记录，刷新不重复提交", async () => {
    login()
    tokens([])
    success({})
    tokens([])
    expect(await account.login(credentials)).toMatchObject({warning:expect.stringMatching(/刷新/)})
    success(profile)
    tokens([])
    tokens([])
    expect((await account.refresh()).warning).toMatch(/刷新/)
    expect(send.mock.calls.filter(([url,init])=>url===gatewayUrl+"/api/token/" && init?.method==="POST")).toHaveLength(1)
  })
  it("创建超时后先重查，发现新令牌直接加载模型", async () => {
    login()
    tokens([])
    send.mockRejectedValueOnce(Error("timeout"))
    expect(await account.login(credentials)).toMatchObject({warning:expect.stringMatching(/尚未确认/)})
    success(profile)
    tokens([token])
    success({key:"resolved"})
    models()
    expect(await account.refresh()).toMatchObject({tokenId:31,models:["gpt-test"]})
    expect(send).toHaveBeenCalledTimes(9)
  })
  it("创建被限流后刷新可重新申请", async () => {
    login()
    tokens([])
    send.mockResolvedValueOnce(new Response(null,{status:429}))
    expect(await account.login(credentials)).toMatchObject({warning:expect.stringMatching(/频繁/)})
    success(profile)
    tokens([])
    success({})
    tokens([token])
    success({key:"resolved"})
    models()
    expect(await account.refresh()).toMatchObject({tokenId:31,models:["gpt-test"]})
  })
  it("并发刷新共用正在提交的创建请求，旧请求不能覆盖新选择", async () => {
    login()
    tokens([])
    let finish!: (response:Response)=>void
    send.mockReturnValueOnce(new Promise<Response>(resolve=>{finish=resolve}))
    const first=expect(account.login(credentials)).rejects.toThrow(/已取消/)
    await vi.waitFor(()=>expect(send).toHaveBeenCalledTimes(5))
    success(profile)
    tokens([])
    tokens([token])
    success({key:"shared"})
    models()
    const second=account.refresh()
    await vi.waitFor(()=>expect(send).toHaveBeenCalledTimes(7))
    finish(Response.json({success:true}))
    await first
    expect(await second).toMatchObject({tokenId:31,models:["gpt-test"]})
    expect(account.key()).toBe("sk-shared")
  })
  it("清单不完整时不创建令牌", async () => {
    login()
    success({ total: 1, items: [] })
    expect(await account.login(credentials)).toMatchObject({warning:expect.stringMatching(/不完整/)})
    expect(send).toHaveBeenCalledTimes(4)
    expect(account.key()).toBe("")
  })
  it("创建被拒绝时保留账号并显示警告，不泄露网关原文", async () => {
    login()
    tokens([])
    send.mockResolvedValueOnce(Response.json({ success: false, message: "internal-secret" }))
    const info = await account.login(credentials)
    if(info==="2fa") throw Error("意外的二次验证")
    expect(info.warning).toBeTruthy()
    expect(info.tokenId).toBeUndefined()
    expect(info.models).toEqual([])
    expect(JSON.stringify(info)).not.toMatch(/internal-secret/)
    expect(account.key()).toBe("")
    expect(send).toHaveBeenCalledTimes(5)
  })
  it("禁用或耗尽时不新建，续期只发送刷新 Cookie，同一用户的会话失效会清空", async () => {
    success(settings)
    success({ ...bundle, access_expires_at: 1 }, "first")
    success(bundle, "rotated")
    success(profile)
    tokens([{ ...token, status: 2 }, { ...token, id: 43, unlimited_quota: false }])
    expect(await account.login(credentials)).toMatchObject({ tokens: [], models: [] })
    expect(send.mock.calls[2][0]).toBe(gatewayUrl + "/api/user/auth/refresh")
    expect(headers(2).get("Cookie")).toBe("new_api_refresh=first")
    expect(send).toHaveBeenCalledTimes(5)
    send.mockResolvedValueOnce(new Response(null, { status: 401 }))
    await expect(account.refresh()).rejects.toThrow(/失效/)
    expect(account.account()).toBeUndefined()
  })
  it("出现验证挑战或登录失败时，不泄露凭据与原始网关响应", async () => {
    success({ ...settings, turnstile_check: true })
    await expect(account.login(credentials)).rejects.toThrow(/登录要求/)
    expect(send).toHaveBeenCalledTimes(1)
    success(settings)
    send.mockResolvedValueOnce(Response.json({ success: false, message: "test-password" }))
    await expect(account.login(credentials)).rejects.toThrow(
      /^公司账号登录失败，请检查用户名、密码和账号状态。$/
    )
    expect(account.key()).toBe("")
  })
  it("令牌归属变化及模型查询拒绝均不得向调用方提供密钥", async () => {
    login()
    tokens([{ ...token, user_id: 20 }])
    expect(await account.login(credentials)).toMatchObject({ models: [], tokens: [] })
    expect(send).toHaveBeenCalledTimes(4)
    success(profile)
    tokens([token])
    success({ key: "sk-secret" })
    send.mockResolvedValueOnce(new Response("sk-secret", { status: 401 }))
    const info = await account.refresh()
    expect(info.warning).toMatch(/无法读取模型/)
    expect(account.key()).toBe("")
    expect(JSON.stringify(info)).not.toMatch(/secret/)
    send.mockRejectedValueOnce(Error("sk-secret"))
    await expect(account.logout()).rejects.toThrow(/本机已退出/)
    expect(account.account()).toBeUndefined()
  })
})
