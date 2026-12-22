import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { beginWrite, commit, list, record, review, rollback, rollbackScope, sha256Hex } from "../src/main/checkpoints"

const homes: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true })
})

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ambai-review49-"))
  homes.push(home)
  const store = path.join(home, "store")
  const root = path.join(home, "board")
  fs.mkdirSync(root)
  const args = [store, root, "t", "round1"] as const
  function write(file: string, bytes: string | Buffer) {
    fs.writeFileSync(path.join(root, file), bytes)
  }
  function apply(files: Record<string, string>, roundId = "round1") {
    record(store, root, { taskId: "t", roundId, files: Object.keys(files).map(file => ({ file })) })
    for (const [file, content] of Object.entries(files)) {
      beginWrite(store, root, "t", roundId, file, Buffer.from(content))
      write(file, content)
      commit(store, root, "t", roundId, [{ file, afterDigest: sha256Hex(content) }])
    }
  }
  function restore(files: string[], ticket = review(...args).ticket) {
    const choice = { files, ticket }
    const scope = rollbackScope(...args, undefined, choice)
    return rollback(...args, undefined, scope.affected.map(r => r.roundId), choice)
  }
  return { args, store, root, write, apply, restore, read: (file: string) => fs.readFileSync(path.join(root, file)) }
}

describe("qa-49 检查点审阅、选择恢复与故障恢复", () => {
  it("按文件显示各轮修改、外部修改和恢复后的差异，区分首轮与后续写入", () => {
    const f = fixture()
    f.write("a.c", "first\r\n")
    f.apply({ "a.c": "new\r\n" })
    f.apply({ "a.c": "again\r\n", "b.c": "added\n" }, "round2")
    const r = review(...f.args)
    expect(r.detail?.round).toContain("+new")
    expect(r.detail?.round).not.toContain("again")
    expect(r.detail?.rollback).toContain("-again")
    expect(r.detail?.rollback).toContain("+first")
    expect(r.files[1]).toMatchObject({ own: false, file: "b.c", restore: "remove" })
    f.write("a.c", "manual")
    const manual = review(...f.args)
    expect(manual.detail?.external).toContain("+manual")
    expect(manual.detail?.round).toContain("+new")
    expect(manual.detail?.rollback).toBeUndefined()
    expect(manual.files[0].state).toBe("external")
    expect(() => f.restore(["a.c"])).toThrow(/外部修改/)
    f.restore(["b.c"])
    expect(f.read("a.c").toString()).toBe("manual")
  })

  it("独立文件分别回滚，保持 GBK / UTF-8 BOM / CRLF / LF 原始字节", () => {
    const f = fixture()
    const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 13, 10])
    const utf8 = Buffer.from("\uFEFF样例\n")
    f.write("a.c", gbk)
    f.write("b.c", utf8)
    f.apply({ "a.c": "a\n", "b.c": "b\n" })
    const first = review(...f.args)
    expect(first.detail?.round).toContain("GBK · CRLF")
    expect(first.detail?.round).toContain("-中文")
    const second = review(...f.args, undefined, "b.c")
    expect(first.ticket).toBe(second.ticket)
    expect(second.detail?.round).toContain("UTF-8 BOM · LF")
    expect(f.restore(["a.c"]).rolledBackRounds).toEqual([])
    expect(f.read("a.c")).toEqual(gbk)
    expect(f.read("b.c").toString()).toBe("b\n")
    expect(list(f.store, "t")[0].status).toBe("partial")
    expect(review(...f.args).files[0].restore).toBe("none")
    expect(f.restore(["b.c"]).rolledBackRounds).toContain("round1")
    expect(f.read("b.c")).toEqual(utf8)
  })

  it("移除的包含关系和间接依赖仍需成组选择，独立文件可先恢复", () => {
    const f = fixture()
    f.write("source.c", '#include "../inc/A.h"\n')
    f.write("a.h", '# include <B.H>\n')
    f.write("b.h", "#define VAL 3\n")
    f.apply({ "source.c": "int n;\n", "a.h": "#pragma once\n", "b.h": "#define VAL 1\n", "free.c": "int x;\n" })
    const state = review(...f.args)
    expect(state.files[0].requires).toEqual(["a.h"])
    expect(state.files[1].requires.sort()).toEqual(["b.h", "source.c"])
    expect(() => f.restore(["source.c"])).toThrow(/依赖/)
    expect(() => f.restore(["source.c", "a.h"])).toThrow(/b.h/)
    expect(f.restore(["free.c"]).restoredFiles).toEqual(["free.c"])
    expect(f.restore(["source.c", "a.h", "b.h"]).restoredFiles).toHaveLength(3)
    expect(f.read("b.h").toString()).toBe("#define VAL 3\n")
  })

  it("宏展开无法静态判定时，禁止拆分恢复", () => {
    const f = fixture()
    f.apply({ "a.c": "#include REG_HEADER\n", "r.h": "int r;" })
    expect(() => f.restore(["r.h"])).toThrow(/依赖/)
  })

  it("预览后现场、轮次或选择异常时拒绝写入，保护全部原件", () => {
    const f = fixture()
    f.apply({ "a.c": "a", "b.c": "b" })
    const r = review(...f.args)
    expect(() => f.restore([])).toThrow(/选择/)
    expect(() => f.restore(["a.c", "a.c"])).toThrow(/重复/)
    expect(() => f.restore(["not.c"])).toThrow(/选择/)
    expect(() => review(...f.args, undefined, "../bad.c")).toThrow(/不属于/)
    f.write("b.c", "manual")
    expect(() => f.restore(["a.c"], r.ticket)).toThrow(/重新预览/)
    f.write("b.c", "b")
    f.apply({ "c.c": "c" }, "other")
    expect(() => f.restore(["a.c"], r.ticket)).toThrow(/重新预览/)
    expect(f.read("a.c").toString()).toBe("a")
    expect(f.read("c.c").toString()).toBe("c")
  })

  it("写入后、回执前退出，区分候选命中与未写入，重复操作被拒绝", () => {
    const f = fixture()
    f.write("a.c", "a0")
    f.write("b.c", "b0")
    const request = { taskId: "t", roundId: "round1", changeSetId: "job", files: [{ file: "a.c" }, { file: "b.c" }] }
    record(f.store, f.root, request)
    beginWrite(...f.args, "a.c", Buffer.from("a1"))
    f.write("a.c", "a1")
    const pending = review(...f.args)
    expect(pending.files.map(x => x.state)).toEqual(["unconfirmed", "unchanged"])
    expect(pending.detail?.round).toContain("缺少回执")
    expect(() => beginWrite(...f.args, "a.c", Buffer.from("a1"))).toThrow(/检查点与现场/)
    expect(() => record(f.store, f.root, { ...request, roundId: "again" })).toThrow(/不重复/)
    expect(f.read("a.c").toString()).toBe("a1")
    expect(f.restore(["a.c"]).restoredFiles).toEqual(["a.c"])
    expect(f.read("a.c").toString()).toBe("a0")
    expect(f.read("b.c").toString()).toBe("b0")
    expect(review(...f.args).files[0].state).not.toBe("external")
  })

  it("退出后人工编辑，不能冒充候选回执或被回滚覆盖", () => {
    const f = fixture()
    f.write("a.c", "original")
    record(f.store, f.root, { taskId: "t", roundId: "round1", files: [{ file: "a.c" }] })
    beginWrite(...f.args, "a.c", Buffer.from("proposed"))
    f.write("a.c", "manual")
    expect(() => commit(...f.args, [{ file: "a.c", afterDigest: sha256Hex("manual") }])).toThrow(/回执/)
    expect(review(...f.args).files[0].state).toBe("external")
    expect(() => f.restore(["a.c"])).toThrow(/拒绝覆盖/)
    expect(f.read("a.c").toString()).toBe("manual")
  })

  it("反向安全点中断时只报告已落盘的文件，可手动撤销已执行部分", () => {
    const f = fixture()
    f.write("a.c", "a0")
    f.write("b.c", "b0")
    f.apply({ "a.c": "a1", "b.c": "b1" })
    const rename = fs.renameSync
    const interrupted = vi.spyOn(fs, "renameSync").mockImplementation((src, dest) => {
      rename(src, dest)
      if (dest === path.join(f.root, "a.c")) throw Error("模拟丢失回执")
    })
    expect(() => f.restore(["a.c", "b.c"])).toThrow(/丢失回执/)
    interrupted.mockRestore()
    const safety = list(f.store, "t").at(-1)!
    expect(safety.kind).toBe("rollback-safety")
    const r = review(f.store, f.root, "t", safety.roundId)
    expect(r.files.map(x => x.state)).toEqual(["unconfirmed", "unchanged"])
    expect(f.read("a.c").toString()).toBe("a0")
    expect(f.read("b.c").toString()).toBe("b1")
    rollback(f.store, f.root, "t", safety.roundId, undefined, undefined, { files: ["a.c"], ticket: r.ticket })
    expect(f.read("a.c").toString()).toBe("a1")
    expect(f.read("b.c").toString()).toBe("b1")
  })

  it("发现备份损坏或硬链接时拒绝写回", () => {
    const f = fixture()
    f.write("a.c", "before")
    f.apply({ "a.c": "changed" })
    fs.writeFileSync(path.join(f.store, "checkpoints/t/round1/files/a.c"), "broken")
    expect(() => review(...f.args)).toThrow(/备份校验失败/)
    fs.linkSync(path.join(f.root, "a.c"), path.join(f.root, "alias.c"))
    expect(() => rollback(...f.args)).toThrow(/不安全/)
    expect(f.read("a.c").toString()).toBe("changed")
  })
})

