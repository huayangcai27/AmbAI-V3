import { create } from "zustand"
import type { StandardReport } from "../../shared/product"
import type { Project } from "../../shared/types"
import { get, invoke } from "../store"

type Scan = { token: string; result?: StandardReport; error: string }
export const standardScan = create<Scan>(() => ({ token: "", error: "" }))

// 不阻塞工程打开。若用户换了工程或再次刷新，迟到的报告不能覆盖当前结果。
let revision = 0
export async function checkStandard(p: Project) {
  const check = ++revision
  const current = () => revision === check && get().p?.token === p.token
  standardScan.setState({ token: p.token, result: undefined, error: "" })
  try {
    const result = await invoke("standard", {}, p.token)
    if (current()) standardScan.setState({ result })
  } catch (e) {
    if (current()) standardScan.setState({ error: String(e).replace(/^.*?'next:command': (Error: )?/, "") })
  }
}
