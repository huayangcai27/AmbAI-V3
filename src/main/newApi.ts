import { z } from "zod"
import { readImageInputs } from "../shared/imageInput"
import { readWindows } from "../shared/contextUsage"
import type { Account, LoginInput } from "../shared/account"

export const gatewayUrl = "http://192.168.46.26:3000"

const secret = z.string().regex(/^[!-~]{1,16384}$/)
const userId = z.number().int().positive()
const status = z.object({
  password_login_enabled: z.boolean(),
  password_login_encryption_enabled: z.boolean(),
  turnstile_check: z.boolean(),
  quota_display_type: z.string(),
  quota_per_unit: z.number().positive()
})
const challenge = z.object({
  require_verification: z.literal(true),
  flow_token: secret,
  methods: z.array(z.object({ method: z.string(), available: z.boolean() }))
})
const bundle = z.object({
  user: z.object({ id: userId }),
  access_token: secret,
  access_expires_at: z.number(),
  session: z.object({ sid: secret, expires_at: z.number().optional() })
})
const profile = z.object({ id: userId, username: z.string().min(1), quota: z.number() })
const tokenPage = z.object({
  total: z.number().int().nonnegative(),
  items: z
    .array(
      z.object({
        id: userId,
        user_id: userId.optional(),
        name: z.string(),
        status: z.number(),
        expired_time: z.number(),
        unlimited_quota: z.boolean(),
        remain_quota: z.number()
      })
    )
    .nullable()
})
import { readRates } from "../shared/modelRates"
const modelList = z.array(z.object({ id: z.string().min(1).max(256) }))
const persisted = z.object({
  session: bundle.extend({
    cookie: z
      .string()
      .regex(/^new_api_refresh=[^;,\s\x00-\x1f]+$/)
      .max(16384)
      .optional()
  }),
  settings: status,
  tokenId: userId.optional()
})
type Session = z.infer<typeof persisted>["session"]
type Method = "GET" | "POST"

class Temporary extends Error {}
class RateLimited extends Temporary {}
class Expired extends Error {
  constructor() {
    super("公司账号登录已失效，请重新登录。")
  }
}

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data)
  if (!result.success) throw Error("公司网关返回的数据格式不符合预期，请联系管理员。")
  return result.data
}

// 主进程直接访问固定网关。管理会话、刷新 Cookie 和推理令牌各自只用于对应的接口。
async function request(
  path: string,
  method: Method,
  failure: string,
  headers: Record<string, string> = {},
  body?: object
) {
  const inference = path === "/v1/models"
  let response: Response
  let json: { success?: boolean; data?: unknown }
  try {
    response = await fetch(gatewayUrl + path, {
      method,
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
      headers: {
        Accept: "application/json",
        Origin: gatewayUrl,
        ...headers,
        ...(body ? { "Content-Type": "application/json" } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    })
    if (response.status === 401 && !inference && (headers.Authorization || headers.Cookie))
      throw new Expired()
    json = response.ok ? await response.json() : {}
  } catch (error) {
    if (error instanceof Expired) throw error
    throw new Temporary("公司网关连接失败或响应异常，请检查内网连接。")
  }
  if (response.status === 429) throw new RateLimited("公司网关请求过于频繁，请稍后重试。")
  if (response.status >= 500 || response.status === 408)
    throw new Temporary("公司网关暂时不可用，请稍后重试。")
  if (path === "/api/user/auth/refresh" && (!response.ok || json?.success === false)) throw new Expired()
  if (!response.ok || !json || (!inference && json.success !== true)) throw Error(failure)
  return { data: json.data, headers: response.headers }
}

function sessionFrom(reply: Awaited<ReturnType<typeof request>>): Session {
  const credentials = parse(bundle, reply.data)
  const refresh = reply.headers.getSetCookie().find((row) => row.startsWith("new_api_refresh="))
  return { ...credentials, cookie: refresh?.split(";")[0] }
}

function sessionHeaders(session: Session) {
  const headers: Record<string, string> = { "X-Auth-Session": session.session.sid }
  if (session.cookie) headers.Cookie = session.cookie
  return headers
}

async function tokensFor(headers: Record<string, string>, id: number) {
  const tokens: Account["tokens"] = []
  const seen = new Set<number>()
  for (let page = 1; page <= 100; page++) {
    const result = await request(
      "/api/token/?p=" + page + "&page_size=100",
      "GET",
      "无法读取账号令牌，请检查权限。",
      headers
    )
    const { items, total } = parse(tokenPage, result.data)
    for (const token of items || []) {
      if (seen.has(token.id) || (token.user_id !== undefined && token.user_id !== id))
        throw Error("令牌清单与当前账号不符，请刷新。")
      seen.add(token.id)
      if (token.status !== 1 || (token.expired_time !== -1 && token.expired_time <= Date.now() / 1000))
        continue
      if (!token.unlimited_quota && token.remain_quota <= 0) continue
      tokens.push({ id: token.id, name: token.name || "令牌 " + token.id })
    }
    if (seen.size === total) return { tokens, empty: total === 0 }
    if (!items?.length || seen.size > total) break
  }
  throw Error("令牌清单不完整，请刷新后重新选择。")
}

export class NewApi {
  private current?: Account
  private credential?: Session
  private flow?: string
  private settings?: z.infer<typeof status>
  private apiKey = ""
  private revision = 0
  private pendingRenewal?: Promise<void>
  private selectedToken?: number
  private creating?: Promise<unknown>

  // 只交给主进程加密保存，不包含登录密码、推理令牌或任何模型返回。
  snapshot(): object | undefined {
    this.checkSession()
    if (!this.credential || !this.settings) return
    return parse(persisted, {
      session: this.credential,
      settings: this.settings,
      tokenId: this.selectedToken
    })
  }

  async restore(data: unknown): Promise<Account> {
    this.clear()
    const saved = persisted.safeParse(data)
    if (!saved.success) throw new Expired()
    this.credential = saved.data.session
    this.settings = saved.data.settings
    this.selectedToken = saved.data.tokenId
    this.checkSession()
    if (!this.credential) throw new Expired()
    return this.refresh()
  }

  nextRefreshMs(): number | undefined {
    this.checkSession()
    const s = this.credential
    if (!s?.cookie || !this.current) return
    return Math.max(0, s.access_expires_at * 1000 - Date.now() - 60000)
  }

  // 轮换 Cookie 不可并发使用。只在原登录会话仍被持有时发布新凭据。
  async renew(): Promise<void> {
    this.checkSession()
    const s = this.credential
    if (!s || !s.cookie) throw new Expired()
    if (this.pendingRenewal) return this.pendingRenewal
    const work = request("/api/user/auth/refresh", "POST", "无法续期，请重新登录。", sessionHeaders(s))
      .then((reply) => {
        if (s !== this.credential) throw Error("账号操作已取消。")
        const next = sessionFrom(reply)
        if (
          next.user.id !== s.user.id ||
          next.session.sid !== s.session.sid ||
          next.access_expires_at <= Date.now() / 1000
        )
          throw new Expired()
        this.credential = next
        this.checkSession()
        if (!this.credential) throw new Expired()
      })
      .catch((error) => {
        if (s === this.credential && error instanceof Expired) this.clear()
        throw error
      })
    this.pendingRenewal = work
    try {
      await work
    } finally {
      if (this.pendingRenewal === work) this.pendingRenewal = undefined
    }
  }

  account(): Account | undefined {
    this.checkSession()
    return this.current
  }

  key() {
    this.checkSession()
    return this.apiKey
  }

  // 短期管理凭证可通过 Cookie 续期，但登录会话的绝对期限不能延长。
  private checkSession() {
    const session = this.credential
    if (!session) return
    const until = session.cookie
      ? session.session.expires_at
      : Math.min(session.session.expires_at ?? Infinity, session.access_expires_at)
    if (until !== undefined && until <= Date.now() / 1000) this.clear()
  }

  private clear() {
    this.revision++
    this.current = undefined
    this.credential = undefined
    this.pendingRenewal = undefined
    this.selectedToken = undefined
    this.creating = undefined
    this.settings = undefined
    this.flow = undefined
    this.apiKey = ""
  }

  private check(revision: number) {
    if (revision !== this.revision) throw Error("账号操作已取消。")
  }

  async login(input: LoginInput): Promise<Account | "2fa"> {
    if (!input.username.trim() || !input.password) throw Error("请输入公司账号和密码。")
    if (this.credential) throw Error("请先退出当前公司账号。")
    this.clear()
    const rev = this.revision
    const info = parse(status, (await request("/api/status", "GET", "无法读取公司网关设置。")).data)
    this.check(rev)
    if (!info.password_login_enabled || info.turnstile_check || info.password_login_encryption_enabled)
      throw Error("公司网关已更改登录要求，请联系管理员。")
    this.settings = info
    const reply = await request(
      "/api/user/login",
      "POST",
      "公司账号登录失败，请检查用户名、密码和账号状态。",
      {},
      {
        username: input.username.trim(),
        password: input.password
      }
    )
    this.check(rev)
    const pending = challenge.safeParse(reply.data)
    if (pending.success) {
      if (!pending.data.methods.some((m) => m.method === "2fa" && m.available))
        throw Error("此账号需要其他安全验证方式，当前仅支持动态验证码。")
      this.flow = pending.data.flow_token
      return "2fa"
    }
    this.credential = sessionFrom(reply)
    return this.refresh()
  }

  async verify(code: string) {
    if (!this.flow || !code.trim()) throw Error("请先登录并输入动态验证码。")
    const rev = this.revision
    const response = await request(
      "/api/user/login/verify",
      "POST",
      "验证码无效或已过期，请重试或重新登录。",
      {},
      {
        flow_token: this.flow,
        method: "2fa",
        code: code.trim()
      }
    )
    this.check(rev)
    this.credential = sessionFrom(response)
    this.flow = undefined
    return this.refresh()
  }

  async logout() {
    const session = this.credential
    this.clear()
    if (!session) return
    try {
      await request("/api/user/auth/logout", "POST", "退出失败", {
        ...sessionHeaders(session),
        Authorization: "Bearer " + session.access_token
      })
    } catch {
      throw Error("本机已退出，但公司网关未确认会话注销，请在网关检查登录记录。")
    }
  }

  async refresh(tokenId?: number): Promise<Account> {
    this.checkSession()
    let session = this.credential
    const config = this.settings
    if (!session || !config) throw Error("请先登录公司账号。")
    const rev = ++this.revision
    const previous = this.selectedToken
    const saved = this.apiKey
    this.apiKey = ""
    try {
      if (this.pendingRenewal || (session.cookie && session.access_expires_at <= Date.now() / 1000 + 60)) {
        await this.renew()
        this.check(rev)
        session = this.credential!
      }
      const headers = { Authorization: "Bearer " + session.access_token }
      const user = parse(
        profile,
        (await request("/api/user/self", "GET", "无法读取公司账号，请重新登录。", headers)).data
      )
      this.check(rev)
      if (user.id !== session.user.id) throw new Expired()
      const quota =
        config.quota_display_type === "USD"
          ? "$" + (user.quota / config.quota_per_unit).toFixed(4)
          : user.quota.toLocaleString("zh-CN") + " 配额单位"
      const account: Account = { userId: user.id, name: user.username, quota, tokens: [], models: [] }
      let key = ""
      try {
        let list = await tokensFor(headers, user.id)
        this.check(rev)
        // 只在完整清单确实为空时创建。并发刷新共用请求，写入结果不明时只重查清单。
        if (list.empty) {
          this.creating ??= request("/api/token/", "POST", "无法自动创建 AmbAI 令牌，请核对网关权限后刷新。", headers, {
            name: "AmbAI", expired_time: -1, unlimited_quota: true, remain_quota: 0, group: ""
          })
          try {
            await this.creating
          } catch (error) {
            this.check(rev)
            if (error instanceof RateLimited) {
              this.creating = undefined
              throw Error("创建令牌请求过于频繁，请稍后刷新重试。")
            }
            if (error instanceof Temporary) throw Error("令牌创建结果尚未确认，请刷新查看网关记录。若仍为空，请在公司网关核实后重新登录。")
            this.creating = undefined
            throw error
          }
          this.check(rev)
          list = await tokensFor(headers, user.id)
          this.check(rev)
        }
        if (!list.empty) this.creating = undefined
        const tokens = account.tokens = list.tokens
        const chosen = tokens.find(t => t.id === tokenId)?.id
          ?? tokens.find(t => t.id === previous)?.id
          ?? tokens.find(t => t.name.trim().toLowerCase() === "ambai")?.id
          ?? tokens[0]?.id
        if (!chosen) account.warning = list.empty
          ? "暂未查到新建的 AmbAI 令牌，请稍后刷新。"
          : "已有令牌均已停用、过期或额度不足，请在公司网关处理后刷新。"
        else {
          account.tokenId = chosen
          if (previous === chosen && saved) key = saved
          else {
            const response = await request(
              "/api/token/" + chosen + "/key",
              "POST",
              "无法读取令牌，请核对网关权限。",
              headers
            )
            this.check(rev)
            const raw = parse(z.object({ key: secret }), response.data).key
            if (raw.includes("*")) throw Error("公司网关返回了脱敏令牌，无法调用模型。")
            key = raw.startsWith("sk-") ? raw : "sk-" + raw
          }
          const reply = await request("/v1/models", "GET", "无法读取模型，请检查所选令牌的权限和有效期。", {
            Authorization: "Bearer " + key
          })
          account.models = [...new Set(parse(modelList, reply.data).map((m) => m.id))]
          const rates=readRates(reply.data as unknown[],account.models)
          const windows=readWindows(reply.data as unknown[],account.models)
          const imageInputs=readImageInputs(reply.data as unknown[],account.models)
          if(imageInputs)account.imageInputs=imageInputs
          if(windows)account.windows=windows
          if(rates)account.rates=rates
          if (!account.models.length) account.warning = "所选令牌没有可用模型，请检查网关分组。"
        }
      } catch (error) {
        if (error instanceof Expired || error instanceof Temporary) throw error
        account.warning = error instanceof Error ? error.message : "公司令牌不可用。"
      }
      this.check(rev)
      this.apiKey = account.models.length ? key : ""
      this.current = account
      this.selectedToken = account.tokenId
      return account
    } catch (error) {
      if (
        rev === this.revision &&
        (error instanceof Expired || (!this.current && !(error instanceof Temporary)))
      )
        this.clear()
      throw error
    }
  }
}
