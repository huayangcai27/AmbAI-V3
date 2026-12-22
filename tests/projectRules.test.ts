import fs from "node:fs"
import path from "node:path"
import iconv from "iconv-lite"
import { expect, it } from "vitest"
import { ensure } from "../src/main/files"
import { readProjectRules, saveProjectRules } from "../src/main/projectRules"
import type { Project } from "../src/shared/types"

function fixture() {
  const dir = ensure(path.resolve(process.env.AMBAI_TEST_DIR || "out/test/projectRules"))
  const base = fs.mkdtempSync(path.join(dir, "case-"))
  const root = fs.realpathSync.native(ensure(path.join(base, "工程")))
  const p: Project = {
    root, uid: "test", entry: root, file: ".", title: "测试", targets: [],
    files: ["main.c"], issues: [], token: "current", active: ""
  }
  const folder = path.join(root, ".ambai")
  const file = path.join(folder, "AGENTS.md")
  const backup = path.join(base, "backups")
  const save = (digest: string | null, text: string) => saveProjectRules(p, backup, { digest, text })
  return { p, folder, file, backup, save }
}

it("only creates the fixed file on explicit save and leaves the project's file list unchanged", () => {
  const { p, folder, file, backup, save } = fixture()
  expect(readProjectRules(p)).toBeNull()
  expect(() => saveProjectRules(p, backup, { digest: null, text: "草稿", file: "../AGENTS.md" })).toThrow()
  expect(() => save(null, "无效\0文本")).toThrow()
  expect(fs.existsSync(folder)).toBe(false)
  const saved = save(null, "# 约定\n")
  expect(saved).toMatchObject({ file: ".ambai/AGENTS.md", text: "# 约定\n", encoding: "UTF-8" })
  expect(readProjectRules(p)).toEqual(saved)
  expect(p.files).toEqual(["main.c"])
  expect(() => save(null, "同名新建")).toThrow(/已变化/)
  expect(fs.readFileSync(file, "utf8")).toBe("# 约定\n")
  expect(fs.existsSync(backup)).toBe(false)
})

it("rejects a changed or removed file and a blocked project identity", () => {
  const { p, file, save } = fixture()
  const { digest } = save(null, "原文")
  fs.writeFileSync(file, "外部修改")
  expect(() => save(digest, "草稿")).toThrow(/已变化/)
  expect(fs.readFileSync(file, "utf8")).toBe("外部修改")
  fs.unlinkSync(file)
  expect(() => save(digest, "草稿")).toThrow(/已变化/)
  p.product = { identityBlocked: true } as Project["product"]
  expect(() => save(null, "草稿")).toThrow(/工程身份/)
  expect(fs.existsSync(file)).toBe(false)
})

it.each(["utf8", "gbk"])("preserves %s encoding, CRLF and a verified original backup", (encoding) => {
  const { p, folder, file, backup, save } = fixture()
  const bytes = (s: string) => iconv.encode((encoding === "utf8" ? "\uFEFF" : "") + s, encoding)
  ensure(folder)
  const before = bytes("原始规则\r\n")
  fs.writeFileSync(file, before)
  const saved = save(readProjectRules(p)!.digest, "修改规则\n")
  expect(saved.eol).toBe("CRLF")
  expect(fs.readFileSync(file)).toEqual(bytes("修改规则\r\n"))
  expect(fs.readFileSync(path.join(backup, fs.readdirSync(backup)[0], ".ambai/AGENTS.md"))).toEqual(before)
})

it("blocks hard links and a redirected .ambai directory even inside the same project", () => {
  const { p, folder, file, save } = fixture()
  const other = ensure(path.join(p.root, "other"))
  const linked = path.join(other, "other.md")
  fs.writeFileSync(linked, "保留")
  fs.symlinkSync(other, folder, "junction")
  expect(() => readProjectRules(p)).toThrow()
  expect(() => save(null, "草稿")).toThrow()
  expect(fs.existsSync(path.join(other, "AGENTS.md"))).toBe(false)
  fs.unlinkSync(folder)
  ensure(folder)
  fs.linkSync(linked, file)
  expect(() => readProjectRules(p)).toThrow()
  expect(() => save(null, "草稿")).toThrow()
  expect(fs.readFileSync(linked, "utf8")).toBe("保留")
})
