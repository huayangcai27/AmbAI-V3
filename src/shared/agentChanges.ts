/** 模型只提交现有工程相对路径与完整前后文本。版本和文件摘要由主进程填写。 */
export interface AgentEdit {
  file: string
  before: string
  after: string
}

export interface ChangeRecord extends AgentEdit {
  digest: string
  expected: string
  /** 原工程已通过写后校验的摘要，隔离副本不计入。 */
  result?: string
}

export interface ChangeSet {
  id: string
  project: string
  target: string
  changes: ChangeRecord[]
  source: string
  candidate: string
  copy?: string
  baseline?: string
  trial?: {
    impact: string
    summary: string
    ticket?: string
    configuration?: string
  }
  version?: string
  /** §6.1 写入前检查点：任务/轮次标识，供逐轮回滚与任务记录引用。 */
  checkpoint?: { taskId: string; roundId: string; roundIndex: number }
  phase: "prepared" | "applying" | "applied" | "saving" | "saved"
}
