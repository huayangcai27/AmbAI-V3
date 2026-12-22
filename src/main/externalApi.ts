import dns from "node:dns"
import { readWindows } from "../shared/contextUsage"
import https from "node:https"
import { BlockList, isIP } from "node:net"
import { z } from "zod"
import type { Account } from "../shared/account"

const blocked = new BlockList()
for (const cidr of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/3",
  "2001::/23",
  "2001:db8::/32",
  "2002::/16",
  "3fff::/20"
]) {
  const [network, bits] = cidr.split("/")
  blocked.addSubnet(network, Number(bits), network.includes(":") ? "ipv6" : "ipv4")
}
const globalV6 = new BlockList()
globalV6.addSubnet("2000::", 3, "ipv6")

function isPublic(ip: string) {
  if (isIP(ip) === 4) return !blocked.check(ip)
  return isIP(ip) === 6 && globalV6.check(ip, "ipv6") && !blocked.check(ip, "ipv6")
}

// 在实际建立连接时核对 DNS 结果，避免验证地址后由请求库再次解析。IP 字面量不会进入 lookup。
export function externalOptions(url: URL): https.RequestOptions {
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "")
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    /[?#]/.test(url.href) ||
    (isIP(host)
      ? !isPublic(host)
      : !host.includes(".") || /\.(localhost|local|lan|internal|home\.arpa)$/i.test(host))
  )
    throw Error("外网 API 仅支持公网 HTTPS 地址，请去掉凭据、查询参数和片段。")
  return {
    agent: false,
    rejectUnauthorized: true,
    lookup(hostname, options, callback) {
      dns.lookup(hostname, { all: true }, (error, results) => {
        if (error || !results.length || results.some((r) => !isPublic(r.address)))
          return callback(new Error("无法解析公网地址。"), "")
        if (options.all) callback(null, results)
        else callback(null, results[0].address, results[0].family)
      })
    }
  }
}

type Settings = { baseUrl: string; apiKey: string; model?: string }
class InvalidCredential extends Error {}
class Unavailable extends Error {}
const saved = z.strictObject({ baseUrl: z.string(), apiKey: z.string(), model: z.string().optional() })
const validModel = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/
function normalize(input: Settings) {
  const raw = input.baseUrl.trim(),
    apiKey = input.apiKey.trim(),
    model = input.model?.trim()
  if (!/^[\x21-\x7e]{1,4096}$/.test(apiKey)) throw Error("请填写有效的 API Key。")
  if (model && (!validModel.test(model) || model.includes(apiKey))) throw Error("请检查模型名称。")
  if (raw.length > 2048 || !/^https:\/\/[^/]/i.test(raw) || /[\s\\?#@]/.test(raw) || raw.includes(apiKey))
    throw Error("请填写公网 HTTPS 接口地址，不要在地址中放入凭据或参数。")
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw Error("外网 API 地址格式不正确。")
  }
  externalOptions(url)
  const baseUrl = url.origin + (url.pathname.replace(/\/+$/, "") || "/v1")
  if (baseUrl.includes(apiKey)) throw Error("请勿在接口地址中放入凭据。")
  return { baseUrl, apiKey, model }
}

import { readRates } from "../shared/modelRates"
import { readImageInputs } from "../shared/imageInput"
async function readModels(settings: Settings, signal: AbortSignal): Promise<Pick<Account,"models"|"rates"|"windows"|"imageInputs">> {
  const url = new URL(settings.baseUrl + "/models")
  const key = settings.apiKey
  const opts = externalOptions(url)
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Unavailable("无法连接外网模型服务，请检查公网地址、网络和证书。"))
    const req = https.get(
      url,
      {
        ...opts,
        signal,
        headers: { Authorization: "Bearer " + key, Accept: "application/json" }
      },
      (response) => {
        const status = response.statusCode || 0
        response.on("error", fail)
        if (status !== 200) {
          response.destroy()
          if (status === 401 || status === 403) reject(new InvalidCredential("API Key 无效或权限不足。"))
          else if (status === 404 || status === 405 || status === 501) resolve({models:[]})
          else if (status === 408 || status === 429 || status >= 500)
            reject(new Unavailable("获取模型列表失败，HTTP " + status + "。"))
          else if (status >= 300 && status < 400) reject(new Error("外网 API 不支持重定向，请填写最终地址。"))
          else reject(new Error("获取模型列表失败，HTTP " + status + "。"))
          return
        }
        const data: Buffer[] = []
        let size = 0
        response.on("data", (part: Buffer) => {
          if ((size += part.length) > 2 * 1024 * 1024) {
            reject(new Error("模型列表过大，请检查 API 地址。"))
            response.destroy()
            return
          }
          data.push(part)
        })
        response.on("end", () => {
          try {
            const json = JSON.parse(Buffer.concat(data).toString("utf8"))
            if (json.error || !Array.isArray(json.data)) throw Error()
            const names = new Set<string>()
            for (const item of json.data) {
              const id = item?.id
              if (typeof id === "string" && validModel.test(id) && !id.includes(key)) names.add(id)
            }
            const models=[...names]
            resolve({models,rates:readRates(json.data,models),windows:readWindows(json.data,models),imageInputs:readImageInputs(json.data,models)})
          } catch {
            reject(new Error("模型列表格式不正确，请确认接口兼容 OpenAI。"))
          }
        })
      }
    )
    req.on("error", fail)
  })
}

export class ExternalApi {
  #session?: { settings: Settings; account: Account }
  #pending?: AbortController
  #retry?: Settings
  // 仅供主进程加密保存。待重试凭据不能被当作已登录会话调用。
  snapshot(): object | undefined {
    const settings = this.#session?.settings ?? this.#retry
    return settings && { ...settings }
  }
  async restore(data: unknown): Promise<Account> {
    this.#pending?.abort()
    this.#pending = undefined
    this.#session = undefined
    this.#retry = undefined
    const result = saved.safeParse(data)
    if (!result.success) throw Error("外网登录记录格式错误，请重新登录。")
    return this.#connect(normalize(result.data), true)
  }
  account() {
    return this.#session?.account
  }
  key() {
    return this.#session?.settings.apiKey || ""
  }
  async logout() {
    this.#pending?.abort()
    this.#pending = undefined
    this.#retry = undefined
    this.#session = undefined
  }
  async refresh() {
    if (!this.#session) throw Error("请先登录外网 API。")
    return this.login(this.#session.settings)
  }
  async login(input: Settings): Promise<Account> {
    this.#retry = undefined
    return this.#connect(normalize(input), false)
  }
  async #connect(settings: Settings, restoring: boolean): Promise<Account> {
    this.#pending?.abort()
    const controller = (this.#pending = new AbortController())
    const timer = setTimeout(() => controller.abort(), 15000)
    try {
      const {models,rates,windows,imageInputs} = await readModels(settings, controller.signal)
      if (controller.signal.aborted) throw Error("已取消登录。")
      const { baseUrl, model } = settings
      const warning = models.length ? undefined : "服务未提供模型列表，手填的模型和 API Key 尚未验证。"
      if (!models.length && !model) throw Error("服务未提供模型列表，请手动填写模型名称。")
      if (model) {
        const i = models.indexOf(model)
        if (models.length && i < 0) throw Error("指定模型不在该服务的可用列表中。")
        if (i >= 0) models.splice(i, 1)
        models.unshift(model)
      }
      const account: Account = {
        external: true,
        baseUrl,
        userId: 0,
        name: new URL(baseUrl).host,
        quota: "",
        tokens: [],
        tokenId: 1,
        models,
        ...(rates?{rates}:{}),
        ...(windows?{windows}:{}),
        ...(imageInputs?{imageInputs}:{}),
        warning
      }
      this.#session = { settings, account }
      return account
    } catch (error) {
      if (this.#pending !== controller) throw Error("登录已取消。")
      if (restoring && (controller.signal.aborted || error instanceof Unavailable)) this.#retry = settings
      if (controller.signal.aborted) throw Error("登录已取消或超时。")
      // 刷新时的临时网络错误不等于账号失效，明确拒绝认证时才清除本机状态。
      if (error instanceof InvalidCredential) this.#session = undefined
      throw error
    } finally {
      clearTimeout(timer)
      if (this.#pending === controller) this.#pending = undefined
    }
  }
}
