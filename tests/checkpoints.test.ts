import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  CheckpointError,
  commit,
  digestFile,
  list,
  record,
  rollback,
  sha256Hex,
  verify
} from "../src/main/checkpoints"

const temps: string[] = []

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ambai-checkpoints-"))
  temps.push(root)
  const project = path.join(root, "project")
  const store = path.join(root, "store")
  fs.mkdirSync(path.join(project, "Src"), { recursive: true })
  fs.mkdirSync(store, { recursive: true })
  return { root, project, store }
}

function writeProjectFile(project: string, rel: string, bytes: Buffer | string) {
  const file = path.join(project, ...rel.split("/"))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, bytes)
}

function projectBytes(project: string, rel: string): Buffer | null {
  const file = path.join(project, ...rel.split("/"))
  return fs.existsSync(file) ? fs.readFileSync(file) : null
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe("checkpoints 改前快照与逐轮回滚", () => {
  it("连续回滚不会重新写入另一轮已经恢复的文件", () => {
    const {project,store}=setup()
    for (const name of ["a","b"]) {
      const file=name+".c"
      writeProjectFile(project,file,"before")
      record(store,project,{taskId:"t",roundId:name,files:[{file}]})
      writeProjectFile(project,file,"after")
      commit(store,project,"t",name,[{file,afterDigest:sha256Hex("after")}])
    }
    rollback(store,project,"t","b")
    expect(rollback(store,project,"t","a").restoredFiles).toEqual(["a.c"])
    expect(projectBytes(project,"b.c")?.toString()).toBe("before")
  })

  it("两轮之间的外部编辑不能被跨轮覆盖，可仅撤销最后一轮", () => {
    const {project,store}=setup(),file="a.c"
    for (const name of ["a","b"]) {
      writeProjectFile(project,file,"manual "+name)
      record(store,project,{taskId:"t",roundId:name,files:[{file}]})
      writeProjectFile(project,file,name)
      commit(store,project,"t",name,[{file,afterDigest:sha256Hex(name)}])
    }
    expect(()=>rollback(store,project,"t","a")).toThrow(/外部修改/)
    rollback(store,project,"t","b")
    expect(projectBytes(project,file)?.toString()).toBe("manual b")
  })
  it("同名同内容的不同工程、切换目标和无来源旧记录均不能误回滚", () => {
    const { root, project, store } = setup()
    const identity = { uid: "board", entry: "m.uvprojx", active: "APP" }
    const other = path.join(root, "copy")
    writeProjectFile(project, "Src/a.c", "original")
    writeProjectFile(other, "Src/a.c", "after")
    record(store, project, {taskId:"task",roundId:"r",identity,files:[{file:"Src/a.c"}]})
    writeProjectFile(project, "Src/a.c", "after")
    commit(store, project, "task", "r", [{file:"Src/a.c",afterDigest:sha256Hex("after")}], identity)
    expect(list(store, undefined, {root:other,...identity})).toHaveLength(0)
    expect(list(store, undefined, {root:project,...identity})).toHaveLength(1)
    expect(()=>rollback(store, other, "task", "r", identity)).toThrow(CheckpointError)
    expect(()=>rollback(store, project, "task", "r", {...identity,active:"IAP"})).toThrow(CheckpointError)
    expect(()=>rollback(store, project, "task", "r", identity, ["other"])).toThrow(CheckpointError)
    const file=path.join(store,"checkpoints/task/r/manifest.json")
    const manifest=JSON.parse(fs.readFileSync(file,"utf8"))
    delete manifest.projectKey
    fs.writeFileSync(file,JSON.stringify(manifest))
    expect(()=>rollback(store, project, "task", "r", identity)).toThrow(CheckpointError)
    expect(projectBytes(other, "Src/a.c")?.toString()).toBe("after")
    expect(projectBytes(project, "Src/a.c")?.toString()).toBe("after")
  })

  it("撤销新增文件后，反向安全点可再恢复该文件", () => {
    const {project,store}=setup()
    record(store,project,{taskId:"t",roundId:"r",files:[{file:"n.c"}]})
    writeProjectFile(project,"n.c","new")
    commit(store,project,"t","r",[{file:"n.c",afterDigest:sha256Hex("new")}])
    const {safetyRoundId}=rollback(store,project,"t","r")
    expect(projectBytes(project,"n.c")).toBeNull()
    rollback(store,project,"t",safetyRoundId)
    expect(projectBytes(project,"n.c")?.toString()).toBe("new")
  })
  it("多轮修改后可逐轮退回且保留 GBK/CRLF 字节一致", () => {
    const { project, store } = setup()
    const originalA = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x0d, 0x0a]) // GBK “中文\r\n”
    const originalB = Buffer.from("int b = 1;\r\n", "utf8")
    writeProjectFile(project, "Src/a.c", originalA)
    writeProjectFile(project, "Src/b.c", originalB)

    const r1 = record(store, project, { taskId: "task-1", roundId: "r1", label: "第一轮", files: [{ file: "Src/a.c" }, { file: "Src/new.c" }] })
    expect(r1.status).toBe("prepared")
    expect(r1.roundIndex).toBe(1)
    expect(r1.files.find((item) => item.file === "Src/new.c")?.beforeExists).toBe(false)

    const a1 = Buffer.from("int a = 2;\r\n", "utf8")
    const newFile = Buffer.from("int n = 0;\n", "utf8")
    writeProjectFile(project, "Src/a.c", a1)
    writeProjectFile(project, "Src/new.c", newFile)
    commit(store, project, "task-1", "r1", [
      { file: "Src/a.c", afterDigest: sha256Hex(a1), afterSize: a1.length },
      { file: "Src/new.c", afterDigest: sha256Hex(newFile), afterSize: newFile.length }
    ])
    verify(store, "task-1", "r1", { build: { id: "b1" }, versionLabel: "r1" })

    const r2 = record(store, project, { taskId: "task-1", files: [{ file: "Src/a.c" }, { file: "Src/b.c" }] })
    expect(r2.roundIndex).toBe(2)
    const a2 = Buffer.from("int a = 3;\n", "utf8")
    const b2 = Buffer.from("int b = 2;\n", "utf8")
    writeProjectFile(project, "Src/a.c", a2)
    writeProjectFile(project, "Src/b.c", b2)
    commit(store, project, "task-1", r2.roundId, [
      { file: "Src/a.c", afterDigest: sha256Hex(a2), afterSize: a2.length },
      { file: "Src/b.c", afterDigest: sha256Hex(b2), afterSize: b2.length }
    ])

    // 退回第二轮之前：a.c 回到第一轮后，b.c 回到改前，new.c 保持。
    const back2 = rollback(store, project, "task-1", r2.roundId)
    expect(back2.rolledBackRounds).toContain(r2.roundId)
    expect(projectBytes(project, "Src/a.c")?.equals(a1)).toBe(true)
    expect(projectBytes(project, "Src/b.c")?.equals(originalB)).toBe(true)
    expect(projectBytes(project, "Src/new.c")?.equals(newFile)).toBe(true)
    expect(fs.existsSync(path.join(store, "checkpoints", "task-1", back2.safetyRoundId, "manifest.json"))).toBe(true)

    // 回滚安全点可撤销回滚：退回安全点之前 = 回到第二轮后的状态。
    const undo = rollback(store, project, "task-1", back2.safetyRoundId)
    expect(undo.rolledBackRounds).toContain(back2.safetyRoundId)
    expect(projectBytes(project, "Src/a.c")?.equals(a2)).toBe(true)
    expect(projectBytes(project, "Src/b.c")?.equals(b2)).toBe(true)

    // 再退回第一轮之前：a.c 回到原始 GBK 字节，new.c 被移除，b.c 保持原始。
    const back1 = rollback(store, project, "task-1", "r1")
    expect(back1.rolledBackRounds).toContain("r1")
    expect(projectBytes(project, "Src/a.c")?.equals(originalA)).toBe(true)
    expect(projectBytes(project, "Src/new.c")).toBeNull()
    expect(projectBytes(project, "Src/b.c")?.equals(originalB)).toBe(true)
  })

  it("不依赖 Git/SVN（不读取 .svn 也不执行 svn 命令）", () => {
    const { project, store } = setup()
    writeProjectFile(project, "Src/main.c", "int main(void){return 0;}\n")
    expect(fs.existsSync(path.join(project, ".svn"))).toBe(false)
    expect(fs.existsSync(path.join(project, ".git"))).toBe(false)
    record(store, project, { taskId: "t", roundId: "r1", files: [{ file: "Src/main.c" }] })
    const changed = Buffer.from("int main(void){return 1;}\n", "utf8")
    writeProjectFile(project, "Src/main.c", changed)
    commit(store, project, "t", "r1", [{ file: "Src/main.c", afterDigest: sha256Hex(changed), afterSize: changed.length }])
    const result = rollback(store, project, "t", "r1")
    expect(result.restoredFiles).toEqual(["Src/main.c"])
    expect(projectBytes(project, "Src/main.c")?.toString("utf8")).toBe("int main(void){return 0;}\n")
    expect(digestFile(path.join(project, "Src/main.c"))).toBe(sha256Hex("int main(void){return 0;}\n"))
  })

  it("磁盘被外部修改时拒绝覆盖并返回 CHECKPOINT_CONFLICT", () => {
    const { project, store } = setup()
    writeProjectFile(project, "Src/a.c", "a0")
    record(store, project, { taskId: "t", roundId: "r1", files: [{ file: "Src/a.c" }] })
    const a1 = Buffer.from("a1", "utf8")
    writeProjectFile(project, "Src/a.c", a1)
    commit(store, project, "t", "r1", [{ file: "Src/a.c", afterDigest: sha256Hex(a1), afterSize: a1.length }])
    // 模拟 Keil 或用户改动磁盘
    writeProjectFile(project, "Src/a.c", "external")
    let caught: CheckpointError | null = null
    try {
      rollback(store, project, "t", "r1")
    } catch (err) {
      caught = err as CheckpointError
    }
    expect(caught?.code).toBe("CHECKPOINT_CONFLICT")
    expect(caught?.nextActions.length).toBeGreaterThan(0)
    expect(caught?.data?.file).toBe("Src/a.c")
    expect(projectBytes(project, "Src/a.c")?.toString("utf8")).toBe("external")
  })

  it("写入前创建失败时不写任何文件，非法路径被拒绝", () => {
    const { project, store } = setup()
    writeProjectFile(project, "Src/a.c", "a0")
    fs.mkdirSync(path.join(project, "Src", "dir.c"))
    expect(() => record(store, project, { taskId: "t", roundId: "bad", files: [{ file: "Src/a.c" }, { file: "Src/dir.c" }] })).toThrow(CheckpointError)
    expect(fs.existsSync(path.join(store, "checkpoints", "t", "bad"))).toBe(false)
    expect(() => record(store, project, { taskId: "t", roundId: "bad2", files: [{ file: "../outside.c" }] })).toThrow(CheckpointError)
    expect(() => record(store, project, { taskId: "t", roundId: "bad3", files: [] })).toThrow(CheckpointError)
    expect(() => record(store, project, { taskId: "../t", files: [{ file: "Src/a.c" }] })).toThrow(CheckpointError)
    expect(list(store, "t")).toEqual([])
  })
})
