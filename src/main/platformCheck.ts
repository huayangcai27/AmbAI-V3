import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import {checkArmcc, validateBuild} from "./build"
import {execute, type Worker} from "./tools"
import {safe,sha} from "./files"
import type {Project, Build} from "../shared/types"
import type {PlatformStatus} from "../shared/product"

/** UVSOCK 端口探测（Keil Edit → Configuration → Other → UVSOCK Enabled，默认 4823）。 */
export function probeUvsockPort(port = 4823, host = "127.0.0.1", timeout = 600): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port })
    const done = (value: boolean) => {
      socket.removeAllListeners()
      socket.destroy()
      resolve(value)
    }
    const timer = setTimeout(() => done(false), timeout)
    socket.once("connect", () => {
      clearTimeout(timer)
      done(true)
    })
    socket.once("error", () => {
      clearTimeout(timer)
      done(false)
    })
  })
}

export async function probePlatform(w:Worker,_chain:string,signal:AbortSignal,custom=false) {
  const issues:string[]=[]
  const uv=w.tools.uv4
  const pack=path.join(process.env.CMSIS_PACK_ROOT||path.join(process.env.LOCALAPPDATA||"","Arm/Packs"),
    "ArteryTek/AT32F423_DFP/2.0.9/ArteryTek.AT32F423_DFP.pdsc")
  if(!custom&&!fs.existsSync(pack))issues.push("未找到 AT32F423 DFP 2.0.9")
  try{
    if(!uv||!fs.existsSync(uv))throw Error()
    await checkArmcc(path.resolve(path.dirname(uv),"../ARM/ARMCC/bin/armcc.exe"),signal)
  }catch{issues.push("未核实 µVision 或 AC5 build 960")}
  const listening=await probeUvsockPort()
  if(!listening)issues.push("UVSOCK 未开启或 Keil 未运行（Edit → Configuration → Other → 勾选 UVSOCK Enabled，端口 4823，重启 Keil）")
  signal.throwIfAborted()
  return issues.sort()
}

// 在设置页主动检查，单个工具失效不能遮住其他功能的诊断结果。
export async function environment(w: Worker, signal: AbortSignal) {
  const tools = w.tools
  async function check(name: string, run: () => Promise<string[]>) {
    try {
      return { name, issues: await run() }
    } catch (e) {
      signal.throwIfAborted()
      return { name, issues: [e instanceof Error ? e.message : "检查失败"] }
    }
  }
  async function version(exe: string, label: string, pattern: RegExp) {
    if (!path.isAbsolute(exe) || !fs.existsSync(exe)) return ["缺少 " + label]
    const result = await execute(exe, ["--version"], path.dirname(exe), { timeout: 10000, signal })
    return result.code === 0 && pattern.test(result.text) ? [] : [label + " 版本检查失败"]
  }
  return Promise.all([
    check("工程解析、附件与回放", () => w.run<string[]>("environment", {}, signal)),
    check("Agent 执行工具", () => version(tools.codex, "Codex CLI", /^codex-cli /)),
    check("Keil UVSOCK 调试通道", async () => {
      const listening = await probeUvsockPort()
      return listening
        ? []
        : ["UVSOCK 未监听 127.0.0.1:4823；请在 Keil 的 Edit → Configuration → Other 勾选 UVSOCK Enabled 并重启 Keil"]
    }),
    check("AT32F423 · Keil", () => probePlatform(w, "AC5", signal)),
    check("SVN 版本管理", async () => {
      if (!tools.svn) return ["请选择 SVN 命令行客户端"]
      const items = ["svnadmin.exe", "svnlook.exe", "svnmucc.exe"]
      const missing = items.filter(file => !fs.existsSync(path.join(path.dirname(tools.svn), file)))
      return [...await version(tools.svn, "SVN", /^svn,/i), ...missing.map(file => "同目录缺少 " + file)]
    })
  ])
}

export async function platform(w:Worker,p:Project,last:(p:Project)=>Build|undefined,signal:AbortSignal){
  const result:PlatformStatus={issues:[],bindings:[],checked:0}
  const lock=safe(p.root,".ambai/asset-lock.yaml")
  if(fs.existsSync(lock)){
    const data=JSON.parse(fs.readFileSync(lock,"utf8"))
    if(data.schema!==1||data.projectId!==p.uid||data.chip!==p.product?.chip)
      throw Error("资源锁与产品不一致")
    result.sdk=data.sdk.family+" · "+data.sdk.sdk
    for(const [name,expected] of Object.entries(data.roleConfiguration)){
      const file=safe(p.root,name)
      if(!fs.existsSync(file)||sha(fs.readFileSync(file))!==expected)result.issues.push("锁定配置已变化 · "+name)
      result.checked++
    }
    for(const [role,chains] of Object.entries(data.dependencies)){
      const paths=new Set(Object.values(chains as Record<string,string[]>).flat())
      for(const name of paths){
        const file=role+"/libraries/"+name
        if(!fs.existsSync(safe(p.root,file)))result.issues.push("缺少依赖 · "+file)
      }
      result.checked+=paths.size
    }
  }
  for(const t of p.targets){
    signal.throwIfAborted()
    const scope={...p,active:t.id}
    const binding=p.product?.bindings.find(b=>b.targetId===t.id)
    const b=last(scope)
    let level=t.device?"L1":"L0", detail=t.device?"已识别，尚无匹配构建":"未确定芯片"
    if(b&&t.device){
      try{
        await validateBuild(w,scope,b)
        level="L2"
        detail="已复核构建 · "+new Date(b.time).toLocaleString("zh-CN")
      }catch(e){detail=e instanceof Error?e.message:"构建待核对"}
    }
    result.bindings.push({name:(binding?.role.toUpperCase()||t.name)+" · "+t.backend,chip:t.device,level,detail})
  }
  if(p.targets.some(t=>t.device&&/^AT32F423[CR]CT7$/.test(t.device))){
    result.issues.push(...await probePlatform(w,"AC5",signal))
  }
  return result
}
