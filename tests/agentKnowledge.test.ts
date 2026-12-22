import path from "node:path"
import fs from "node:fs"
import { randomUUID } from "node:crypto"
import iconv from "iconv-lite"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { AgentKnowledge, targetIndex } from "../src/main/agentKnowledge"
import { AgentMemory } from "../src/main/agentMemory"
import { rankTexts } from "../src/main/projectIndex"
import { verifyAgent } from "../src/main/agentVerify"
import type { Worker } from "../src/main/tools"
import { Store } from "../src/main/store"
import { ensure, sha } from "../src/main/files"
import type { MaterialKind } from "../src/shared/agentKnowledge"
import type { Project, Target } from "../src/shared/types"

let folder: string, p: Project, store: Store, knowledge: AgentKnowledge
const file = (name: string) => path.join(p.root, name)
function put(name: string, body: Buffer | string) {
  ensure(path.dirname(file(name)))
  fs.writeFileSync(file(name), body)
}
const extract = vi.fn(
  async (name: string): Promise<{ text: string; warning?: string }> => ({
    text: fs.readFileSync(name, "utf8")
  })
)
const grant = (kinds: MaterialKind[], directories = ["."], writes = false) =>
  knowledge.call(p, { action: "grant", directory: ".", directories, kinds, writes })
const context = (refs: string[] = [], query = "分析工程") =>
  knowledge.context(p, { query, refs: refs.map(file), signal: new AbortController().signal, log: () => {} })
const target = (id: string) =>
  ({
    id,
    name: id,
    project: id + "/demo.uvprojx",
    groups: [{ name: id, files: [id + "/main.c", "shared.h"] }]
  }) as Target
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(ensure(path.resolve("out/test/agentKnowledge")), "case-"))
  const root = ensure(path.join(folder, "工程"))
  p = {
    root,
    uid: randomUUID(),
    entry: root,
    file: ".",
    title: "合成工程",
    active: "APP",
    token: randomUUID(),
    targets: [target("APP"), target("IAP")],
    issues: [],
    files: ["APP/main.c", "IAP/main.c", "shared.h", "APP/passwords.txt"]
  }
  put("APP/main.c", iconv.encode("/* 温度 */\r\n#define REG_TEMP 0x0010U\r\n", "gbk"))
  put("IAP/main.c", "/* IAP */\n#define REG_TEMP 32U\n")
  put("shared.h", "#define SERIAL_BAUD 9600\n")
  put("APP/passwords.txt", "不应出现的凭据")
  put("资料/协议-V1.xlsx", "[工作表 寄存器 第 8 行] A8 REG_TEMP | B8 18")
  put("资料/硬件.docx", "[段落 2] SERIAL_BAUD = 9600")
  store = new Store(path.join(folder, "data"))
  knowledge = new AgentKnowledge(store, { extract })
  extract.mockClear()
})
afterEach(() => store.close())

it("项目问答不依赖手动授权，区分默认赋值、编码表和其他目标，默认无写权限",async()=>{
  put("APP/main.c","Sys.baudhost = DEFAULT_BAUD;\n#define DEFAULT_BAUD 2")
  put("APP/uart.c","int BaudArray[] = {1200,2400,4800};")
  p.targets[0].groups[0].files.push("APP/uart.c")
  put("APP/old.c","int baudhost = 2222;")
  put("IAP/main.c","int BaudArray[] = {1111};")
  put("APP/notes.ini","baudhost=private_config")
  put("APP/private_key.txt","baudhost=sensitive")
  put("APP/library.c","int unrelated_symbol;")
  expect((await context([],"你好")).text).toBe("")
  const answer=await context([],"这个项目的默认通讯波特率是多少")
  expect(answer.allowed).toEqual([])
  expect(answer.text).toContain("Sys.baudhost = DEFAULT_BAUD")
  expect(answer.text).toContain("1200,2400,4800")
  expect(answer.text).not.toMatch(/1111|2222|private_config|sensitive|unrelated_symbol/)
  expect(extract).not.toHaveBeenCalled()
  expect((await context([],"查文档 SERIAL_BAUD")).text).toContain("硬件.docx")
  await knowledge.call(p,{action:"autoRead",enabled:false})
  knowledge=new AgentKnowledge(store,{extract})
  expect((await context([],"波特率")).text).toBe("")
  await knowledge.call(p,{action:"autoRead",enabled:true})
  expect((await context([],"波特率")).text).toContain("Sys.baudhost")
  const manual=await grant(["code"],["APP"])
  expect(manual.autoRead).toBe(false)
  expect(manual.files).not.toContain("shared.h")
  await knowledge.call(p,{action:"revoke",id:manual.grants[0].id})
  expect((await context([],"波特率")).text).toBe("")
})

it("多串口默认值需同时看到映射表与各通道初始化",async()=>{
  const channels=Array.from({length:5},(_,i)=>"usart_init(ports["+i+"], BaudArray[config.baud"+i+"]);")
  put("APP/main.c",["uint32_t BaudArray[3] = {1200,2400,4800};",...channels].join("\n"+"// placeholder\n".repeat(120)))
  const reply=await context([],"默认波特率是多少")
  expect(reply.text).toContain("1200,2400,4800")
  for(const line of channels)expect(reply.text).toContain(line)
  expect(reply.allowed).toEqual([])
})

it("旧工程已手动撤销的范围不会因升级重新开放",async()=>{
  store.set("knowledge/"+store.key(p)+"/grants",[])
  expect((await knowledge.call(p,{action:"inspect"})).autoRead).toBe(false)
  expect((await context([],"温度")).text).toBe("")
})

it("历史优先精确定位、携带相邻定案，并能找到长消息末尾的更正",()=>{
  const title="4660 RUN 灯翻转周期"
  const hits=rankTexts(title,[{name:"甲",text:title+" A.500 ms B.1000 ms\n选 B，A 仅保留对照。",task:"甲"},
    {name:"乙",text:"RUN 灯翻转周期"}],"历史")
  expect(hits[0].task).toBe("甲")
  expect(hits[0].text).toContain("选 B")
  expect(hits[0].place).toContain("1–2 行")
  expect(hits[0].place).toContain("原词")
  expect(hits[1].place).toContain("相关词")
  const tail=rankTexts("1000 ms",[{name:"甲",text:"测".repeat(6000)+"最终确认为 1000 ms"}],"历史")
  expect(tail[0].text).toContain("最终确认为 1000 ms")
  expect(rankTexts(title,[{name:"甲",text:title+"\nA 500\nB 1000\nC 1500\nD 2000\n选 B"}],"历史")[0].text).toContain("选 B")
})

it("检索选段、自动引用携带原始表头且不混入相邻表",async()=>{
  const name="资料/协议-V1.xlsx"
  put(name,["[工作表 其他 第 1 行] A1 无关",
    "[工作表 正文 第 1 行] A1 表名（合并 A1:C1）",
    "[工作表 正文 第 2 行] A2 地址 | B2 倍率 | C2 单位",
    ...Array.from({length:110},(_,i)=>"[工作表 正文 第 "+(i+3)+" 行] A"+(i+3)+" "+(30000+i)+" | B"+(i+3)+" 0.01 | C"+(i+3)+" mA"),
    "[工作表 附表 第 1 行] A1 无关"].join("\n"))
  await grant(["office"],["资料"])
  const result=await knowledge.search(p,"30109",new AbortController().signal)
  const h=result.hits[0]
  expect((await knowledge.search(p,"寄存器地址 30109",new AbortController().signal)).hits[0].place).toContain("第 112 行")
  expect((await knowledge.search(p,"112",new AbortController().signal)).hits.some(x=>x.file===name)).toBe(false)
  const sel=await knowledge.passage(p,name,h.line,h.digest!)
  for(const text of [sel.text,(await context([],"30109")).text]){
    expect(text).toContain("A1 表名（合并 A1:C1）")
    expect(text).toContain("B2 倍率 | C2 单位")
    expect(text).toContain("A112 30109")
    expect(text).not.toContain("无关")
  }
})

it("本机历史只展示当前目标和当前导入批次",()=>{
  const key="svn/"+store.key(p)
  store.set(key+"/import","v2/")
  store.set(key+"/history/1",{rev:1,target:p.active})
  store.set(key+"/history/v2/2",{rev:2,target:"other"})
  store.set(key+"/history/v2/3",{rev:3,target:p.active})
  expect(store.cachedRevisions(p).map(r=>r.rev)).toEqual([3])
})

it("复用摘要绑定来源、授权和目的目标，过期、删除和超限均阻断",async()=>{
  const worker = {run:async()=>p} as unknown as Worker
  const memory = new AgentMemory(store,worker,knowledge)
  expect((await memory.command(p,{action:"list",global:true})).items).toEqual([])
  const grantView=await grant(["code"],["APP"])
  const confirm={action:"confirm",key:"温度",value:"0x0010",scope:"target",file:"APP/main.c",location:"第 2 行"}
  const fact=(await knowledge.call(p,confirm)).facts[0]
  const dest={...p,root:p.root+"-other",uid:randomUUID()}
  const op={action:"save",fact:fact.id,title:"检查顺序",text:"对照目标再核对来源"}
  await memory.command(p,op)
  expect((await memory.searchable(p))[0].text).toContain(op.text)
  expect(await memory.searchable(dest)).toEqual([])
  const list=await memory.command(dest,{action:"list",global:false})
  const id=list.items![0].id
  expect(JSON.stringify(list)).not.toContain(op.text)
  const preview=await memory.preview(id,dest)
  expect(preview.text).toBe(op.text)
  expect(preview.digest).not.toBe((await memory.preview(id,p)).digest)
  await expect(memory.command(p,{...op,text:"长".repeat(1201)})).rejects.toThrow("1200")
  await memory.command(p,{...op,id,text:"核对目标"})
  expect((await new AgentMemory(store,worker,knowledge).preview(id,dest)).digest).not.toBe(preview.digest)
  const old=fs.readFileSync(file(confirm.file))
  put(confirm.file,"changed")
  expect(await memory.searchable(p)).toEqual([])
  await expect(memory.preview(id,dest)).rejects.toThrow("已变化")
  put(confirm.file,old)
  await knowledge.call(p,{action:"revoke",id:grantView.grants[0].id})
  await expect(memory.preview(id,dest)).rejects.toThrow("已变化")
  expect(await memory.searchable(p)).toEqual([])
  await memory.command(undefined,{action:"forget",id})
  await expect(memory.preview(id,dest)).rejects.toThrow("已变化")
})

it("按来源重建检索，长文件引用命中行，过期、跨目标和撤权结果不可复用",async()=>{
  const query=(q:string)=>knowledge.search(p,q,new AbortController().signal)
  put("APP/main.c",iconv.encode("/* 之前的说明 */\r\n".repeat(8000)+"void ReadTemp(void) {\r\n  temp_alarm_delay = 12; // 温度延时\r\n}\r\n","cp936"))
  put("IAP/main.c","void ReadTemp(void) { /* 其他固件 */ }")
  const view=await grant(["code"],["APP","IAP","."],true)
  const first=await query("ReadTemp")
  expect(first.hits[0]).toMatchObject({file:"APP/main.c",line:8001,kind:"函数定义"})
  expect(first.hits.some(x=>x.file==="IAP/main.c")).toBe(false)
  expect((await query("温度报警延迟")).hits[0].line).toBe(8002)
  const prompt=await context([],"ReadTemp")
  expect(prompt.text).toContain("8001")
  expect(prompt.text).toContain("temp_alarm_delay")
  expect(prompt.allowed).not.toContain("APP/main.c")
  expect((await query("ReadTemp")).changed).toBe(0)
  const old=first.hits[0]
  put("APP/main.c","// ReadTemp()\n\nvoid ReadTemp(void) {}\nvoid read(void){ReadTemp();}\n")
  await expect(knowledge.passage(p,old.file,old.line,old.digest!)).rejects.toThrow("变化")
  const moved=await query("ReadTemp")
  expect(moved.changed).toBe(1)
  expect(moved.hits[0].line).toBe(3)
  expect(moved.hits.find(h=>h.line===1)?.kind).toBe("文本匹配")
  expect(moved.hits.find(h=>h.line===4)?.kind).toBe("调用候选")
  fs.unlinkSync(file("APP/main.c"))
  expect((await query("ReadTemp")).hits).toHaveLength(0)
  await knowledge.call(p,{action:"revoke",id:view.grants[0].id})
  expect((await query("SERIAL_BAUD")).hits).toHaveLength(0)
})
it("大工程自动引用保留同一函数的定义和跨文件调用，缓存损坏时明确提示",async()=>{
  put("APP/main.c","void read(void){ReadTemp();}")
  put("APP/temp.c","void ReadTemp(void) {}")
  p.files.push("APP/temp.c")
  for(let i=0;i<14;i++){
    const name="APP/other"+i+".c"
    put(name,"void unrelated"+i+"(void) {}")
    p.files.push(name)
  }
  await grant(["code"],["APP"])
  const first=await context([],"ReadTemp")
  expect(first.text).toContain("APP/temp.c")
  expect(first.text).toContain("APP/main.c")
  expect(first.text).not.toContain("unrelated")
  fs.writeFileSync(path.join(store.folder(p),"search-v1.sqlite"),"not a local index".repeat(20))
  const retry=await knowledge.search(p,"ReadTemp",new AbortController().signal)
  expect(retry.warnings.join("")).toContain("临时索引")
  expect(retry.hits.some(h=>h.file==="APP/temp.c")).toBe(true)
})
it("十六进制地址命中表格区间和十进制宏，未变更文档不重复提取",async()=>{
  put("资料/协议-V1.xlsx","[工作表 地址 第 4 行] 0x7680-0x76DF 不平衡度")
  put("APP/main.c","#define REG_IMBALANCE 30337U")
  await grant(["code","office"],["APP","资料"])
  const search=()=>knowledge.search(p,"0x7681",new AbortController().signal)
  const a=await search()
  expect(a.hits.map(h=>h.file)).toEqual(expect.arrayContaining(["资料/协议-V1.xlsx","APP/main.c"]))
  expect(a.hits.find(h=>h.kind==="地址区间")?.place).toContain("第 4 行")
  extract.mockClear()
  await search()
  expect(extract).not.toHaveBeenCalled()
})

function bindRoots(app: string, iap: string) {
  p.root = p.entry = ensure(path.join(folder, "双固件"))
  put("shared.h", "#define SERIAL_BAUD 9600\n")
  p.targets = [
    { ...target("ka"), name: "Board", project: app + "/project/Board.uvprojx", groups: [] },
    { ...target("ki"), name: "Board", project: iap + "/project/Board.uvprojx", groups: [] },
    { ...target("ga"), name: "Board", project: "CMakePresets.json", groups: [] },
    { ...target("gi"), name: "Board", project: "CMakePresets.json", groups: [] }
  ]
  p.active = "ka"
  p.product = {
    schema: 2,
    manifest: "Board.ambaiproj",
    identity: "manifest",
    name: "Board",
    chip: "AT32F423RCT7",
    model: "AMB500",
    hardwareVersion: "",
    description: "234S",
    selectionBlocked: false,
    issues: [],
    bindings: p.targets.map((t) => ({
      targetId: t.id,
      role: t.id.endsWith("a") ? "app" : "iap",
      source: "manifest"
    }))
  }
}

it.each([
  ["App工程", "Iap工程"],
  ["App", "Iap"],
  ["AMB100-TX-APP", "AMB100-TX-IAP"],
  ["Logic", "Updater"]
])("keeps unlisted headers in %s and %s scoped to their own role across toolchains", async (app, iap) => {
  bindRoots(app, iap)
  const src = app + "/user/Version.h"
  const other = iap + "/user/Version.h"
  const nested = iap + "/app/App_protocol.h"
  p.files = [src, other, nested, "shared.h"]
  put(src, "#define REG_CODE 4660")
  put(other, "#define REG_CODE 1001")
  put(nested, "#define REG_IAP 9999")
  await grant(["code"], [".", app + "/user", iap + "/user", iap + "/app"], true)
  const view = await knowledge.call(p, { action: "deep" })
  expect(view.conflicts).toHaveLength(0)
  expect(view.coverage?.find(({ file }) => file === src)?.targets).toEqual(["ka", "ga"])
  for (const name of [other, nested]) {
    expect(view.coverage?.find(({ file }) => file === name)?.targets).toEqual(["ki", "gi"])
    expect(await knowledge.writable(p, [file(name)])).toBe(false)
  }
  const prepared = await context([], "解释 Version.h")
  expect(prepared.allowed.sort()).toEqual([src, "shared.h"].sort())
  expect(prepared.text).not.toContain("1001")
  expect(prepared.text).not.toContain("9999")
  const requested = await context([other])
  expect(requested.text).toContain("其他目标，只能对照")
  expect(requested.allowed).toEqual([])
  p.active = "gi"
  expect((await context()).allowed.sort()).toEqual([other, nested, "shared.h"].sort())
  expect(await knowledge.writable(p, [file(src)])).toBe(false)
  expect(await knowledge.writable(p, [file(other)])).toBe(true)
})

it("does not promote an orphan IAP to shared context or validate its header as APP", async () => {
  bindRoots("App工程", "Iap工程")
  const fileName = "Iap工程/user/Version.h"
  put(fileName, "#define REG_TEMP 9999")
  p.files = [fileName]
  await grant(["code"], ["Iap工程/user"], true)
  const analyzed = await knowledge.call(p, { action: "deep" })
  expect(analyzed.coverage?.[0].targets).toEqual(["ki", "gi"])
  p.targets = p.targets.filter((t) => t.id.endsWith("a"))
  p.product!.bindings = p.product!.bindings.filter((b) => b.role === "app")
  const after = await context()
  expect(after.text).not.toContain("9999")
  expect(after.allowed).toEqual([])
  expect(await knowledge.writable(p, [file(fileName)])).toBe(false)
  const run = vi.fn()
  const check = await verifyAgent({
    p,
    store,
    trusted: true,
    signal: new AbortController().signal,
    files: [fileName],
    worker: { run } as unknown as Worker,
    driver: { build: async () => ({} as never), flash: async () => ({} as never) },
    log: () => {}
  })
  expect(check.summary).toContain("不属于当前目标")
  expect(run).not.toHaveBeenCalled()
  const unbound = await knowledge.call(p, { action: "deep" })
  expect(unbound.analysis?.skipped).toBe(1)
  expect(unbound.analysis?.suggestions).toHaveLength(0)
})

it("honors component ownership, cross-role conflicts and cached source reassignment", async () => {
  bindRoots("App工程", "Iap工程")
  const fileName = "shared.h"
  p.files = [fileName]
  await grant(["code"], ["."], true)
  expect((await knowledge.call(p, { action: "deep" })).analysis?.suggestions).toHaveLength(1)
  const confirmation = {
    action: "confirm",
    scope: "target",
    key: "波特率",
    value: "9600",
    file: fileName,
    location: "第 1 行"
  }
  await knowledge.call(p, confirmation)
  p.targets[1].groups = [{ name: "component", files: [], componentFiles: [fileName] }]
  p.targets[0].groups = [{ name: "wrong", files: ["Iap工程/user/Boot.h"] }]
  const updated = await knowledge.call(p, { action: "inspect" })
  expect(updated.analysis?.suggestions).toHaveLength(0)
  expect(updated.coverage?.[0].targets).toEqual(["ki"])
  expect(updated.facts[0].stale).toContain("目标")
  expect((await context()).text).not.toContain("9600")
  await expect(knowledge.call(p, confirmation)).rejects.toThrow(/目标/)
  expect(await knowledge.writable(p, [file(fileName)])).toBe(false)
  const owners = targetIndex(p)
  expect(owners.current("Iap工程/user/Boot.h")).toBe(false)
  expect(owners.current("shared.h")).toBe(false)
  expect(owners.current("docs/Shared.txt")).toBe(true)
})

it("keeps lightweight inventory local and rejects links, directory escapes, hidden state and new subdirectories", async () => {
  put(".ambai/private.c", "隐藏文件")
  const outer = ensure(path.join(folder, "outside"))
  fs.writeFileSync(path.join(outer, "out.c"), "工程外")
  fs.symlinkSync(outer, file("APP/junction"), "junction")
  fs.linkSync(path.join(outer, "out.c"), file("APP/alias.c"))
  const start = await knowledge.call(p, { action: "inspect" })
  expect(start.directories.map((d) => d.directory)).toContain("资料")
  expect(start.directories.map((d) => d.directory)).not.toContain(".ambai")
  expect(start.autoRead).toBe(true)
  expect(start.files).toContain("APP/main.c")
  expect(start.files).not.toContain("IAP/main.c")
  expect(start.files).not.toContain("APP/passwords.txt")
  expect(knowledge.permits(p,[file("APP/alias.c")])).toBe(false)
  expect(knowledge.permits(p,[file("APP/junction/out.c")])).toBe(false)
  const disabled = await knowledge.call(p,{action:"autoRead",enabled:false})
  expect(disabled.files).toEqual([])
  expect(extract).not.toHaveBeenCalled()
  expect(await context()).toMatchObject({ text: "", allowed: [] })
  await expect(context(["APP/main.c"])).rejects.toThrow(/授权/)
  await expect(grant(["code"], ["../outside"])).rejects.toThrow(/目录/)
  await grant(["code", "text"], ["APP"])
  put("APP/new/more.c", "新目录未授权")
  for (const name of [
    "../outside/out.c",
    "APP/junction/out.c",
    "APP/alias.c",
    "APP/passwords.txt",
    "APP/new/more.c",
    ".ambai/private.c"
  ])
    expect(await knowledge.permits(p, [file(name)])).toBe(false)
  expect(await knowledge.permits(p, [file("APP/main.c")])).toBe(true)
  expect(await knowledge.writable(p, [file("APP/main.c")])).toBe(false)
  expect(await knowledge.writable({ ...p, uid: randomUUID() }, [file("APP/main.c")])).toBe(false)
  expect((await context()).text).not.toContain("凭据")
})

it("only makes whole, authorized, current-target source files editable and rechecks revocations", async () => {
  const view = await grant(["code"], [".", "APP", "IAP"], true)
  const local = await context()
  expect(local.text).toContain("温度")
  expect(local.text).not.toContain("/* IAP */")
  expect(local.allowed.sort()).toEqual(["APP/main.c", "shared.h"])
  expect(local.sources?.["APP/main.c"]).toBe("/* 温度 */\r\n#define REG_TEMP 0x0010U\r\n")
  expect((await context(["IAP/main.c"])).allowed).toEqual([])
  expect(await knowledge.writable(p, [file("APP/main.c")])).toBe(true)
  expect(await knowledge.writable(p, [file("IAP/main.c")])).toBe(false)
  expect(await knowledge.writable({ ...p, active: "" }, [file("shared.h")])).toBe(false)
  put("APP/main.c", "A".repeat(60001))
  expect((await context(["APP/main.c"])).allowed).toEqual([])
  await knowledge.call(p, { action: "revoke", id: view.grants[0].id })
  expect(await knowledge.writable(p, [file("APP/main.c")])).toBe(false)
  await expect(context(["APP/main.c"])).rejects.toThrow(/未获授权/)
})

it("compares sources by target and digest, suspends edits, keeps user resolutions scoped and flags changed evidence", async () => {
  await grant(["code", "office"], [".", "APP", "IAP", "资料"], true)
  const view = await knowledge.call(p, { action: "deep" })
  expect(view.analysis?.count).toBe(5)
  expect(view.analysis?.categories).toMatchObject({ APP: 1, IAP: 1, 协议: 1, 硬件: 1 })
  expect(view.coverage).toHaveLength(5)
  expect(view.coverage?.find((s) => s.file === "资料/协议-V1.xlsx")?.version).toMatch(/^V1 · /)
  expect(view.coverage?.find((s) => s.file === "IAP/main.c")?.targets).toEqual(["IAP"])
  expect(view.analysis?.suggestions.map((s) => s.source.location)).toContain("段落 2")
  expect(view.conflicts).toHaveLength(1)
  const issue = view.conflicts[0]
  expect(issue.key).toBe("REG_TEMP")
  expect(issue.evidence.map((s) => s.value).sort()).toEqual(["0x0010", "18"])
  expect(issue.evidence.map((s) => s.source.location)).toContain("工作表 寄存器 第 8 行")
  expect((await context()).blocked).toMatch(/REG_TEMP/)
  expect((await context()).allowed).toEqual([])
  await expect(knowledge.writable(p, [file("APP/main.c")])).rejects.toThrow(/冲突/)
  const source = issue.evidence[0].source
  const input = { action: "confirm", key: issue.key, value: "0x0010", scope: "target", ...source }
  await expect(knowledge.call(p, input)).rejects.toThrow(/冲突/)
  const resolved = await knowledge.call(p, { ...input, resolve: true })
  expect(resolved.conflicts).toHaveLength(0)
  expect(resolved.facts[0].sources).toHaveLength(2)
  expect((await context()).allowed).toContain("APP/main.c")
  expect(await knowledge.writable(p, [file("APP/main.c")])).toBe(true)
  const other = await knowledge.call({ ...p, active: "IAP" }, { action: "inspect" })
  expect(other.facts).toHaveLength(0)
  expect(other.conflicts[0].evidence.map((s) => s.value).sort()).toEqual(["18", "32"])
  put("资料/协议-V1.xlsx", "[工作表 寄存器 第 8 行] A8 REG_TEMP | B8 16")
  const stale = await knowledge.call(p, { action: "inspect" })
  expect(stale.facts[0].stale).toMatch(/变化/)
  expect(stale.conflicts).toHaveLength(1)
  await expect(knowledge.writable(p, [file("APP/main.c")])).rejects.toThrow(/冲突/)
  await expect(knowledge.call(p, { ...input, resolve: true })).rejects.toThrow(/来源已变化/)
  expect((await knowledge.call(p, { action: "deep" })).conflicts).toHaveLength(0)
})

it("inherits confirmed project knowledge unless overridden and only exports selected verified sources", async () => {
  const view = await grant(["code"], [".", "APP", "IAP"])
  const entry = {
    action: "confirm",
    scope: "project",
    key: "采样周期",
    value: "共享十秒",
    file: "shared.h",
    location: "第 1 行"
  }
  const confirmed = await knowledge.call(p, entry)
  expect(fs.existsSync(file(".ambai"))).toBe(false)
  await knowledge.call(p, { ...entry, scope: "target", value: "APP 两秒" })
  const app = await context()
  expect(app.text).toContain("APP 两秒")
  expect(app.text).not.toContain("共享十秒")
  p.active = "IAP"
  knowledge = new AgentKnowledge(store, { extract })
  expect((await context()).text).toContain("共享十秒")
  const ids = [confirmed.facts[0].id]
  const saved = await knowledge.call(p, { action: "export", ids })
  const text = fs.readFileSync(file(saved.exported!), "utf8")
  expect(text).toContain("共享十秒")
  expect(text).not.toContain("APP 两秒")
  expect(text).not.toContain(view.grants[0].id)
  expect(text).not.toContain(p.root)
  expect(JSON.parse(text).facts[0].sources[0].digest).toBe(sha(fs.readFileSync(file("shared.h"))))
  put("shared.h", "/* 本地回退 */")
  expect((await context()).text).not.toContain("共享十秒")
  await expect(knowledge.call(p, { action: "export", ids })).rejects.toThrow(/来源已变化/)
  expect((await knowledge.call(p, { action: "inspect" })).facts[0].stale).toBeTruthy()
})

it("reports partial extraction and cancels an in-flight read when its directory grant is revoked", async () => {
  const view = await grant(["office"], ["资料"])
  extract.mockResolvedValueOnce({ text: "[第 2 页]\n波特率：9600", warning: "第 3 页无文本" })
  expect((await knowledge.call(p, { action: "deep" })).analysis?.issues.join()).toContain("无文本")
  let finish!: () => void
  const waiting = new Promise<void>((resolve) => {
    finish = resolve
  })
  let begin!: () => void
  const reading = new Promise<void>((resolve) => {
    begin = resolve
  })
  extract.mockImplementationOnce(async () => {
    begin()
    await waiting
    return { text: "未授权的文本" }
  })
  const pending = context(["资料/协议-V1.xlsx"])
  await reading
  await knowledge.call(p, { action: "revoke", id: view.grants[0].id })
  finish()
  await expect(pending).rejects.toThrow(/授权已改变/)
})

it("does not treat the other firmware's protocol files and layout as the active target", async () => {
  put("IAP/协议.md", "REG_TEMP = 3900")
  put("IAP/构建说明.md", "检查版本后再构建。")
  put("APP/demo.uvprojx", "示例配置")
  Object.assign(p.targets[0], {
    device: "示例芯片",
    backend: "GCC",
    flashOrigin: 0x08004000,
    flashLength: 65536
  })
  await grant(["code", "text"], ["APP", "IAP"], true)
  const analysis = await knowledge.call(p, { action: "deep" })
  expect(analysis.conflicts).toHaveLength(0)
  expect(analysis.coverage?.find((s) => s.file === "IAP/构建说明.md")).toMatchObject({
    targets: ["IAP"],
    findings: 0
  })
  const first = await context([], "检查协议")
  expect(first.text).not.toContain("3900")
  expect(first.text).not.toContain("示例芯片")
  await grant(["config"], ["APP"])
  const scoped = await context([], "检查协议")
  expect(scoped.text).toContain("示例芯片")
  expect(scoped.text).toContain("0x08004000")
})

it("cancels an in-progress deep analysis without replacing the previously completed result", async () => {
  await grant(["office"], ["资料"])
  const previous = await knowledge.call(p, { action: "deep" })
  let finish!: () => void
  const waiting = new Promise<void>((resolve) => {
    finish = resolve
  })
  let begin!: () => void
  const reading = new Promise<void>((resolve) => {
    begin = resolve
  })
  extract.mockImplementationOnce(async () => {
    begin()
    await waiting
    return { text: "未完成" }
  })
  const pending = knowledge.call(p, { action: "deep" })
  await reading
  await expect(knowledge.call(p, { action: "deep" })).rejects.toThrow(/正在分析/)
  const cancelled = await knowledge.call(p, { action: "cancel" })
  expect(cancelled.progress).toBeUndefined()
  finish()
  await expect(pending).rejects.toThrow(/已取消/)
  expect((await knowledge.call(p, { action: "inspect" })).analysis).toEqual(previous.analysis)
})
