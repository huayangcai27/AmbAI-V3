import fs from "node:fs"
import { activeHardware, coreApproval, grantCheck, inExecution, requireFreshBuild, revokeCore } from "./coreRuntime"
import path from "node:path"
import type { DecideInput, EnsureResult } from "../shared/permissions"
import type { Project } from "../shared/types"
import type { Store } from "./store"
import { current, buildKey, validateBuild } from "./build"
import { execute, type Worker } from "./tools"
import { safe, sha } from "./files"
import { decide, ensureAllowed, loadRuleFile } from "./permissions"
import type { KeilBinding, VerifiedTarget } from "./keilDriver"
import type { KeilResult } from "../shared/keilDriver"

export type TargetPort = {
  verifyTarget(binding: KeilBinding, signal?: AbortSignal): Promise<KeilResult<VerifiedTarget>>
}
export function bindingFor(p: Project): KeilBinding {
  const target = current(p)
  return { project: safe(p.root, target.project), target: target.name }
}

export async function checkedTarget(driver: TargetPort, p: Project, signal: AbortSignal, previous?: string) {
  signal.throwIfAborted()
  const binding = bindingFor(p)
  const result = await driver.verifyTarget({ ...binding, connectionId: previous }, signal)
  if (!result.ok || !result.data?.connectionId || result.data.target !== binding.target ||
      result.data.project !== binding.project || (previous && result.data.connectionId !== previous))
    throw Error(result.message || "Keil 工程、目标或连接发生变化，操作已中止")
  return result.data
}

// 只在用户发起硬件动作时读取当前连接的调试器，不以型号、进程或端口号代替探针身份。
export async function probeIdentity(signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  if (process.platform !== "win32") return ""
  const system = path.join(process.env.SystemRoot || "C:\\Windows", "System32")
  const query = "$ErrorActionPreference='Stop'; Get-CimInstance Win32_PnPEntity -Filter 'Present = TRUE' | Where-Object { $_.DeviceID -like 'USB\\VID_*' -and $_.Name -match 'CMSIS.DAP|ST.Link|ULINK|J.Link|DAPLink|AT.Link' } | Select-Object -ExpandProperty DeviceID"
  try {
    const r = await execute(path.join(system, "WindowsPowerShell/v1.0/powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-Command", query], system, { signal, timeout: 6000, limit: 8192 })
    const ids = r.text.trim().split(/\r?\n/).filter(Boolean)
    if (r.code !== 0 || ids.length !== 1 || !/^USB\\VID_[A-F\d]{4}&PID_[A-F\d]{4}\\[A-Z0-9_-]{4,128}$/i.test(ids[0])) return ""
    return ids[0]
  } catch {
    signal.throwIfAborted()
    return ""
  }
}

export interface HardwareEvidence {
  device: string
  configuration: string
  connection: string
  image: string
  firmware?:unknown
  download: boolean
}

// 纯领域测试可独立运行。应用派发只查 Rust 的本轮授权，绝不复用聊天 ID。
const grants = new WeakMap<AbortSignal, { key: string; download: boolean; debugId?: string }>()
export function revokeHardware(signal: AbortSignal) { grants.delete(signal); revokeCore() }

export async function authorizeHardware(
  input: DecideInput, signal: AbortSignal, task: boolean, details: Record<string, unknown>,
  inspect: () => Promise<HardwareEvidence>
): Promise<EnsureResult> {
  signal.throwIfAborted()
  const decision = decide(input)
  if (decision.decision === "deny") {
    revokeHardware(signal)
    return { allowed: false, decision, confirmed: false }
  }
  const check = async () => {
    const evidence = await inspect()
    if (evidence.download && input.action !== "keil.flash") {
      const flash = decide({ ...input, action: "keil.flash" })
      if (flash.decision === "deny") throw Error("调试前可能自动下载，但当前规则禁止烧录。已停止进入调试。")
    }
    const rules = input.projectRoot && loadRuleFile(input.projectRoot)
    const key = sha(JSON.stringify([input.projectRoot, input.globalMode, input.rules, rules, evidence.configuration, evidence.device]))
    signal.throwIfAborted()
    return { ...evidence, key }
  }
  try {
    const before = await check()
    const reusable = task && !!before.device && !!before.connection && !decision.ruleFileInvalid && !decision.irreversible
    const run=inExecution()
    const generation=run?.scopeGeneration??0
    if(run&&!activeHardware())throw Error("硬件动作未通过独立资源申请")
    const session=input.action==="keil.flash"?"":before.connection
    const bind=(erase:boolean)=>grantCheck(before.key,erase,before.download,session,{
      action:input.action,image:before.image,firmware:before.firmware,device:before.device,download:before.download,session,configuration:before.key
    })
    const granted=run?await bind(decision.irreversible):false
    if(run&&reusable&&granted){
      coreApproval(false,true,generation)
      return {allowed:true,decision,confirmed:false,scope:"task"}
    }
    const old = run?undefined:grants.get(signal)
    const debugId = input.action === "keil.flash" ? undefined : before.connection
    const changed = !!(old?.debugId && debugId && old.debugId !== debugId)
    if (old && (!reusable || old.key !== before.key || changed)) revokeHardware(signal)
    if (reusable && !changed && old?.key === before.key && (!before.download || old.download)) {
      if (debugId) old.debugId = debugId
      return { allowed: true, decision, confirmed: false, scope: "task" }
    }
    const result = await ensureAllowed(input, {
      ...details,
      details: [
        details.details, before.device ? "探针：" + before.device : "未能唯一识别探针，核对实际设备后仅可允许本次。",
        before.image && "已校验产物：" + before.image,
        before.download && "若选择任务授权，请确认本任务使用当前下载设置，且不会全片擦除。"
      ].filter(Boolean).join("\n")
    }, { taskGrant: reusable, checkErase: before.download })
    if (!result.allowed) { revokeHardware(signal); return result }
    const after = await check()
    if (after.key !== before.key || after.connection !== before.connection || after.image !== before.image || before.download !== after.download)
      throw Error("确认期间工程、下载配置、设备或固件已变化，操作已停止，请重新核对")
    if(run){
      const erase=result.decision.action==="keil.eraseAll"
      if(erase)await bind(true)
      coreApproval(!!result.confirmed,!erase&&result.scope==="task"&&reusable,generation)
      return result
    }
    if (result.scope === "task" && reusable) {
      grants.set(signal, { key: after.key, download: after.download, debugId })
      signal.addEventListener("abort", () => revokeHardware(signal), { once: true })
    } else revokeHardware(signal)
    return result
  } catch (error) {
    revokeHardware(signal)
    throw error
  }
}

export async function hardwareAccess(
  driver: TargetPort, store: Store, worker: Worker, p: Project, signal: AbortSignal,
  input: DecideInput, task: boolean, details: Record<string, unknown>
) {
  const t = current(p)
  const flash = input.action === "keil.flash"
  const download = flash || (input.action === "keil.enter_debug" && t.options?.utilities?.updateBeforeDebug !== false)
  let binding: KeilBinding = bindingFor(p)
  const decision = await authorizeHardware(input, signal, task, {
    ...details, project: p.title, target: t.label, details: [p.root, t.project, t.device].join(" · ")
  }, async () => {
    const file = safe(p.root, t.project.replace(/\.uvprojx$/i, ".uvoptx"))
    const options = fs.existsSync(file) ? sha(fs.readFileSync(file)) : ""
    const config = await buildKey(worker, p, signal)
    if (download && t.options?.utilities?.external) throw Error("外部下载工具的写入范围无法核对，已阻止自动下载")
    const record = download ? store.lastBuild(p) : undefined
    if (download && (!record || !record.passed || !["build", "rebuild"].includes(record.action)))
      throw Error("请先为当前目标完成一次有效构建，再下载或进入可能自动下载的调试会话")
    if(record)requireFreshBuild(p,store,record.id)
    const image = record ? await validateBuild(worker, p, record) : ""
    const device = await probeIdentity(signal)
    // UV4 命令行下载不依赖调试端口。缺少可核实的会话时只允许本次操作。
    if (!flash) binding = await checkedTarget(driver, p, signal, binding.connectionId)
    const connection = binding.connectionId ?? (device ? "UV4:" + worker.tools.uv4 : "")
    return {
      device, connection, download,
      configuration: JSON.stringify([p.uid, p.entry, p.active, p.token, config, options, worker.tools.uv4]),
      firmware:record?{id:record.id,outputs:record.outputs,target:record.target,config:record.config,source:record.source,
        utilities:t.options?.utilities,options}:undefined,
      image: record ? path.basename(image) + " · " + record.id : ""
    }
  })
  return { decision, binding }
}
