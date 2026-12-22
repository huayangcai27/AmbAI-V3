import type { RegisterInfo } from "./types"

// 监视只求值变量、成员和静态下标，排除赋值、函数调用及自增自减表达式。
export function isWatch(name: string) {
  return /^(?:\$?[A-Za-z_]\w*)(?:(?:\.|->)[A-Za-z_]\w*|\[(?:\d+|0x[\da-fA-F]+)\])*$/.test(name)
}

export function readRestriction(reg: RegisterInfo) {
  if (reg.readAction) return "读取可能改变寄存器状态，已禁止读取"
  if (reg.restricted) return reg.restricted
  if (!["read-only", "read-write", "read-writeOnce"].includes(reg.access)) return "只写或访问权限不明"
  if (!reg.size || ![8, 16, 32].includes(reg.size)) return "位宽不明确或不支持"
  const at = Number(reg.address)
  if (!Number.isSafeInteger(at) || at < 0 || at + reg.size / 8 > 0x100000000 || at % (reg.size / 8))
    return "地址越界或未对齐"
  return ""
}

export function accessName(access: string) {
  const names: Record<string, string> = {
    "read-only": "只读",
    "write-only": "只写",
    "read-write": "读写",
    writeOnce: "仅写一次",
    "read-writeOnce": "可读，仅写一次"
  }
  return names[access] || access || "未声明"
}
