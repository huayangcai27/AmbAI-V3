import type { AgentEdit } from "../shared/agentChanges"
import type { KeilResult } from "../shared/keilDriver"
import { sha } from "./files"

// 仅在同工程、同目标、现场未变化且用户明确继续时复用。纠正要求重新规划。
export class KeilIteration {
  readonly observations: string[] = []
  private readonly actions = new Map<string,number>()
  private readonly candidates = new Set<string>()
  private count = 0
  private last = ""
  private inspecting = false
  private failedBuild = false
  private readonly points = new Map<number, string>()

  state(){
    return {observations:this.observations,actions:[...this.actions],candidates:[...this.candidates],
      count:this.count,last:this.last,inspecting:this.inspecting,failedBuild:this.failedBuild,points:[...this.points]}
  }
  restore(value:unknown){
    if(!value)return
    const v=value as ReturnType<KeilIteration["state"]>
    this.count=v.count
    this.last=v.last
    this.failedBuild=v.failedBuild
    this.inspecting=v.inspecting
    for(const [k,n] of v.actions)this.actions.set(k,n)
    for(const key of v.candidates)this.candidates.add(key)
    for(const [k,n] of v.points)this.points.set(k,n)
    this.observations.push(...v.observations)
    this.append({恢复:"历史观察只作线索。须重新核对调试状态，禁止重复已发出的下载、写入或运行命令。"})
  }
  observe(entry:object){this.step();this.append(entry)}
  private append(entry: object) {
    const json = JSON.stringify(entry)
    const body = json.length <= 6000 ? json : json.slice(0,5950) + "…（本次结果已截短）"
    this.observations.push(body)
    while (this.observations.join("").length > 32000) this.observations.shift()
  }

  private step() {
    if (++this.count > 32) throw Error("本次已执行 32 步，暂停后续操作。请核对最近的工具结果和未完成项。")
  }

  beforeTool(name: string,args: Record<string,unknown> | undefined,clean: boolean) {
    this.step()
    if (name === "keil_build" && args?.action === "clean" && !clean)
      throw Error("本次未要求清理构建目录，未执行。")
    if (this.failedBuild && !["keil_read_build_log","keil_status","keil_exit_debug"].includes(name))
      throw Error("编译失败后源码还没有修复，已停止重复构建和后续操作。")
    const key = JSON.stringify([name,Object.entries(args ?? {}).sort(([a],[b]) => a.localeCompare(b))])
    // 不因模型改写说明或参数顺序而重复下载同一份固件；同一结果的循环也有上限。
    const times = (this.actions.get(key) ?? 0) + 1
    if (times > 3 || (name === "keil_flash" && times > 1))
      throw Error("未取得新的修复进展，已停止重复执行 " + name + "。")
    this.actions.set(key,times)
  }

  recordTool(name: string,args: Record<string, unknown> | undefined,result: KeilResult,reference?:string) {
    if (result.state === "debugging" || (name === "keil_enter_debug" && result.ok)) this.inspecting = true
    else if (name === "keil_exit_debug" && result.ok) this.inspecting = false
    const evidence=result.data as {breakpoint?:{number:number;address:string;enabled:boolean};pc?:string} | undefined
    if (result.ok && name==="keil_set_breakpoint") {
      const point=evidence?.breakpoint
      if (!point?.enabled || !Number.isInteger(point.number) || !/^0x[0-9a-f]{1,8}$/i.test(point.address))
        throw Error("断点未启用或地址无法核实，未继续运行。")
      this.points.set(point.number,point.address)
    }
    if (result.ok && name==="keil_clear_breakpoint") {
      const id=String(args?.identifier)
      for(const [number,address] of this.points) {
        if (/^0x/i.test(id) ? Number(address)===Number(id) : number===Number(id)) this.points.delete(number)
      }
    }
    if (result.ok && name==="keil_exit_debug") this.points.clear()
    let stoppedAt: string | undefined
    if (result.ok && name==="keil_run" && args?.waitMs !== undefined) {
      const pc=evidence?.pc
      if (!pc || !/^(?:0x[0-9a-f]{1,8}|\d{1,10})$/i.test(pc) || Number(pc)>0xffffffff)
        throw Error("没有可靠的暂停地址，未继续采集。")
      const match=[...this.points.values()].find(address=>(Number(address)&~1)===(Number(pc)&~1))
      if (this.points.size && !match) throw Error("暂停地址 "+pc+" 与本次设置的断点不符，未继续采集。")
      stoppedAt=match ? "暂停位置与断点地址 "+match+" 相符，停止原因未核实" : "仅确认暂停，未核对断点"
    }
    this.append({step:this.count,tool:name,evidence:reference,args,stoppedAt,result})
    if (result.error_code === "UV4_BUILD_FAILED") this.failedBuild = true
    else if (!result.ok) throw Error(name + " 未完成，已停止后续操作。" + result.message)
    const signature = JSON.stringify([name,args,result.state,result.data])
    if (this.last === signature) throw Error(name + " 连续返回相同结果，已暂停。请核对运行条件和任务目标。")
    this.last = signature
  }

  beforeChange(edits: AgentEdit[]) {
    this.step()
    if (this.inspecting) throw Error("仍在调试中，未修改代码。请先退出调试再构建。")
    const key = sha(JSON.stringify(edits.map(e=>[e.file,e.after]).sort(([a],[b])=>a.localeCompare(b))))
    if (this.candidates.has(key) || this.candidates.size >= 4)
      throw Error("候选重复或已完成四轮修改，暂停进一步写入。请核对最新诊断和检查点。")
    this.candidates.add(key)
    this.actions.clear()
    this.last = ""
  }

  recordVerification(files: string[], verification: { passed:boolean; summary:string; diagnostics?:unknown }, isolated: boolean,evidence?:string) {
    this.failedBuild = !verification.passed
    this.append({step:this.count,evidence,files,isolated,verification})
  }

  get unresolved() { return this.failedBuild }
}

// 隔离候选每次从同一原件重建，保持应用时的 SVN、摘要和票据核验，不直接改动上一次副本。
export function combinedEdits(previous: AgentEdit[],next: AgentEdit[]) {
  const merged=new Map<string,AgentEdit>(previous.map(({file,before,after})=>[file,{file,before,after}]))
  for(const edit of next) {
    const prior=merged.get(edit.file)
    if(prior && prior.after!==edit.before) throw Error("隔离候选原文不匹配，未创建下一版副本。")
    const before=prior?.before ?? edit.before
    if(before===edit.after) merged.delete(edit.file)
    else merged.set(edit.file,{file:edit.file,before,after:edit.after})
  }
  return [...merged.values()]
}
