import type { Bench, Check, SavedPlan, Trace } from "./types"

export type ToolPage = "trace" | "simulation" | "history"
export interface ToolProject {
  key: string
  title: string
  root: string
}

export interface Point {
  address: number
  name: string
  scale?: number
  unit: string
  location: string
}
export interface ProtocolCatalog {
  targets: { id: string; label: string; plans: (SavedPlan & { source: "simulation" | "bench" })[] }[]
  active: string
  tables: string[]
  truncated: boolean
}
export interface ProtocolChoice {
  key: string
  target?: string
  plan?: string
  table?: string
  digest?: string
}
export interface ToolRecord {
  id: string
  time: string
  source?: { key: string; title: string; target?: string; table?: string; plan?: string }
  unit: number
  address?: number
  points: Point[]
  warnings: string[]
  trace?: Trace
  simulation?: { parameters: Bench; cases: Check[]; notRun: number; passed: boolean; observed: boolean }
}

export type ToolAction =
  | { action: "home" | "records" | "clear" }
  | { action: "catalog"; key: string }
  | { action: "table"; key: string; table: string }
  | { action: "trace"; unit: number; address?: number; protocol?: ProtocolChoice }
  | { action: "simulation"; parameters: Bench; protocol?: ProtocolChoice }
  | { action: "archive"; id: string; key: string }

export interface ToolResult {
  records?: ToolRecord[]
  projects?: ToolProject[]
  catalog?: ProtocolCatalog
  table?: { points: Point[]; warnings: string[]; digest: string }
  saved?: boolean
}
export type PublicToolRequest = { publicTools: [ToolAction, ToolResult] }
