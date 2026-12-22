import path from "node:path"
import { randomUUID } from "node:crypto"
import { expect, it, vi } from "vitest"
import { AgentService } from "../src/main/agentService"
import { createWorkspace } from "../src/main/workspace"
import { defaultOptions, taskInProject, type TaskSummary } from "../src/shared/agent"
import type { Project, Target } from "../src/shared/types"
import { change, current, openTask, selectProject } from "../src/ui/agent/session"
import { get, set } from "../src/ui/store"

vi.mock("electron", () => ({ app: { getPath: () => "", getAppPath: () => process.cwd() } }))
vi.mock("../src/ui/language", () => ({ tr: (text: string) => text }))

// 同一个已存在的目录仅用于通过打开前的路径检查。测试不读写工程或真实任务库。
function fixture() {
  const root = path.resolve("tests")
  const a: Project = {
    root,
    title: "产品",
    entry: root,
    uid: randomUUID(),
    token: randomUUID(),
    active: "iap",
    targets: [{ id: "app" }, { id: "iap" }] as Target[],
    files: [],
    file: ".",
    issues: []
  }
  const b: Project = { ...a, uid: randomUUID(), token: randomUUID() }
  const task = {
    id: randomUUID(),
    title: "原项目任务",
    entry: root,
    target: a.active,
    status: "done",
    updated: "",
    queued: 0
  } satisfies TaskSummary
  const legacy = { entry: a.entry, root, title: a.title, active: "iap" }
  const saved = new Map<string, unknown>([
    ["agent/index", { projects: [legacy], tasks: [task] }],
    [
      "agent/task/" + task.id,
      {
        ...task,
        project: { ...legacy, uid: a.uid },
        messages: [{ role: "用户", text: "A 的任务内容" }],
        options: defaultOptions,
        pending: []
      }
    ]
  ])
  const store = {
    data: root,
    get: (k: string, fallback: unknown) => saved.get(k) ?? fallback,
    set: (k: string, value: unknown) => saved.set(k, value)
  }
  const worker = { tools: { codex: "", python: "" }, run: async () => b }
  const service = new AgentService({
    base: root,
    store,
    worker,
    notify: vi.fn()
  } as unknown as ConstructorParameters<typeof AgentService>[0])
  return { a, b, task, service, worker, store }
}

it("restores task identity from that task's record, never the last project at its path", async () => {
  const { a, b, service, task } = fixture()
  const summary = service.index().tasks[0]
  expect(taskInProject(summary, a)).toBe(true)
  expect(taskInProject(summary, b)).toBe(false)
  expect(service.target(a)).toBe("")
  service.remember(a)
  expect(service.target(a)).toBe("iap")
  expect(service.target(b)).toBe("")
  expect(service.target({ ...a, root: a.root + "-copy" })).toBe("")
  expect(service.target({ ...a, entry: a.entry + "-other" })).toBe("")
  service.remember(b)
  expect(service.taskProject(task.id)).toMatchObject({ uid: a.uid, target: "iap" })
  await expect(service.command(b, "agentReference", task)).rejects.toThrow("当前项目")
  await expect(service.command(undefined, "agentReference", task)).rejects.toThrow("当前项目")
  await expect(service.command(a, "agentReference", task)).resolves.toContain("A 的任务内容")
  await expect(service.command(b, "agentTask", task)).resolves.toMatchObject({ uid: a.uid })
  expect(taskInProject({ entry: "" })).toBe(true)
  expect(taskInProject({ entry: "" }, b)).toBe(false)
})

it("checks the disk identity before opening a task or handing a target to another window", async () => {
  const { b, service, worker, store, task } = fixture()
  const page = createWorkspace(
    "agent",
    {} as never,
    () => ({}) as never,
    store as never,
    worker as never,
    "",
    false,
    undefined,
    undefined,
    { remember: (p: Project) => service.remember(p) } as never
  )
  await expect(page.openHandoff(service.taskProject(task.id))).rejects.toThrow("工程身份已变化")
  expect(page.current()).toBeUndefined()
  await expect(page.openHandoff({ ...service.taskProject(task.id), uid: b.uid })).resolves.toMatchObject({
    uid: b.uid,
    active: "iap"
  })
})

it("isolates unsent drafts on a same-path replacement and leaves the old task readable", async () => {
  const { a, b, service, task } = fixture()
  const commands: string[] = []
  let project = b
  vi.stubGlobal("window", {
    ambai: {
      call: async (op: string) => {
        commands.push(op)
        if (op === "open") return project
        if (op === "agentTask") return service.command(project, op, task)
        if (op === "agentOpenTask") throw Error("工程身份已变化")
        if (op === "agentIndex") return service.index()
        if (op === "agentCatalog") return {}
        if (op === "records" || op === "closeProject") return
        throw Error(op)
      }
    }
  })
  try {
    set({ p: a })
    change({ text: "原工程草稿", refs: ["旧源码"], attachments: [{ id: "file" } as never] })
    await selectProject({ source: "recent", entry: a.entry })
    expect(current().draft).toMatchObject({ text: "", refs: [], attachments: [] })
    project = a
    await selectProject({ source: "recent", entry: a.entry })
    expect(current().draft).toMatchObject({
      text: "原工程草稿",
      refs: ["旧源码"],
      attachments: [{ id: "file" }]
    })
    project = b
    await selectProject({ source: "recent", entry: a.entry })
    await openTask(task)
    expect(current().task).toMatchObject({ id: task.id, uid: a.uid })
    expect(current().error).toContain("仍可查看历史记录")
    expect(get().p).toBeUndefined()
    expect(commands).not.toContain("select")
  } finally {
    vi.unstubAllGlobals()
  }
})
