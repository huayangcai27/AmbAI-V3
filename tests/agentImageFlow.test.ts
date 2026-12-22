import { randomUUID } from "node:crypto"
import { afterEach, expect, it, vi } from "vitest"
import { AgentService } from "../src/main/agentService"
import { AgentCli } from "../src/main/agentCli"
import { Attachments } from "../src/main/attachments"
import { defaultOptions, type AgentTask } from "../src/shared/agent"

vi.mock("electron", () => ({
  app: { getAppPath: () => process.cwd() },
  shell: {},
  safeStorage: {},
  powerMonitor: { getSystemIdleTime: () => 100 }
}))
vi.mock("../src/main/modelSession", () => ({
  ModelSession: class {
    gateway = { key: () => "local", account: () => undefined }
  }
}))

let service: AgentService | undefined
afterEach(async () => {
  await service?.shutdown()
  service = undefined
  vi.restoreAllMocks()
})

// 只替换持久层、附件读取和模型传输，实际走发送、接待、附件收集与角色回答链路。
function fixture() {
  const db = new Map<string, unknown>()
  const set = (key: string, value: unknown) => db.set(key, structuredClone(value))
  const store = {
    data: "memory",
    key: () => "global",
    set,
    get: (key: string, value: unknown) => structuredClone(db.get(key) ?? value),
    saveAgent: (id: string, task: unknown, index: unknown) => {
      set("agent/task/" + id, task)
      set("agent/index", index)
    }
  }
  service = new AgentService({
    base: "memory",
    store,
    worker: {
      tools: { codex: "", python: "" },
      run: async () => {
        throw Error("未预计的工程操作")
      }
    },
    notify: vi.fn()
  } as unknown as ConstructorParameters<typeof AgentService>[0])
  const imageId = randomUUID()
  vi.spyOn(Attachments.prototype, "read").mockImplementation(async (id: string) => ({
    attachment: {
      id,
      name: "截图-20261221-090506.png",
      kind: "image" as const,
      size: 1024,
      preview: "data:image/png;base64,AAAA"
    },
    text: "",
    image: "/tmp/shot.png"
  }))
  const calls: Parameters<AgentCli["run"]>[0][] = []
  vi.spyOn(AgentCli.prototype, "run").mockImplementation(async (args) => {
    calls.push(args)
    if (args.prompt.includes("接待决策"))
      return JSON.stringify({ mode: "context", title: "编译报错", topic: 0, corrects: 0, answer: "" })
    return "从截图看 main.c 第 42 行未定义 flag。"
  })
  const send = (patch: Record<string, unknown>) =>
    service!.command(undefined, "agentSend", {
      companion: true,
      text: "",
      options: defaultOptions,
      refs: [],
      attachments: [],
      selections: [],
      correct: false,
      ...patch
    }) as Promise<AgentTask>
  return { calls, imageId, send }
}

it("纯图片消息不要求文字，接待轮与回答轮都携带图片", async () => {
  const { calls, imageId, send } = fixture()
  const task = await send({ attachments: [{ id: imageId }] })
  expect(task.title).toBe("图片消息")
  await vi.waitFor(() => expect(service!.active()).toBe(false))
  const done = (await service!.command(undefined, "agentTask", { id: task.id })) as AgentTask
  expect(done.status).toBe("done")
  expect(done.messages.findLast((m) => m.role === "主助手")?.text).toContain("flag")
  const reception = calls.find((args) => args.prompt.includes("接待决策"))
  const answer = calls.find((args) => !args.prompt.includes("接待决策"))
  expect(reception?.images).toEqual(["/tmp/shot.png"])
  expect(answer?.images).toEqual(["/tmp/shot.png"])
  expect(answer?.prompt).toContain("只附了图片")
  expect(done.messages.findLast((m) => m.role === "用户")?.attachments?.[0]?.kind).toBe("image")
})

it("没有文字也没有附件时拒绝发送", async () => {
  const { send } = fixture()
  await expect(send({})).rejects.toThrow(/请输入要求或添加图片/)
})
