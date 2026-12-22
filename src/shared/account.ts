export type Account = {
  external?: boolean
  baseUrl?: string
  userId: number
  name: string
  quota: string
  tokens: { id: number; name: string }[]
  tokenId?: number
  models: string[]
  imageInputs?: Record<string,boolean>
  windows?: Record<string,import("./contextUsage").ModelWindow>
  rates?: import("./modelRates").Rates
  warning?: string
}
export type LoginInput = { username: string; password: string }
export type AccountAction =
  | { action: "external"; baseUrl: string; apiKey: string; model?: string }
  | ({ action: "login" } & LoginInput)
  | { action: "verify"; code: string }
  | { action: "refresh"; tokenId?: number }
  | { action: "logout" }
