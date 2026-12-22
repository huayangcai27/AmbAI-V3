import { randomUUID } from "node:crypto"
import { afterEach, expect, it, vi } from "vitest"
import { AgentCli } from "../src/main/agentCli"
import { AgentKnowledge } from "../src/main/agentKnowledge"
import { AgentService } from "../src/main/agentService"
import { defaultOptions, type AgentTask, type SideConversation } from "../src/shared/agent"
import type { Project } from "../src/shared/types"

vi.mock("electron", () => ({ app: { getAppPath: () => process.cwd() } }))
vi.mock("../src/main/modelSession", () => ({
  ModelSession: class { gateway = { key: () => "fake" } }
}))
afterEach(() => vi.restoreAllMocks())

// 工作台只访问内存中的两个任务，不调用外部模型、读取工程、创建附件或使用真实凭据。
function fixture() {
  const p = { uid: randomUUID(), root: "private-root", entry: "private-entry", active: "app" } as Project
  const id = randomUUID(), other = randomUUID()
  const task = {
    id, entry: p.entry, target: p.active, project: p, title: "private-title", status: "waiting",
    options: { ...defaultOptions, model: "task-default", effort: "low" },
    permissionVersion: 0, historyFrom: 1, pending: [{ text: "private-queue" }],
    messages: [
      { role: "用户", text: "private-old" },
      { role: "用户", text: "主问题", selections: [{ text: "private-code" }], refs: ["private-ref"] },
      { role: "主助手", text: "主回答", attachments: [{ name: "private-file" }] },
      { role: "主助手", text: "private-log", evidence: true },
      { role: "用户", text: "/mdk_guide private-command" },
      { role: "实施", text: "private-work" }
    ]
  }
  const db = new Map<string, unknown>([
    ["agent/task/" + id, task],
    ["agent/task/" + other, { ...task, id: other, messages: [] }]
  ])
  const store = {
    data: p.root,
    get: (k: string, fallback: unknown) => structuredClone(db.get(k) ?? fallback),
    set: (k: string, value: unknown) => db.set(k, structuredClone(value)),
    saveAgent: (id: string, task: unknown, index: unknown) => {
      db.set("agent/task/" + id, structuredClone(task))
      db.set("agent/index", structuredClone(index))
    },
    key: (project: Project) => project.uid
  }
  const notify = vi.fn()
  const create = () => new AgentService({
    base: p.root, store, worker: { tools: { codex: "", python: "" } }, notify
  } as unknown as ConstructorParameters<typeof AgentService>[0])
  const service = create()
  const run = vi.spyOn(AgentCli.prototype, "run").mockResolvedValue('{"answer":"侧聊回答"}')
  const side = (action: string, args = {}) =>
    service.command(p, "agentSide", { id, action, ...args }) as Promise<SideConversation>
  return { id, other, p, create, service, side, run, notify }
}

it("分支保留有效对话，不跨工程复制授权、已清除历史、引用、待办或工具指令",async()=>{
  const {service,p,id,create,run}=fixture()
  service.index().tasks.push({id,entry:p.entry,root:p.root,uid:p.uid,target:p.active,title:"原会话",
    status:"waiting",queued:1,updated:""})
  const branch={id,action:"branch"}
  await expect(service.command({...p,root:"other"},"agentOrganize",branch)).rejects.toThrow()
  await expect(service.command(p,"agentOrganize",{id,action:"archive"})).rejects.toThrow()
  const result=await service.command(p,"agentOrganize",branch) as AgentTask
  const content=await service.command(p,"agentTask",{id:result.id}) as AgentTask
  expect(content.messages.map(m=>m.text)).toEqual(["主问题","主回答"])
  expect(JSON.stringify(content.messages)).not.toContain("private-")
  expect(content.queue).toEqual([])
  expect(content.parent).toBe(id)
  for(const action of ["pin","unread","rename","archive"])
    await service.command(p,"agentOrganize",{id:result.id,action,title:"新标题"})
  const other=create()
  expect(other.index().tasks.find(t=>t.id===result.id)).toMatchObject({pinned:true,unread:true,title:"新标题",archived:true})
  await other.command(p,"agentOrganize",{id:result.id,action:"restore"})
  expect(run).not.toHaveBeenCalled()
  await Promise.all([service.shutdown(),other.shutdown()])
})

it("只传限定对话文本，独立恢复问答，不改变主任务和其他任务", async () => {
  const { service, p, id, other, side, run, create } = fixture()
  const before = await service.command(p, "agentTask", { id })
  const result = await side("ask", { text: "追问", model: "chosen", effort: "medium" })
  expect(result.messages).toMatchObject([{ role: "用户", text: "追问" }, { role: "助手", text: "侧聊回答" }])
  const [request] = run.mock.calls[0]
  expect(request.choice).toEqual({ model: "chosen", effort: "medium" })
  expect(request.prompt).toContain("主问题")
  expect(request.prompt).toContain("主回答")
  expect(request.prompt).not.toContain("private-")
  for (const field of ["root", "images", "skills", "mcp"]) expect(request).not.toHaveProperty(field)
  expect(await service.command(p, "agentTask", { id })).toEqual(before)
  expect(await create().command(p, "agentSide", { id, action: "get" })).toEqual(result)
  expect((await side("get", { id: other })).messages).toEqual([])
  await side("ask", { text: "再问" })
  expect(run.mock.calls[1][0].choice).toEqual({ model: "task-default", effort: "low" })
  expect(run.mock.calls[1][0].prompt).toContain("侧聊回答")
})

it("拒绝跨产品、跨目标、附加资料和模型提出的执行操作", async () => {
  const { p, service, id, side, run } = fixture()
  for (const source of [undefined, { ...p, uid: randomUUID() }, { ...p, active: "iap" }])
    await expect(service.command(source, "agentSide", { id, action: "ask", text: "追问" })).rejects.toThrow("工程或目标")
  await expect(side("ask", { text: "追问", refs: ["file"] })).rejects.toThrow()
  expect(run).not.toHaveBeenCalled()
  run.mockResolvedValueOnce('{"answer":"已改","action":"change"}')
  expect(await side("ask", { text: "要求修改" })).toMatchObject({ messages: [], error: expect.any(String) })
  expect(run).toHaveBeenCalledTimes(1)
})

it.each(["主任务", "侧边对话"])("同一普通对话中并行请求，单独停止%s 不会打断另一方", async (which) => {
  const { service, run } = fixture()
  const pending = new Map<string, () => void>()
  run.mockImplementation(({ prompt, signal }) => new Promise((resolve) => {
    const side = prompt.startsWith("AmbAI · 只读侧边对话")
    const reply = side ? { answer: "侧聊回答" } : { action: "answer", answer: "主回答", plan: "", tool: "" }
    const finish = () => resolve(JSON.stringify(reply))
    pending.set(side ? "侧边对话" : "主任务", finish)
    signal.addEventListener("abort", finish, { once: true })
  }))
  const { id } = await service.command(undefined, "agentSend", {
    text: "主问题", options: defaultOptions, refs: [], attachments: [], selections: [], correct: false
  }) as AgentTask
  const ask = service.command(undefined, "agentSide", { id, action: "ask", text: "侧聊问题" })
  await expect(service.command(undefined, "agentSide", { id, action: "get" })).resolves.toMatchObject({ pending: "侧聊问题" })
  expect(pending.size).toBe(2)
  await service.command(undefined, which === "主任务" ? "agentAction" : "agentSide", { id, action: "stop" })
  expect(service.active()).toBe(true)
  pending.get(which === "主任务" ? "侧边对话" : "主任务")!()
  const side = await ask as SideConversation
  await vi.waitFor(() => expect(service.active()).toBe(false))
  const main = await service.command(undefined, "agentTask", { id }) as AgentTask
  expect(main.status).toBe(which === "主任务" ? "stopped" : "done")
  expect(main.messages.some(m => m.text.includes("侧聊"))).toBe(false)
  expect(side.messages.map(m => m.text)).toEqual(which === "主任务" ? ["侧聊问题", "侧聊回答"] : [])
})

it.each(["stop", "clear", "revoke", "shutdown"])("取消后丢弃迟到回答，隔离主任务及账号切换 · %s", async (action) => {
  const { p, id, service, side, run } = fixture()
  await side("ask", { text: "旧的追问" })
  let finish!: (raw: string) => void
  run.mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve }))
  const ask = side("ask", { text: "等待中" })
  expect((await side("get")).pending).toBe("等待中")
  expect(service.active()).toBe(true)
  await expect(side("ask", { text: "重复发送" })).rejects.toThrow("仍在回答")
  await expect(service.command(p, "agentAccount", { action: "logout" })).rejects.toThrow("任务")
  vi.spyOn(AgentKnowledge.prototype, "call").mockResolvedValue({} as never)
  const stopping = action === "shutdown" ? service.shutdown() : action === "revoke"
    ? service.command(p, "knowledge", { action, id: randomUUID() })
    : side(action)
  expect(run.mock.calls[1][0].signal.aborted).toBe(true)
  finish('{"answer":"迟到的回答"}')
  await stopping
  expect((await ask).messages.length).toBe(action === "clear" ? 0 : 2)
  expect(service.active()).toBe(false)
  expect(await service.command(p, "agentTask", { id })).toMatchObject({ status: "waiting", queue: ["private-queue"] })
  if (action === "shutdown") await expect(side("ask", { text: "新问题" })).rejects.toThrow("关闭")
  if (action === "revoke" || action === "clear") {
    await side("ask", { text: "新问题" })
    const prompt = run.mock.calls[2][0].prompt
    expect(prompt).not.toMatch(/旧的追问|侧聊回答|迟到的回答/)
    if (action === "revoke") expect(prompt).not.toMatch(/主问题|主回答/)
  }
})
