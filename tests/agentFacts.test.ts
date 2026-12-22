import fs from "node:fs"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { afterEach,beforeEach,expect,it,vi } from "vitest"
import { AgentKnowledge,mayPreviewFacts } from "../src/main/agentKnowledge"
import { collectLines,matchesFacts } from "../src/main/agentFacts"
import { Store } from "../src/main/store"
import { ensure } from "../src/main/files"
import type {Project,Target} from "../src/shared/types"

let p:Project, store:Store, knowledge:AgentKnowledge
const source="APP/main.c"
function put(file:string,content:string) {
  ensure(path.dirname(path.join(p.root,file)))
  fs.writeFileSync(path.join(p.root,file),content)
}
function target(id:string) {
  return {id,name:id,project:id+"/project.uvprojx",groups:[{name:"user",files:[id+"/main.c"]}]} as Target
}
const query="默认通讯波特率是多少？"
const signal=new AbortController().signal
const preview=(text=query,version=1)=>knowledge.previewFacts(p,{query:text,version,signal,log:()=>{}})

beforeEach(()=>{
  const folder=fs.mkdtempSync(path.join(ensure(path.resolve("out/test/agentFacts")),"qa-"))
  const root=ensure(path.join(folder,"工程"))
  p={root,entry:root,active:"APP",title:"合成测试",uid:randomUUID(),token:randomUUID(),file:".",
    files:[source,"IAP/main.c"],targets:[target("APP"),target("IAP")],issues:[]}
  put(source,"Param.md_baud = 4;\nswitch(baud_code) {\ncase 4: return 19200;\n}\nset_baud(COM1, Param.md_baud);")
  put("APP/params.h","#define UART2_BAUD 4800U")
  put("APP/unused.c","#define OLD_BAUD 1111")
  put("APP/secret.h","#define PRIVATE_BAUD 9999")
  put("IAP/main.c","#define IAP_BAUD 230400")
  store=new Store(path.join(folder,"data"))
  knowledge=new AgentKnowledge(store,{extract:vi.fn()})
})
afterEach(()=>{store.close();vi.restoreAllMocks()})

it("只对相关问题准备精简源码，引用可追溯，追问复用经过复核的授权证据",async()=>{
  const search=vi.spyOn(knowledge,"search")
  expect(mayPreviewFacts("你好")).toBe(false)
  expect(mayPreviewFacts("不要读工程，只解释波特率")).toBe(false)
  expect(mayPreviewFacts("什么是波特率？")).toBe(false)
  expect(await preview("17 加 26 等于几")).toBeUndefined()
  expect(await preview("请查地址表中的波特率")).toBeUndefined()
  expect(search).not.toHaveBeenCalled()
  const first=(await preview())!
  expect(first.cached).toBe(false)
  expect(first.allowed).toEqual([])
  expect(first.text).toContain("Param.md_baud = 4")
  expect(first.text).toContain("case 4: return 19200")
  expect(first.text).toContain("UART2_BAUD 4800")
  expect(first.text).not.toMatch(/1111|9999|230400/)
  expect(first.citedLines.get(source)?.get(1)).toBe("Param.md_baud = 4;")
  first.citedLines.clear()
  const next=(await preview("那 COM2 呢？"))!
  expect(next.cached).toBe(true)
  expect(next.citedLines.size).toBeGreaterThan(0)
  expect(search).toHaveBeenCalledTimes(1)
  expect(await knowledge.currentFacts(p,next,signal,1)).toBe(true)
})

it("按目标、授权版本和组配置隔离，撤销后不再取证",async()=>{
  const first=(await preview())!
  expect((await preview(query,2))?.cached).toBe(false)
  p.active="IAP"
  const iap=(await preview())!
  expect(iap.text).toContain("230400")
  expect(iap.text).not.toContain("md_baud")
  expect(await knowledge.currentFacts(p,first,signal,1)).toBe(false)
  p.active="APP"
  p.targets[0].groups[0].excludedFiles=[source]
  expect(await knowledge.currentFacts(p,first,signal,1)).toBe(false)
  expect((await preview())?.text).not.toContain("md_baud")
  await knowledge.call(p,{action:"autoRead",enabled:false})
  expect(await preview()).toBeUndefined()
})

it("改写同长度来源使结果失效，不能复用上一次模型请求期间的文件",async()=>{
  const first=(await preview())!
  put("APP/params.h","#define UART2_BAUD 9600U")
  expect(await knowledge.currentFacts(p,first,signal,1)).toBe(false)
  const next=(await preview())!
  expect(next.cached).toBe(false)
  expect(next.text).toContain("9600")
  expect(next.text).not.toContain("4800")
  const time=Date.now()
  vi.spyOn(Date,"now").mockReturnValue(time+31*86400000)
  expect((await preview())?.cached).toBe(false)
})

it("重启读取本地定位，复核原件；重新检查、撤销和更正都不会沿用旧索引",async()=>{
  const first=(await preview())!
  const saved=store.get("knowledge/"+store.key(p)+"/previews-v1",[])
  expect(saved).toHaveLength(1)
  expect(JSON.stringify(saved)).not.toContain("md_baud")
  const dir=store.data
  store.close()
  store=new Store(dir)
  knowledge=new AgentKnowledge(store,{extract:vi.fn()})
  const search=vi.spyOn(knowledge,"search")
  const next=(await preview())!
  expect(next.cached).toBe(true)
  expect(next.text).toEqual(first.text)
  expect(next.scopeFingerprint).toEqual(first.scopeFingerprint)
  expect(search).not.toHaveBeenCalled()
  expect((await knowledge.previewFacts(p,{query,signal,version:1,log:()=>{},recheck:true}))?.cached).toBe(false)
  expect(search).toHaveBeenCalledTimes(1)
  knowledge.clearPreviews(p)
  expect(await knowledge.currentFacts(p,next,signal,1)).toBe(false)
  expect((await preview())?.scopeFingerprint).not.toEqual(next.scopeFingerprint)
  await knowledge.call(p,{action:"autoRead",enabled:false})
  expect(store.get("knowledge/"+store.key(p)+"/previews-v1",[])).toEqual([])
  expect(await preview()).toBeUndefined()
})

it("业务源码增删、未命中文件同长变化均重查，另一工程目标的变化不污染缓存",async()=>{
  const first=(await preview())!
  put("IAP/main.c","#define IAP_BAUD 115200")
  expect((await preview())?.cached).toBe(true)
  put("APP/unseen.h","#define MODE 1")
  expect(await knowledge.currentFacts(p,first,signal,1)).toBe(false)
  const added=(await preview())!
  expect(added.cached).toBe(false)
  const file=path.join(p.root,"APP/unseen.h")
  const original=fs.statSync(file)
  put("APP/unseen.h","#define MODE 2")
  fs.utimesSync(file,original.atime,original.mtime)
  expect(await knowledge.currentFacts(p,added,signal,1)).toBe(false)
  const changed=(await preview())!
  expect(changed.cached).toBe(false)
  fs.unlinkSync(file)
  expect(await knowledge.currentFacts(p,changed,signal,1)).toBe(false)
})

it("双向默认宏保留零基映射和赋值位置，站号使用独立的资料",async()=>{
  put(source,"Sys.addr = 17;\nSys.baudhost = UPSTREAM_BAUD_DEFAULT;\nSys.bauddown = DOWNSTREAM_BAUD_DEFAULT;\nuint32_t RatesBaud[] = {2400,9600,38400};")
  put("APP/params.h","#define UPSTREAM_BAUD_DEFAULT 2\n#define DOWNSTREAM_BAUD_DEFAULT 1")
  const facts=(await preview("那下行呢？"))!
  expect(facts.text).toContain("RatesBaud[1] = 9600")
  expect(facts.text).toContain("RatesBaud[2] = 38400")
  expect(matchesFacts("默认波特率是多少？","上行 38400，下行 9600。",facts)).toBe(true)
  expect(matchesFacts("默认波特率是多少？","上行 9600，下行 38400。",facts)).toBe(false)
  expect(matchesFacts("那下行呢？","38400 bps",facts)).toBe(false)
  expect(matchesFacts("那下行呢？","9600 bps",facts)).toBe(true)
  expect(facts.text).not.toContain("Sys.addr")
  const address=(await preview("默认站号是多少？"))!
  expect(address.text).toContain("Sys.addr = 17")
  expect(address.text).not.toContain("UPSTREAM_BAUD_DEFAULT")
})

it("禁用分支和块注释的过时值不能作为精简事实，保留原始行号",()=>{
  const values=collectLines("默认通讯波特率","#if 0\n#define OLD_BAUD 1200\n#else\n#define PORT_BAUD 38400\n#endif\n/*\n#define UNUSED_BAUD 9600\n*/")
  expect([...values]).toEqual([[4,"#define PORT_BAUD 38400"]])
})
