export type SearchHit = {
  file:string;line:number;kind:string;text:string;place?:string;digest?:string;listed?:boolean;task?:string
}
export type SearchResult = {
  hits:SearchHit[];indexed:number;changed:number;skipped:number;elapsed:number;warnings:string[]
}
export const materialLabels = {
  code: "源码和头文件",
  config: "工程和编译配置",
  text: "文本和说明文档",
  office: "PDF、Word 和 Excel",
  data: "日志和 CSV"
}
export type MaterialKind = keyof typeof materialLabels
export type KnowledgeGrant = {
  id: string
  directory: string
  directories: string[]
  kinds: MaterialKind[]
  writes: boolean
  time: string
}
export type Evidence = {
  file: string
  digest: string
  location: string
  version: string
}
export type KnowledgeFact = {
  id: string
  key: string
  value: string
  target: string
  sources: Evidence[]
  time: string
  stale?: string
}
export type Suggestion = {
  key: string
  value: string
  targets: string[]
  source: Evidence
}
export type Disagreement = {
  key: string
  evidence: Suggestion[]
  impact: string
}
export type AnalyzedFile = {
  file: string
  targets: string[]
  category: string
  version: string
  findings: number
}
export type Analysis = {
  time: string
  count: number
  skipped: number
  categories: Record<string, number>
  issues: string[]
  suggestions: Suggestion[]
}
export type FactNoteView = {
  id: string
  key: string
  value: string
  unit: string
  answer: string
  time: string
  status: "verified" | "derived" | "review" | "stale" | "edited" | "conflict" | "disabled"
  sources: {file: string; line: number}[]
  aliases: string[]
  body: string
}
export type KnowledgeView = {
  notes?: FactNoteView[]
  noteFolder?: string
  autoRead: boolean
  directories: { directory: string; counts: Partial<Record<MaterialKind, number>> }[]
  warnings: string[]
  grants: KnowledgeGrant[]
  authorized: number
  files: string[]
  facts: KnowledgeFact[]
  conflicts: Disagreement[]
  analysis?: Analysis
  coverage?: AnalyzedFile[]
  exported?: string
  progress?: string
}
export type KnowledgeOp =
  | { action: "autoRead"; enabled: boolean }
  | { action: "inspect" | "deep" | "cancel" }
  | { action: "grant"; directories: string[]; directory: string; kinds: MaterialKind[]; writes: boolean }
  | { action: "revoke" | "forget"; id: string }
  | {
      action: "confirm"
      key: string
      value: string
      scope: "project" | "target"
      file: string
      location: string
      digest?: string
      resolve?: boolean
    }
  | { action: "export"; ids: string[] }
  | { action: "disableNote" | "exportNote"; id: string }
export type KnowledgeRequest = { knowledge: [KnowledgeOp, KnowledgeView] }
