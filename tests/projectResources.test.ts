import fs from "node:fs"
import path from "node:path"
import { expect, it } from "vitest"
import { ensure, readFile } from "../src/main/files"
import { listProjectResources, projectResourcePath, readProjectResource } from "../src/main/projectResources"
import type { Project } from "../src/shared/types"

function fixture() {
  const home = fs.mkdtempSync(path.join(ensure(path.resolve("out/test/projectResources")), "case-"))
  const root = ensure(path.join(home, "合成工程"))
  const p = {
    root, entry: root, files: ["APP/main.c", "Docs/说明.md", "编译.json", ".svn/忽略.c"],
    targets: [{ binaryDir: "Keil\\生成", listingDir: "Keil/输出/" }], token: "test"
  } as Project
  function put(file: string) {
    const absolute = path.join(root, file)
    ensure(path.dirname(absolute))
    fs.writeFileSync(absolute, "fixture")
    return absolute
  }
  return { root, home, p, put }
}

it("只添加工程内可定位的资料，不扩大源码或文本读取范围", async () => {
  const { p, put } = fixture()
  const docs = ["Docs/图纸/测温.SchDoc", "Doc文档/点表.xls", "协议.XLSX", "说明.pdf", "旧版.doc", "手册.docx", "协议.csv"]
  for (const file of [...p.files, ...docs, "~$协议.xlsx", ".ambai/点表.csv", "其他.c", "Docs/备份/旧版.doc",
    ".svn/旧版.doc", "build/log.csv", "Keil/生成/点表.xlsx", "Keil/输出/说明.pdf", "credentials.csv", "secret.pdf"])
    put(file)
  const original = [...p.files]
  expect(await listProjectResources(p)).toEqual({
    files: [...original.slice(0, 3), ...docs].sort(), truncated: false, skipped: 0
  })
  expect(p.files).toEqual(original)
  expect(() => readFile(p, docs[0])).toThrow()
  expect(() => projectResourcePath(p, "APP/main.c")).toThrow()
})

it("定位必须匹配上次列出的原路径和工程，拒绝新增文件、路径别名和失效工程", async () => {
  const { p, put } = fixture()
  const file = "Docs/电路.SchDoc"
  const absolute = put(file)
  expect(() => projectResourcePath(p, file)).toThrow()
  await listProjectResources(p)
  expect(projectResourcePath(p, file)).toBe(absolute)
  put("刚创建.csv")
  for (const other of ["刚创建.csv", "Docs/../Docs/电路.SchDoc", absolute, "../电路.SchDoc"])
    expect(() => projectResourcePath(p, other)).toThrow()
  expect(() => projectResourcePath({ ...p, token: "next" }, file)).toThrow()
  await expect(listProjectResources(p, () => false)).rejects.toThrow("已切换")
})

it("预览只接受已列出的源码，文件列出后再变成硬链接也拒绝读取", async () => {
  const { home, p, put } = fixture()
  const code = put("APP/main.c")
  put("协议.csv")
  put(".svn/忽略.c")
  await listProjectResources(p)
  expect(readProjectResource(p, "APP/main.c").text).toBe("fixture")
  expect(() => readProjectResource(p, "协议.csv")).toThrow()
  expect(() => readProjectResource(p, ".svn/忽略.c")).toThrow()
  fs.linkSync(code, path.join(home, "共享.c"))
  expect(() => readProjectResource(p, "APP/main.c")).toThrow("链接")
})

it("跳过链接并在定位前复核目录和文件", async () => {
  const { root, home, p, put } = fixture()
  const document = put("协议.csv")
  put("Docs/工程图纸.pdf")
  const alias = path.join(root, "外部目录")
  const outside = ensure(path.join(home, "工程外"))
  fs.writeFileSync(path.join(outside, "工程图纸.pdf"), "test")
  fs.symlinkSync(outside, alias, "junction")
  try {
    expect((await listProjectResources(p)).files).toEqual(["Docs/工程图纸.pdf", "协议.csv"])
    fs.linkSync(document, path.join(home, "表格.csv"))
    expect(() => projectResourcePath(p, "协议.csv")).toThrow()
    const docs = path.join(root, "Docs")
    fs.renameSync(docs, path.join(root, "原目录"))
    fs.symlinkSync(outside, docs, "junction")
    try {
      expect(() => projectResourcePath(p, "Docs/工程图纸.pdf")).toThrow()
      expect((await listProjectResources(p)).files).toEqual(["原目录/工程图纸.pdf"])
    } finally {
      fs.unlinkSync(docs)
    }
  } finally {
    fs.unlinkSync(alias)
  }
})
