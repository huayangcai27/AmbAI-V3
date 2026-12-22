// 产品按角色分组。构建、编辑与历史继续使用原生目标 ID。
export type Role = "app" | "iap"

// 只调整选择器中的显示名，不改写原生目标名、配置或构建命令。
export function roleLabel(product: Product | undefined, target: { id: string; label: string }) {
  const role = product?.bindings.find((b) => b.targetId === target.id)?.role
  if (!role || !product?.bindings.some((b) => b.role !== role)) return target.label
  if (target.label.toLowerCase().split(/[^a-z0-9]+/).includes(role)) return target.label
  return role.toUpperCase() + " · " + target.label
}

export interface Binding {
  role: Role
  targetId: string
  source: "manifest" | "preset" | "path"
  primary?: boolean
  release?: boolean
}
export interface Product {
  schema: 0 | 1 | 2
  manifest: string
  identity: "manifest" | "legacy" | "path"
  name: string
  model: string
  chip: string
  description: string
  hardwareVersion: string
  bindings: Binding[]
  selectionBlocked: boolean
  identityBlocked?: boolean
  issues: string[]
}
export type Category = "entry" | "structure" | "version" | "partition" | "compiler" | "handoff" | "delivery"
export interface Finding {
  level: "error" | "warning" | "info"
  category: Category
  path: string
  message: string
  action: string
  role?: Role
  missingInclude?: string
  unlisted?: string[]
  modbusFiles?: string[]
}
export interface Firmware {
  role: Role
  code?: number
  version?: number
  source?: string
  legacy?: boolean
  buildCode?: number
  development?: number
}
export interface Proposal {
  file: string
  destination?: string
  reason: string
  kind: "move" | "review" | "preserve"
}
export interface StandardReport {
  firmware: Firmware[]
  findings: Finding[]
  proposals: Proposal[]
  drawings: string[]
  drawingError?: string
  workingCopy: boolean
  scripts: string[]
  checkedAt: string
}
export interface Protection {
  digest: string
  files: number
  bytes: number
}
export interface CopyRecord extends Protection {
  id: string
  folder: string
  time: string
}
export interface ProductOptions {
  name: string
  model: string
  chip: string
  description: string
  hardwareVersion?: string
  primary?: Partial<Record<Role, string>>
}
export interface ProductDraft {
  manifest: string
  text: string
  digest: string
}
export interface StagedProduct {
  entry: string
  files: number
  skipped: string[]
}
export interface NewProduct {
  stamp?:string; modules?:string[]; cpuHz?:string; mature?:boolean
  id:string; model:string; code:string; description:string; board:string; chip:string; roles:string
  chain:string; boot:string; gap:string; app?:string; iap?:string; periodic:boolean; crc:boolean
  origin:string; files:string[]; sourceKey?:string; digest?:string
}
export interface CreationPlan {
  pack:string
  issues?:string[]
  folder:string; files:string[]; package:string; partitions:string[]; digest:string; entry?:string
}
export interface DeviceProfile {
  chip:string;core:string;pack:string;stamp:string;flash:number;ram:number;fp:boolean
  supported:boolean;examples:string[];startup:string[]
}
export interface Diagram {
  mode:number
  network?:{mode:string;netCount:number;counts:Record<string,number>;issueCount:number
    crossings:{name:string;pages:string[];via:string[];endpoints:string[]}[]
    issues:{level:string;kind:string;page:string;text:string}[]}|null
  chip:string; revision?:string; role:string; warnings:string[]
  pages:{name:string;cached:boolean;components:number;nets:number;mcus:string[]}[]
  rows:{id:string;pin:string;state:string;confirmed:boolean
    pads:{page:string;part:string;pad:string;function:string;net:string;package:string;neighbors:string[]
      direction?:string;projectNet?:string;endpoints?:string[]}[]
    refs:{signal:string;port:string;pin:string;uses:string[]}[]}[]
  params:{where:string;name:string;value:string;line:string;rule?:{min:number;max:number;unit:string}}[]
}
export interface Delivery {
  ticket:string; revision:number; stem:string; blocks:string[]; hardware:string
  history:import("./svn").Revision[]
  inputs:{role:string;tool:string;bytes:number;start:number;version?:number;replay?:string}[]
  outputs:{file:string;bytes:number;hash:string}[]
  traceWarning?:string
  issued?:number
}
export interface FieldInput {
  where:string;name:string;value:string;min:number;max:number;unit:string;ticket?:string
}
export interface FieldResult {
  ticket:string;file:string;line:number;before:string;after:string;prior:string;modules:string[];limit:boolean;saved?:boolean
}
export interface PlatformStatus {
  issues:string[];sdk?:string;checked:number;bindings:{name:string;chip:string;level:string;detail:string}[]
}
export interface MigrationPlan {
  digest: string
  destination: string
  manifest: string
  files: number
  moves: number
  adapted: string[]
  paths: Record<string, string>
  excluded: Record<string, string>
  targets: string[]
}
export interface MigrationResult {
  entry: string
  destination: string
  files: number
  targets: string[]
}
export interface MigrationCheck {
  chain: string
  builds: string[]
  verdict: string
  passed: number
  total: number
  detail: string
}
export type ProductRequest = {
  migrationLast: [{}, MigrationResult | null]
  migrationPreview: [{ id: string; options: ProductOptions; name: string }, MigrationPlan]
  migrationApply: [{ digest: string }, MigrationResult]
  migrationCheck: [{ entry: string }, MigrationCheck[]]
  copyRecover: [{ id: string; name: string }, { destination: string; files: number }]
  platform:[{},PlatformStatus]
  projectDependencies:[{},string[]]
  fieldChange: [FieldInput,FieldResult]
  productSource: [{origin:string}, {sourceKey:string;files:string[];name:string}|null]
  projectCreate: [NewProduct,CreationPlan|null]
  deviceCatalog:[{pick?:boolean},{devices:DeviceProfile[];unreadable:string[]}|null]
  schematic: [{upload?:boolean;revision?:string;confirm?:string;mode?:number},Diagram|null]
  delivery: [{ticket?:string;notes?:string},Delivery]
  productDraft: [{ options: ProductOptions }, ProductDraft]
  productStage: [{ options: ProductOptions; digest: string; id: string }, StagedProduct]
  standard: [{}, StandardReport]
  copyPreview: [{}, Protection]
  copyCreate: [{ digest: string }, CopyRecord]
  copyVerify: [{ id: string }, CopyRecord]
  copyHistory: [{}, CopyRecord[]]
}
