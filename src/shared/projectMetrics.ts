export interface VerificationMetric {
  replayScope?: "通用回放" | "产品回归"
  verdict?: ReturnType<typeof import("./productReplay").replayVerdict>
  kind: "replay" | "bench"
  time: string
  passed: boolean
  passedCases: number
  total: number
}

export interface TargetMetrics {
  build?: { time: string; passed: boolean; warnings: number }
  verification?: VerificationMetric
  bench?: VerificationMetric
  /** 单位为字节。Flash 为本目标分区，RAM 包含链接时已预留的区域与对齐间隙。 */
  flashCapacity?: number
  flashUsed?: number
  ramCapacity?: number
  ramUsed?: number
  notice?: string
}

export interface ProjectMetrics {
  targets: Record<string, TargetMetrics>
  /** 本机曾关联的图纸名称，当前是否可用由硬件设计页重新检查。 */
}
