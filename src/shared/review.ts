import type { SourceFile } from "./types"

export interface Part {
  index: number
  line: number
  before: string
  after: string
}
export interface ReviewSummary {
  id: string
  file: string
  task: string
  time: string
  digest: string
  status: "pending" | "rejected" | "draft" | "applied" | "reverted"
  origin: "local" | "codex"
  target: string
  project: string
  selected: number[]
  count: number
  result?: string
  decided?: string
  thread?: string
  turn?: string
  item?: string
  blueprint?: string
  build?: { id: string; passed: boolean; source: string }
  report?: { id: string; passed: boolean }
}
export interface Review extends ReviewSummary {
  parts: Part[]
  encoding: SourceFile["encoding"]
  eol: SourceFile["eol"]
}
export interface ReviewRequest {
  compare: [{ file: string; digest: string; instruction: string; local?: string; blueprint?: boolean }, Review]
  reviews: [{}, ReviewSummary[]]
  reviewOpen: [{ id: string }, Review]
  reviewApply: [
    { id: string; action: "reject" | "draft" | "save"; selected: number[] },
    { record: ReviewSummary; saved?: SourceFile; draft?: string }
  ]
  reviewUndo: [{ id: string }, SourceFile]
}
export function merge(parts: Part[], selected: number[]) {
  const include = new Set(selected)
  return parts.map((p) => (include.has(p.index) ? p.after : p.before)).join("")
}
