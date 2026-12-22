import { planSize, productPlan, replayVerdict, type ProductCode } from "../shared/productReplay"
import type { Report } from "../shared/types"

export const english = document.documentElement.lang === "en"

export function tr(zh: string, en: string): string {
  return english ? en : zh
}

// 缺少配对构建时也会留下计划记录。历史报告始终按执行时的计划标注。
export function replayProduct(r: Report) {
  return r.productReplay?.code ?? (Object.keys(planSize) as ProductCode[]).find(code => r.plan === productPlan(code))
}

export function replayText(r: Report) {
  const verdict = replayVerdict(r)
  return english ? { 已通过: "Passed", 部分通过: "Partially passed", 未通过: "Failed", 未验证: "Not verified" }[verdict] : verdict
}

// 仅本地化工程解析器附加的说明，保留原始命令、预设名和信任校验输入。
export function hookText(hooks: string[]) {
  return hooks
    .map((s) => s)
    .join("\n")
}

// 调试快照和历史记录保留原文，只翻译应用产生的已知状态。
const reasons = new Map([
  ["命中断点", "Breakpoint hit"],
  ["单步完成", "Step complete"],
  ["已返回调用处", "Returned to caller"],
  ["收到停止信号", "Stop signal received"],
  ["已到达指定位置", "Location reached"],
  ["已暂停", "Halted"],
  ["运行中", "Running"],
  ["正在启动调试服务", "Starting debugger"],
  ["已停在 main", "Stopped at main"],
  ["CPU 已复位并暂停", "CPU reset and halted"],
  ["已附加，目标已暂停", "Attached. Target halted."],
  ["已取消启动", "Start canceled"],
  ["已取消","Canceled"],
  ["探针连接的板卡已更换，请重新确认操作许可","Board changed. Confirm permission for the new board."],
  ["预读后板卡已更换，已停止调试","The board changed after verification. Debugging stopped."],
  ["当前镜像中未找到有效的 APP main()","APP main() could not be located in this image."],
  ["缺少应用程序符号，无法运行到 main","APP symbols are missing. Cannot run to main()."],
  ["未到达 main，检查入口和外设模型","Timed out waiting for main(). Check the entry point and peripherals."],
  ["未命中 main 临时断点，已停止自动运行","The temporary breakpoint at main() was not reached. Automatic execution stopped."],
  ["远端目标已退出","Remote target disconnected"],
  ["已退出调试", "Debug session ended"],
  ["正在释放调试资源", "Closing debug session"],
  ["板上程序核对通过", "Image verified"],
  ["程序核对失败", "Image verification failed"],
  ["正在核对板上程序", "Verifying target image"]
])
export function debugReason(text: string) {
  if (!english) return text
  const different = /^板上程序与当前构建不一致，首处差异 (0x[0-9a-f]+)。请核对板卡和固件版本$/i.exec(text)
  if (different) return "Firmware mismatch at "+different[1]+". Check the board and build."
  const match = /^(.*) · (\d+ \/ \d+) 字节$/.exec(text)
  if (match && reasons.has(match[1])) return reasons.get(match[1]) + " · " + match[2] + " bytes"
  return reasons.get(text) ?? text
}
