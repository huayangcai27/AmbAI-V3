import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, expect, it } from "vitest"
import { notebook } from "../src/main/factNotebook"
import { ensure, sha } from "../src/main/files"
import { Store } from "../src/main/store"
import type { Project } from "../src/shared/types"

const id = sha("sample"), partition = sha("target")
const data = { key: "采样\n---\r\nrate: 1", value: 100, source: [{ file: "a.c", line: 5 }] }
const body = "# 采样周期\n\n100 ms\n"
let store: Store, p: Project, dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(ensure(path.resolve("out/test")), "facts-"))
  store = new Store(path.join(dir, "local"))
  p = { uid: "sample", root: ensure(path.join(dir, "project")) } as Project
})
afterEach(() => {
  store.close()
  if (path.dirname(dir) === path.resolve("out/test") && path.basename(dir).startsWith("facts-"))
    fs.rmSync(dir, { recursive: true })
})

it("重启后从 Markdown 重建，项目和账号分区不互通，原结论保留历史", () => {
  const book = notebook(store, p, partition)
  expect(book.list()).toEqual([])
  expect(fs.existsSync(book.folder)).toBe(false)
  expect(book.put(id, data, body)).toBe(true)
  const file = path.join(book.folder, id + ".md")
  const initial = fs.readFileSync(file, "utf8")
  expect(initial.split("\n")[1]).toBe("title: " + JSON.stringify(data.key))
  expect(fs.readdirSync(p.root)).toEqual([])
  store.close()
  store = new Store(path.join(dir, "local"))
  const reopened = notebook(store, p, partition)
  expect(reopened.list()).toEqual([{ id, data, edited: false, body }])
  expect(notebook(store, { ...p, uid: "second" }, partition).list()).toEqual([])
  expect(notebook(store, p, sha("different")).list()).toEqual([])
  expect(reopened.put(id, data, body)).toBe(true)
  expect(reopened.put(id, { ...data, value: 200 }, "200 ms")).toBe(true)
  expect(reopened.list()[0]).toMatchObject({ edited: false, body: "200 ms" })
  const history = path.join(reopened.folder, ".history")
  const files = fs.readdirSync(history)
  expect(files).toHaveLength(1)
  expect(fs.readFileSync(path.join(history, files[0]), "utf8")).toBe(initial)
})

it("拒绝覆盖外部编辑、已损坏、已删除和跨作用域复制的文件", () => {
  const book = notebook(store, p, partition)
  expect(book.put(id, data, body)).toBe(true)
  const file = path.join(book.folder, id + ".md")
  const other = notebook(store, p, sha("different"))
  ensure(other.folder)
  fs.copyFileSync(file, path.join(other.folder, id + ".md"))
  expect(other.list()[0].edited).toBe(true)
  expect(other.put(id, data, body)).toBe(false)
  fs.appendFileSync(file, "人工备注")
  expect(book.list()[0]).toMatchObject({ edited: true, body: body + "人工备注" })
  expect(book.put(id, data, body)).toBe(false)
  fs.writeFileSync(file, "完全改写")
  expect(book.list()[0]).toMatchObject({ edited: true, body: "完全改写", original: { key: data.key } })
  expect(book.put(id, data, body)).toBe(false)
  expect(fs.readFileSync(file, "utf8")).toBe("完全改写")
  fs.unlinkSync(file)
  expect(book.put(id, data, body)).toBe(false)
})

it("外部重写属性或移除整段属性后，重启仍能找到原始标题和时间，登记项不包含事实值", () => {
  const book = notebook(store, p, partition)
  const original = { key: "定时器周期", time: "2026-12-19T10:00:00Z" }
  expect(book.put(id, { ...original, value: "100ms" }, body)).toBe(true)
  expect(store.get("knowledge/notebook-v1/" + sha(store.key(p)) + "/" + partition + "/" + id, null))
    .toEqual({ hash: expect.any(String), original })
  const file = path.join(book.folder, id + ".md")
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replaceAll(original.key, "人工标题"))
  expect(book.list()[0]).toMatchObject({ edited: true, original })
  fs.writeFileSync(file, "# 新标题\n完全人工改写")
  store.close()
  store = new Store(path.join(dir, "local"))
  const current = notebook(store, p, partition)
  expect(current.list()[0]).toEqual({
    id, original, edited: true, body: "# 新标题\n完全人工改写", data: undefined
  })
  expect(current.put(id, data, body)).toBe(false)
})

it("路径、大小和目录联接不得越界，拒绝硬链接", () => {
  const book = notebook(store, p, partition)
  expect(notebook(store, p, "../bad").put(id, data, body)).toBe(false)
  expect(book.put("../bad", data, body)).toBe(false)
  expect(book.put(id, data, "中".repeat(30000))).toBe(false)
  expect(book.put(id, data, body)).toBe(true)
  const dest = path.join(p.root, "link.md")
  fs.linkSync(path.join(book.folder, id + ".md"), dest)
  expect(book.list()).toEqual([])
  expect(book.put(id, data, "changed")).toBe(false)
  fs.unlinkSync(dest)
  const unsafe = notebook(store, p, sha("junction"))
  fs.symlinkSync(p.root, unsafe.folder, "junction")
  expect(unsafe.folder).toBe("")
  expect(unsafe.put(id, data, body)).toBe(false)
  expect(fs.readdirSync(p.root)).toEqual([])
})

it("单篇超限或链接异常时仅跳过该篇，其他笔记可独立读取和更新", () => {
  const book = notebook(store, p, partition)
  const huge = sha("huge"), linked = sha("linked")
  expect(book.put(huge, data, body)).toBe(true)
  expect(book.put(linked, data, body)).toBe(true)
  expect(book.put(id, data, body)).toBe(true)
  fs.writeFileSync(path.join(book.folder, huge + ".md"), "中".repeat(30000))
  fs.linkSync(path.join(book.folder, linked + ".md"), path.join(dir, "other.md"))
  expect(book.list()).toEqual([{ id, data, edited: false, body }])
  expect(book.put(huge, data, body)).toBe(false)
  expect(book.put(linked, data, body)).toBe(false)
  expect(book.put(id, data, "更新正文")).toBe(true)
  expect(book.list()[0].body).toBe("更新正文")
})

it("内存存储同样只从当前分区读取，读取后修改对象不影响笔记", () => {
  const values = new Map<string, unknown>()
  const fake = { data: "memory", key: () => "p", get: (k: string, d: unknown) => values.get(k) ?? d,
    set: (k: string, v: unknown) => values.set(k, v) } as unknown as Store
  const book = notebook(fake, p, partition)
  expect(book.folder).toBe("")
  expect(book.put(id, data, body)).toBe(true)
  const row = book.list()[0]
  ;(row.data as typeof data).value = 123
  expect(notebook(fake, p, partition).list()).toEqual([{ id, data, body, edited: false }])
})
