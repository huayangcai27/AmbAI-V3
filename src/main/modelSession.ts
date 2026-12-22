import fs from "node:fs"
import path from "node:path"
import { app, safeStorage } from "electron"
import { atomic } from "./files"
import { NewApi } from "./newApi"
import { ExternalApi } from "./externalApi"
import type { AccountAction } from "../shared/account"

// Windows safeStorage 使用当前用户的 DPAPI。凭据独立于应用目录、工程和任务库。
export class ModelSession {
  gateway: NewApi | ExternalApi = new NewApi()
  private get file() {return path.join(
    process.env.AMBAI_NEXT_TEST_HOME || path.join(app.getPath("appData"), "AmbAI"),
    this.personalOnly?"personal-learning.bin":"model-session.bin"
  )}
  private startup?: Promise<void>
  private timer?: NodeJS.Timeout
  private renewal?: Promise<void>
  retry = false
  notice = ""

  constructor(private changed: () => void, private personalOnly=false) {
    if(personalOnly)this.gateway=new ExternalApi()
  }

  ready() {
    return (this.startup ??= this.load())
  }

  private async load() {
    if (!fs.existsSync(this.file)) return
    if (!safeStorage.isEncryptionAvailable()) {
      this.notice = "Windows 加密服务不可用，无法读取已保存的登录。"
      return
    }
    try {
      const saved = JSON.parse(safeStorage.decryptString(fs.readFileSync(this.file)))
      if (saved.version !== 1 || typeof saved.external !== "boolean" || (this.personalOnly && !saved.external)) throw Error()
      this.gateway = saved.external ? new ExternalApi() : new NewApi()
      await this.gateway.restore(saved.data)
    } catch {
      this.notice = "已保存的登录已失效，请重新登录。"
    }
    this.sync()
  }

  private remove() {
    try {
      fs.rmSync(this.file, { force: true })
    } catch {
      throw Error("无法清除已保存的登录，请检查当前用户目录的写入权限。")
    }
  }

  private sync() {
    clearTimeout(this.timer)
    const api = this.gateway
    const data = api.snapshot()
    this.retry = !!data && !api.account()
    if (this.retry) this.notice = "暂时无法连接模型服务，已保留登录信息。请检查网络后重试。"
    try {
      if (!data) this.remove()
      else {
        if (!safeStorage.isEncryptionAvailable()) throw Error()
        const text = JSON.stringify({ version: 1, external: api instanceof ExternalApi, data })
        atomic(this.file, safeStorage.encryptString(text))
      }
    } catch {
      this.notice = data
        ? "无法加密保存登录状态，请检查 Windows 加密服务和目录权限。"
        : "无法清除已失效的登录，请检查目录权限。"
    }
    if (api instanceof NewApi) {
      const delay = api.nextRefreshMs()
      if (delay !== undefined) {
        this.timer = setTimeout(
          () => {
            this.renewal = this.renew(api)
          },
          Math.max(15000, Math.min(delay, 2147483647))
        )
        this.timer.unref()
      }
    }
  }

  private async renew(api: NewApi) {
    try {
      await api.renew()
    } catch {
      if (!api.account()) this.notice = "公司登录已失效，请重新登录。"
    } finally {
      this.renewal = undefined
      this.sync()
      if (!api.account() || this.notice) this.changed()
    }
  }

  async action(a: AccountAction) {
    if(this.personalOnly && !["external","refresh","logout"].includes(a.action))throw Error("学习只支持个人 API。")
    await this.ready()
    await this.renewal
    clearTimeout(this.timer)
    if (a.action === "logout") {
      // 先移除本地凭据，即使网关离线也不会在重启后自动恢复。
      this.remove()
      const previous = this.gateway
      this.gateway = this.personalOnly?new ExternalApi():new NewApi()
      this.retry = false
      this.notice = ""
      await previous.logout()
      return
    }
    this.notice = ""
    try {
      if (a.action === "refresh") {
        if (this.retry) return await this.gateway.restore(this.gateway.snapshot())
        if (!this.gateway.account()) throw Error("请先登录。")
        return await this.gateway.refresh(a.tokenId)
      }
      if (this.gateway.account() || this.retry) throw Error("切换账号前请先退出。")
      if (a.action === "verify" && this.gateway instanceof NewApi) return await this.gateway.verify(a.code)
      if (a.action === "external") {
        this.gateway = new ExternalApi()
        return await this.gateway.login(a)
      }
      if (a.action === "login") {
        this.gateway = new NewApi()
        return await this.gateway.login({ username: a.username, password: a.password })
      }
      throw Error("无效的账号操作。")
    } finally {
      this.sync()
    }
  }
}
