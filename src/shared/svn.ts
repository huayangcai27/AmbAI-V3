export interface Entry {
  path: string
  hash: string
  size: number
}
export interface Revision {
  rev: number
  time: string
  target: string
  message: string
  count: number
}
export interface Snapshot extends Revision {
  project: string
  files: Entry[]
}
export interface Delta {
  path: string
  kind: "A" | "M" | "D"
  current?: Entry
  previous?: Entry
}
export interface LocalInfo {
  repo: string
  head: number
  selected: number
  history: Revision[]
  changes: Delta[]
  digest: string
  currentCount: number
  url: string
  excluded: string[]
  snapshot?: Snapshot
  lastArchive?: Receipt
}
export interface ReleasePreview {
  productId?:string
  directory?:string
  submission?:string
  localOnly?: number
  rev: number
  version: string
  notes: string
  url: string
  target: string
  digest: string
  sourceCount: number
  files: Entry[]
  history: Revision[]
  artifacts: Entry[]
  buildId?: string
  testId?: string
  sourceDigest: string
  workingChanges: number
}
export interface Receipt {
  rev: number
  version: string
  url: string
  time: string
  sourceRevision: number
  digest: string
  verified: boolean
  note: string
}
export interface ArchiveCheck {
  url: string
  version: string
  serverRevision: number
  sourceRevision: number
  target: string
  notes: string
  sourceCount: number
  artifactCount: number
  digest: string
  hasReceipt: boolean
}
export interface TeamRow {
  file: string
  comparable: boolean
  base: string
  local: string
  incoming: string
  both: boolean
}
export interface TeamPreview {
  url: string
  uuid: string
  base: number
  head: number
  rows: TeamRow[]
  blocked: string[]
  stamp: string
  history: { rev: number; author: string; date: string; message: string }[]
  ticket: string
  last?: string
}
export interface TeamComparison {
  base: string
  local: string
  incoming: string | null
}
export interface VersionRequest {
  svnCheckout: [{ url: string; name: string; revision?: number }, string | null]
  svnTeamPreview: [{}, TeamPreview]
  svnTeamCompare: [{ ticket: string; file: string }, TeamComparison]
  svnTeamApply: [{ ticket: string; file?: string }, { project: import("./types").Project; summary: string }]
  svnStatus: [{ rev?: number }, LocalInfo]
  svnDiff: [
    { rev: number; file: string; digest: string },
    { original: string; candidate: string; encoding: string }
  ]
  svnSave: [{ digest: string; message: string }, LocalInfo]
  svnBackup: [{}, { path: string; rev: number } | null]
  svnImport: [{}, LocalInfo | null]
  svnRestore: [
    { digest: string; rev: number; files: string[] },
    { project: import("./types").Project; backup: number; restored: number }
  ]
  svnConfigure: [{ url: string }, string]
  svnDraftLog: [{rev:number},{version:string;notes:string;warning:string}]
  svnList: [{}, string[]]
  svnVerify: [{ version: string }, ArchiveCheck]
  svnPreview: [{ rev: number; version: string; notes: string; includeBuild: boolean }, ReleasePreview]
  svnPublish: [{ digest: string }, Receipt]
}
