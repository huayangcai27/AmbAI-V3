import type { Project, Target } from "./types"

// 兼容读取旧清单，隐藏非 Keil 目标，原清单和既有记录不重写。
export function keilView(p: Project): Project {
  const targets = p.targets.filter(t => t.backend === "AC5")
  const hidden = p.targets.filter(t => t.backend !== "AC5")
  if (!hidden.length) return p
  return { ...p, targets, hiddenTargets: [...(p.hiddenTargets || []), ...hidden],
    issues: targets.length ? p.issues : [...p.issues, "未找到 Keil AC5 目标，当前工程仅可浏览。"] }
}
export function firmwareRole(p: Project, t: Target) {
  return p.product?.bindings.find(b => b.targetId === t.id)?.role
}

// 只按产品绑定配对。缺少角色、存在歧义或分区相交时，任何硬件操作之前即停止。
export function productOrder(p: Project): Target[] {
  const selected = p.targets.find(t => t.id === p.active)
  if (!selected || selected.backend !== "AC5") throw Error("请先选择 Keil AC5 目标")
  const meta = p.product
  if (!meta) return [selected]
  if (meta.identityBlocked || meta.selectionBlocked) throw Error("请先核对产品身份及目标绑定")
  const list = p.targets.filter(t => t.backend === "AC5")
  const app = list.filter(t => firmwareRole(p,t) === "app")
  const iap = list.filter(t => firmwareRole(p,t) === "iap")
  if (!meta.bindings.some(b => b.role === "iap")) return [selected]
  if (iap.length !== 1 || app.length !== 1 || ![iap[0], app[0]].includes(selected))
    throw Error("请明确绑定一个 Keil IAP 和一个 APP")
  const pair = [iap[0], app[0]]
  if (!selected.device || pair.some(t => t.device !== selected.device || (meta.chip && t.device !== meta.chip)))
    throw Error("IAP 和 APP 的芯片与工程不一致")
  for (const t of pair) {
    const start = t.flashOrigin, length = t.flashLength
    if (start == null || length == null || !Number.isSafeInteger(start) || !Number.isSafeInteger(length) ||
        start < 0 || length <= 0 || start + length > 0x100000000)
      throw Error("请核对 Flash 地址和长度")
  }
  if (iap[0].flashOrigin! + iap[0].flashLength! > app[0].flashOrigin!)
    throw Error("IAP 与 APP 的 Flash 分区冲突")
  return pair
}
