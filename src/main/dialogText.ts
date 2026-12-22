// 桌面启动时使用保存的语言。独立运行的服务与测试沿用中文。
import { AsyncLocalStorage } from "node:async_hooks"

let english = false
const locale = new AsyncLocalStorage<boolean>()

export function inChinese<T>(run: () => T) {
  return locale.run(false, run)
}

export function setUiEnglish(en: boolean) {
  english = en
}

export function uiEnglish() {
  return locale.getStore() ?? english
}

export function tr(zh: string, en: string) {
  return uiEnglish() ? en : zh
}
