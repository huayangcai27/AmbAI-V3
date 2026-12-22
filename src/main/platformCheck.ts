import fs from "node:fs"
import path from "node:path"
import {validateBuild} from "./build"
import {compilerInventory, installedFile} from "./compilerInventory"
import {projectDependencies} from "./projectDependencies"
import {execute, type Worker} from "./tools"
import {safe,sha} from "./files"
import type {Project, Build, Target} from "../shared/types"
import type {PlatformStatus} from "../shared/product"

// keilView 会隐藏暂不支持构建的目标。只读其完整声明，不把未绑定的输出目录记录当成目标。
export function dependencyTargets(p: Project) {
  const hidden = (p.hiddenTargets ?? []).filter((t): t is Target =>
    "device" in t && "pack" in t && "toolVersion" in t && "name" in t)
  return [...p.targets, ...hidden]
}

export function checkDependencies(w:Worker, p:Project, signal:AbortSignal) {
  return projectDependencies(w, dependencyTargets(p), signal)
}

// 在设置页主动检查，单个工具失效不能遮住其他功能的诊断结果。
export async function environment(w: Worker, signal: AbortSignal) {
  const tools = w.tools
  async function check(name: string, run: () => Promise<string[] | { detail: string }>) {
    try {
      const result = await run()
      return Array.isArray(result) ? { name, issues: result } : { name, issues: [], ...result }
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
    check("Keil µVision", async () => installedFile(tools.uv4) ? [] : ["未找到 UV4.exe，请配置工具路径"]),
    check("ARM 编译器", async () => {
      const compilers = compilerInventory(tools.uv4)
      const found = Object.entries(compilers).filter(([,file]) => file).map(([chain]) => chain)
      return found.length ? { detail: "已发现 " + found.join("、") } : ["在当前 Keil 安装目录中未发现 armcc 或 armclang"]
    }),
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
    const version = t.toolVersion?.split("::")[1] || t.toolVersion || "未声明版本"
    detail += " · " + version + " · " + (t.pack || "工程未声明 Pack")
    result.bindings.push({name:(binding?.role.toUpperCase()||t.name)+" · "+t.backend,chip:t.device,level,detail})
  }
  result.issues.push(...await checkDependencies(w,p,signal))
  return result
}
