export type CaptureRect = { x: number; y: number; width: number; height: number }
export type CaptureSize = { width: number; height: number }
export type CaptureBudget = { slots: number; bytes: number }
export type CaptureWindow = { id: string; title: string }
export type CaptureResult = import("./attachments").AttachmentInput[] | null

// 与附件解析服务保持同一上限：单边 16384、2400 万像素、PNG 不超过 20 MiB。
export const captureLimits = {
  maxSide: 16384,
  maxPixels: 24_000_000,
  bytes: 20 * 1024 * 1024,
  minSelection: 4
} as const

// 按显示器缩放取原生像素，并限制在附件可接收的尺寸内。
export function captureSize(size: CaptureSize, scaleFactor: number): CaptureSize {
  const factor = Number.isFinite(scaleFactor) && scaleFactor > 1 ? scaleFactor : 1
  let width = Math.max(1, Math.round(size.width * factor))
  let height = Math.max(1, Math.round(size.height * factor))
  const scale = Math.min(
    1,
    captureLimits.maxSide / Math.max(width, height),
    Math.sqrt(captureLimits.maxPixels / (width * height))
  )
  if (scale < 1) {
    width = Math.max(1, Math.floor(width * scale))
    height = Math.max(1, Math.floor(height * scale))
  }
  return { width, height }
}

// 页面选区是相对显示器的 CSS 像素，需换算成整屏截图的像素坐标后再裁剪。
export function mapCaptureRect(selection: CaptureRect, css: CaptureSize, image: CaptureSize): CaptureRect | null {
  if (![selection.x, selection.y, selection.width, selection.height].every(Number.isFinite)) return null
  if (!(css.width > 0 && css.height > 0 && image.width > 0 && image.height > 0)) return null
  const left = Math.max(0, Math.min(css.width, selection.x))
  const top = Math.max(0, Math.min(css.height, selection.y))
  const right = Math.max(0, Math.min(css.width, selection.x + selection.width))
  const bottom = Math.max(0, Math.min(css.height, selection.y + selection.height))
  if (right - left < captureLimits.minSelection || bottom - top < captureLimits.minSelection) return null
  const sx = image.width / css.width
  const sy = image.height / css.height
  const x = Math.max(0, Math.min(image.width - 1, Math.round(left * sx)))
  const y = Math.max(0, Math.min(image.height - 1, Math.round(top * sy)))
  const width = Math.max(1, Math.min(image.width - x, Math.round((right - left) * sx)))
  const height = Math.max(1, Math.min(image.height - y, Math.round((bottom - top) * sy)))
  return { x, y, width, height }
}

function stamp(date: Date) {
  const pad = (value: number) => String(value).padStart(2, "0")
  return (
    date.getFullYear() +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    "-" +
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    pad(date.getSeconds())
  )
}

export function captureName(date = new Date()): string {
  return "截图-" + stamp(date)
}

/** Keil 窗口截图元数据（进程/标题/时间），随附件名与任务证据留存。 */
export type KeilCaptureMeta = {
  id: string
  name: string
  process: "UV4.exe" | "µVision"
  pid: number
  capturedAt: string
}

/** 兼容旧版标题检索。qa-49 截图入口使用原生进程校验，不用标题判定窗口归属。 */
export function isKeilWindow(name: string): boolean {
  return /(?:^|[^a-z0-9])(uv4(?:\.exe)?|µvision|uVision|keil)(?:[^a-z0-9]|$)/i.test(name)
}

export function matchKeilWindows<T extends { id: string; name: string }>(windows: T[]): T[] {
  return windows.filter((item) => isKeilWindow(item.name))
}

export function keilWindowProcess(name: string): KeilCaptureMeta["process"] {
  return /uv4/i.test(name) ? "UV4.exe" : "µVision"
}

export function keilCaptureName(windowName: string, date = new Date()): string {
  const safeTitle = windowName.replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]+/gu, " ").trim().slice(0, 60) || "Keil"
  return `Keil-${safeTitle}-${stamp(date)}`
}
