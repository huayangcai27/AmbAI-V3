/** 改前快照与逐轮回滚的共享类型（§6.1）。 */

export type CheckpointStatus = "prepared" | "applied" | "verified" | "partial" | "rolledBack"

export type CheckpointKind = "edit" | "rollback-safety"

export interface CheckpointFileRecord {
  file: string
  beforeExists: boolean
  beforeDigest: string | null
  beforeSize: number
  afterDigest?: string | null
  /** 命令发出前持久化。只凭磁盘匹配不能推断收到了写入回执。 */
  intentDigest?: string | null
  afterSize?: number | null
  encoding?: string
  eol?: string
  backupPath?: string | null
  status?: string
}

export interface CheckpointManifest {
  version: 1
  /** 旧版未保存来源，不能把它推断为当前工程。 */
  projectKey?: string
  taskId: string
  roundId: string
  changeSetId: string
  label: string
  roundIndex: number
  seq: number
  kind: CheckpointKind
  createdAt: string
  files: CheckpointFileRecord[]
  status: CheckpointStatus
  base?: { kind: "checkpoint" | "project" | "none"; ref?: string }
  build?: Record<string, unknown>
  versionLabel?: string
  rolledBackAt?: string
}

export interface CheckpointInputFile {
  file: string
  encoding?: string
  eol?: string
}

export interface CheckpointRecordInput {
  identity?: CheckpointIdentity
  taskId: string
  roundId?: string
  changeSetId?: string
  label?: string
  roundIndex?: number
  files: CheckpointInputFile[]
}

export interface CheckpointCommitUpdate {
  file: string
  afterDigest: string
  afterSize?: number
}

export type CheckpointIdentity = Pick<import("./types").Project, "uid" | "entry" | "active">

export interface RollbackResult {
  rolledBackRounds: string[]
  safetyRoundId: string
  restoredFiles: string[]
}

export interface CheckpointSelection {
  files: string[]
  ticket: string
}

export interface CheckpointReviewFile {
  file: string
  /** 本轮或后续轮。按文件给出连续历史及盘上版本的核对结论。 */
  own: boolean
  state: "unchanged" | "confirmed" | "unconfirmed" | "external"
  restore: "create" | "replace" | "remove" | "none"
  blocked?: string
  requires: string[]
}

export interface CheckpointReview {
  ticket: string
  files: CheckpointReviewFile[]
  rounds: string[]
  detail?: {
    file: string
    round?: string
    external?: string
    rollback?: string
  }
}

export interface CheckpointSummary {
  taskId: string
  roundId: string
  roundIndex: number
  seq: number
  label: string
  status: CheckpointStatus
  kind: CheckpointKind
  createdAt: string
  files: CheckpointFileRecord[]
}
