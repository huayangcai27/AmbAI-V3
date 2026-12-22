/** 空串表示沿用当前服务默认设置。 */
export type AgentChoice = { model: string; effort: string }
export type AgentModel = { id: string; efforts: string[]; imageInput?: boolean; window?:import("./contextUsage").ModelWindow }
export type AgentExtension = { id: string; name: string; description: string; disabled?: boolean }
export type AgentCatalog = {
  account?: import("./account").Account
  company?: boolean
  retryLogin?: boolean
  loginNotice?: string
  available: boolean
  bundled?: boolean
  models: AgentModel[]
  defaultModel?: string
  defaultEffort?: string
  skills: AgentExtension[]
  mcp: AgentExtension[]
  warning?: string
}
